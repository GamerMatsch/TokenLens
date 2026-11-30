// Unit tests for the TokenLens scanner. Run with: node --test tests/
// Every fixture is synthetic and written to a fresh temp folder.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { classify, localDay, scan, summarize } from '../scanner/tokenlens-scan.mjs'

const SCANNER = fileURLToPath(new URL('../scanner/tokenlens-scan.mjs', import.meta.url))

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokenlens-test-'))
  const root = path.join(dir, 'projects')
  const ledgerDir = path.join(dir, 'tokenlens')
  fs.mkdirSync(root, { recursive: true })
  return { dir, root, ledgerDir }
}

let counter = 0
/** One assistant line, as Claude Code writes it (content left out on purpose). */
function assistant({ id = `msg_${++counter}`, model = 'claude-test-1', input = 10, output = 20, cw = 30, cr = 40, ts = '2026-11-28T12:00:00.000Z', sessionId = 's1', cwd = '/work/alpha', sidechain = false } = {}) {
  return JSON.stringify({
    type: 'assistant',
    sessionId,
    cwd,
    isSidechain: sidechain,
    timestamp: ts,
    requestId: `req_${id}`,
    message: {
      id,
      model,
      role: 'assistant',
      content: [{ type: 'text', text: 'SECRET-CONTENT' }],
      usage: { input_tokens: input, output_tokens: output, cache_creation_input_tokens: cw, cache_read_input_tokens: cr },
    },
  })
}
const user = () => JSON.stringify({ type: 'user', message: { role: 'user', content: 'SECRET-PROMPT' }, timestamp: '2026-11-28T11:59:00.000Z' })

function write(root, rel, lines, { newline = true } = {}) {
  const file = path.join(root, ...rel.split('/'))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, lines.join('\n') + (newline ? '\n' : ''))
  return file
}
function append(file, lines) {
  fs.appendFileSync(file, lines.join('\n') + '\n')
}

const NOW = new Date('2026-11-30T12:00:00.000Z').getTime()

test('classifies main and subagent transcripts on any separator', () => {
  assert.deepEqual(classify('/r', '/r/-proj/abc.jsonl'), { projectDir: '-proj', sessionId: 'abc', isSub: false, agentId: null })
  assert.deepEqual(classify('/r', '/r/-proj/abc/subagents/agent-x1.jsonl'), { projectDir: '-proj', sessionId: 'abc', isSub: true, agentId: 'x1' })
})

test('deduplicates repeated usage lines of one response, within and across files', () => {
  const { root, ledgerDir } = sandbox()
  const a = assistant({ id: 'msg_A' })
  // One response written once per content block: three identical usage lines.
  write(root, '-p/s1.jsonl', [user(), a, a, a, assistant({ id: 'msg_B' })])
  // A resumed session copies msg_A into its own transcript.
  write(root, '-p/s2.jsonl', [a, assistant({ id: 'msg_C', sessionId: 's2' })])
  const { ledger, stats } = scan({ root, ledgerDir, now: NOW })
  assert.equal(stats.newResponses, 3)
  const sum = summarize(ledger, { sessionId: 's1', now: NOW })
  assert.equal(sum.allTime.totals.responses, 3)
  assert.equal(sum.allTime.totals.total, 300)
  assert.equal(sum.session.totals.responses, 2)
  // Session totals add up to the all-time total.
  const s2 = summarize(ledger, { sessionId: 's2', now: NOW }).session
  assert.equal(sum.session.totals.total + s2.totals.total, sum.allTime.totals.total)
})

test('keeps cache reads separate and sums the four categories into total', () => {
  const { root, ledgerDir } = sandbox()
  write(root, '-p/s1.jsonl', [assistant({ input: 1, output: 2, cw: 3, cr: 1000 })])
  const t = summarize(scan({ root, ledgerDir, now: NOW }).ledger, { sessionId: 's1', now: NOW }).session.totals
  assert.deepEqual(t, { input: 1, output: 2, cacheWrite: 3, cacheRead: 1000, total: 1006, responses: 1 })
})

test('splits a session into main agent and subagents, and by model', () => {
  const { root, ledgerDir } = sandbox()
  write(root, '-p/s1.jsonl', [assistant({ model: 'claude-big' })])
  write(root, '-p/s1/subagents/agent-a1.jsonl', [assistant({ model: 'claude-small', sidechain: true }), assistant({ model: 'claude-small', sidechain: true })])
  const s = summarize(scan({ root, ledgerDir, now: NOW }).ledger, { sessionId: 's1', now: NOW }).session
  assert.equal(s.main.responses, 1)
  assert.equal(s.subagents.responses, 2)
  assert.equal(s.subagentCount, 1)
  assert.deepEqual(s.models.map(m => [m.model, m.responses]), [['claude-small', 2], ['claude-big', 1]])
})

test('incremental scan reads only new bytes', () => {
  const { root, ledgerDir } = sandbox()
  const f = write(root, '-p/s1.jsonl', [assistant(), assistant()])
  assert.equal(scan({ root, ledgerDir, now: NOW }).stats.newResponses, 2)
  const again = scan({ root, ledgerDir, now: NOW })
  assert.equal(again.stats.scannedFiles, 0)
  assert.equal(again.stats.newResponses, 0)
  append(f, [assistant()])
  const third = scan({ root, ledgerDir, now: NOW })
  assert.equal(third.stats.scannedFiles, 1)
  assert.equal(third.stats.newResponses, 1)
  assert.equal(summarize(third.ledger, { now: NOW }).allTime.totals.responses, 3)
})

test('a deleted transcript keeps its history, also through rebuild', () => {
  const { root, ledgerDir } = sandbox()
  const old = write(root, '-p/old.jsonl', [assistant({ sessionId: 'old', id: 'msg_old' })])
  write(root, '-p/new.jsonl', [assistant({ sessionId: 'new' })])
  scan({ root, ledgerDir, now: NOW })
  fs.unlinkSync(old)
  const after = scan({ root, ledgerDir, now: NOW })
  assert.equal(after.stats.missingFiles, 1)
  assert.equal(summarize(after.ledger, { now: NOW }).allTime.totals.responses, 2)
  const rebuilt = scan({ root, ledgerDir, rebuild: true, now: NOW })
  const sum = summarize(rebuilt.ledger, { now: NOW })
  assert.equal(sum.allTime.totals.responses, 2)
  assert.equal(sum.allTime.sessions, 2)
  assert.equal(sum.allTime.missingTranscripts, 1)
  // The deleted file's response ID still blocks a copy of it from counting twice.
  write(root, '-p/fork.jsonl', [assistant({ sessionId: 'fork', id: 'msg_old' })])
  assert.equal(scan({ root, ledgerDir, now: NOW }).stats.newResponses, 0)
})

test('rebuild reprocesses existing transcripts to the same totals', () => {
  const { root, ledgerDir } = sandbox()
  const a = assistant({ id: 'msg_shared' })
  write(root, '-p/s1.jsonl', [a, assistant()])
  write(root, '-p/s2.jsonl', [a, assistant({ sessionId: 's2' })])
  const first = summarize(scan({ root, ledgerDir, now: NOW }).ledger, { now: NOW })
  const rebuilt = summarize(scan({ root, ledgerDir, rebuild: true, now: NOW }).ledger, { now: NOW })
  assert.deepEqual(rebuilt.allTime, first.allTime)
  assert.equal(rebuilt.allTime.totals.responses, 3)
})

test('a partial last line waits for its newline', () => {
  const { root, ledgerDir } = sandbox()
  const line = assistant({ id: 'msg_partial' })
  const f = write(root, '-p/s1.jsonl', [assistant()])
  fs.appendFileSync(f, line.slice(0, 40))
  const first = scan({ root, ledgerDir, now: Date.now() })
  assert.equal(first.stats.newResponses, 1)
  fs.appendFileSync(f, line.slice(40) + '\n')
  const second = scan({ root, ledgerDir, now: Date.now() })
  assert.equal(second.stats.newResponses, 1)
  assert.equal(summarize(second.ledger, { now: NOW }).allTime.totals.responses, 2)
})

test('a final line without newline counts once the file has been quiet', () => {
  const { root, ledgerDir } = sandbox()
  write(root, '-p/s1.jsonl', [assistant(), assistant()], { newline: false })
  const later = Date.now() + 10 * 60_000
  assert.equal(scan({ root, ledgerDir, now: later }).stats.newResponses, 2)
  assert.equal(scan({ root, ledgerDir, now: later }).stats.newResponses, 0)
})

test('malformed lines are skipped and counted', () => {
  const { root, ledgerDir } = sandbox()
  write(root, '-p/s1.jsonl', ['{"type":"assistant","message":{"usage":', 'not json', assistant(), ''])
  const { stats, ledger } = scan({ root, ledgerDir, now: NOW })
  assert.equal(stats.malformedLines, 1) // only lines that mention usage are parsed
  assert.equal(summarize(ledger, { now: NOW }).allTime.totals.responses, 1)
})

test('lines longer than one read chunk are parsed', () => {
  const { root, ledgerDir } = sandbox()
  const big = JSON.parse(assistant({ id: 'msg_big' }))
  big.message.content = [{ type: 'text', text: 'x'.repeat(3 * 1024 * 1024) }]
  write(root, '-p/s1.jsonl', [JSON.stringify(big), assistant()])
  assert.equal(scan({ root, ledgerDir, now: NOW }).stats.newResponses, 2)
})

test('a truncated or replaced transcript is read again without double counting', () => {
  const { root, ledgerDir } = sandbox()
  const f = write(root, '-p/s1.jsonl', [assistant({ id: 'msg_1' }), assistant({ id: 'msg_2' }), assistant({ id: 'msg_3' })])
  scan({ root, ledgerDir, now: NOW })
  write(root, '-p/s1.jsonl', [assistant({ id: 'msg_1' })])
  const { stats, ledger } = scan({ root, ledgerDir, now: NOW })
  assert.equal(stats.replacedFiles, 1)
  assert.equal(summarize(ledger, { now: NOW }).allTime.totals.responses, 1)
  assert.ok(fs.existsSync(f))
})

test('IDs appended by a crashed scan are dropped on the next load', () => {
  const { root, ledgerDir } = sandbox()
  write(root, '-p/s1.jsonl', [assistant({ id: 'msg_1' })])
  scan({ root, ledgerDir, now: NOW })
  const ledger = JSON.parse(fs.readFileSync(path.join(ledgerDir, 'ledger.json'), 'utf8'))
  // Simulate a crash after appending IDs but before the ledger was committed.
  fs.appendFileSync(path.join(ledgerDir, `seen-${ledger.seenGen}.txt`), '1 msg_ghost\n')
  write(root, '-p/s2.jsonl', [assistant({ id: 'msg_ghost', sessionId: 's2' })])
  const { stats } = scan({ root, ledgerDir, now: NOW })
  assert.equal(stats.newResponses, 1)
})

test('history fills the last 30 local days and the today / 7 / 30 day windows', () => {
  const { root, ledgerDir } = sandbox()
  const now = new Date(2026, 10, 30, 15, 0, 0).getTime() // local time
  const at = daysAgo => new Date(2026, 10, 30 - daysAgo, 12, 0, 0).toISOString()
  write(root, '-p/s1.jsonl', [assistant({ ts: at(0) }), assistant({ ts: at(3) }), assistant({ ts: at(20) }), assistant({ ts: at(100) })])
  const sum = summarize(scan({ root, ledgerDir, now }).ledger, { now })
  assert.equal(sum.history.days.length, 30)
  assert.equal(sum.history.days[29].date, localDay(at(0)))
  assert.equal(sum.history.today.responses, 1)
  assert.equal(sum.history.last7.responses, 2)
  assert.equal(sum.history.last30.responses, 3)
  assert.equal(sum.allTime.totals.responses, 4)
  assert.equal(sum.allTime.earliest, at(100))
})

test('top projects and sessions are ranked by total tokens', () => {
  const { root, ledgerDir } = sandbox()
  write(root, '-a/s1.jsonl', [assistant({ sessionId: 's1', cwd: '/work/a', cr: 1 })])
  write(root, '-b/s2.jsonl', [assistant({ sessionId: 's2', cwd: '/work/b', cr: 5000 })])
  write(root, '-b/s3.jsonl', [assistant({ sessionId: 's3', cwd: '/work/b', cr: 100 })])
  const sum = summarize(scan({ root, ledgerDir, now: NOW }).ledger, { now: NOW })
  assert.deepEqual(sum.topProjects.map(p => p.project), ['/work/b', '/work/a'])
  assert.deepEqual(sum.topSessions.map(s => s.id), ['s2', 's3', 's1'])
})

test('nothing from message content reaches the ledger or the summary', () => {
  const { root, ledgerDir } = sandbox()
  write(root, '-p/s1.jsonl', [user(), assistant()])
  const { ledger } = scan({ root, ledgerDir, now: NOW })
  const stored = fs.readdirSync(ledgerDir).map(f => fs.readFileSync(path.join(ledgerDir, f), 'utf8')).join('')
  const out = JSON.stringify(summarize(ledger, { now: NOW }))
  for (const text of [stored, out]) {
    assert.ok(!text.includes('SECRET'))
  }
})

test('an empty or missing projects folder yields an empty summary', () => {
  const { dir, ledgerDir } = sandbox()
  const { ledger } = scan({ root: path.join(dir, 'nope'), ledgerDir, now: NOW })
  const sum = summarize(ledger, { sessionId: 'x', now: NOW })
  assert.equal(sum.allTime.totals.total, 0)
  assert.equal(sum.session.totals.total, 0)
  assert.equal(sum.topSessions.length, 0)
})

function runCli(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCANNER, ...args])
    let out = ''
    child.stdout.on('data', d => (out += d))
    child.on('error', reject)
    child.on('close', code => resolve({ code, json: JSON.parse(out) }))
  })
}

test('concurrent scans serialize on the lock and never double count', async () => {
  const { root, ledgerDir } = sandbox()
  for (let s = 0; s < 6; s++) {
    write(root, `-p/s${s}.jsonl`, Array.from({ length: 200 }, (_, i) => assistant({ id: `msg_${s}_${i}`, sessionId: `s${s}` })))
  }
  const runs = await Promise.all(Array.from({ length: 6 }, () => runCli(['scan', '--root', root, '--ledger', ledgerDir])))
  for (const r of runs) {
    assert.equal(r.code, 0)
    assert.equal(r.json.ok, true)
  }
  const total = runs.reduce((n, r) => n + r.json.stats.newResponses, 0)
  assert.equal(total, 1200)
  const final = await runCli(['summary', '--root', root, '--ledger', ledgerDir])
  assert.equal(final.json.allTime.totals.responses, 1200)
  assert.ok(!fs.existsSync(path.join(ledgerDir, 'ledger.lock')))
  assert.deepEqual(fs.readdirSync(ledgerDir).filter(f => f.endsWith('.tmp')), [])
})

test('a stale lock from a dead process is broken', async () => {
  const { root, ledgerDir } = sandbox()
  write(root, '-p/s1.jsonl', [assistant()])
  fs.mkdirSync(ledgerDir, { recursive: true })
  fs.writeFileSync(path.join(ledgerDir, 'ledger.lock'), JSON.stringify({ pid: 999_999_999, at: 0 }))
  const r = await runCli(['scan', '--root', root, '--ledger', ledgerDir])
  assert.equal(r.json.ok, true)
  assert.equal(r.json.allTime.totals.responses, 1)
})

test('the CLI reports usage errors as JSON', async () => {
  const r = await runCli(['bogus'])
  assert.equal(r.code, 2)
  assert.equal(r.json.ok, false)
})
