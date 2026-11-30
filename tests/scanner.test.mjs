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

test('range windows: today, 7 days and 30 days are local days ending today', () => {
  const { root, ledgerDir } = sandbox()
  const now = new Date(2026, 10, 30, 15, 0, 0).getTime() // local time
  const at = daysAgo => new Date(2026, 10, 30 - daysAgo, 12, 0, 0).toISOString()
  write(root, '-p/s1.jsonl', [assistant({ ts: at(0) }), assistant({ ts: at(3) }), assistant({ ts: at(6) }), assistant({ ts: at(7) }), assistant({ ts: at(29) }), assistant({ ts: at(30) }), assistant({ ts: at(100) })])
  const sum = summarize(scan({ root, ledgerDir, now }).ledger, { sessionId: 's1', now })
  assert.equal(sum.history.today.responses, 1)
  assert.equal(sum.ranges.days7.totals.responses, 3) // 0, 3, 6 days ago; 7 is outside
  assert.equal(sum.ranges.days30.totals.responses, 5) // ... plus 7 and 29
  assert.equal(sum.ranges.allTime.totals.responses, 7)
  assert.equal(sum.ranges.session.totals.responses, 7)
  assert.equal(sum.allTime.earliest, at(100))
  // 7 Days: one row per day, oldest first, 24 hourly cells each.
  const rows = sum.ranges.days7.grid.blocks[0].rows
  assert.deepEqual(rows.map(r => r.date), Array.from({ length: 7 }, (_, i) => localDay(at(6 - i))))
  assert.ok(rows.every(r => r.cells.length === 24))
  assert.equal(rows[6].cells[12][0], 100)
  // 30 Days: Sunday-first weeks; days before the window are not drawn.
  const g = sum.ranges.days30.grid
  assert.equal(new Date(`${g.start}T12:00:00`).getDay(), 0)
  const flat = g.weeks.flat()
  assert.equal(flat.filter(c => c !== null).length, 30)
  assertGridsAddUp(sum)
})

test('top projects and sessions are ranked by total tokens, per range, and hidden for Session', () => {
  const { root, ledgerDir } = sandbox()
  write(root, '-a/s1.jsonl', [assistant({ sessionId: 's1', cwd: '/work/a', cr: 1 })])
  write(root, '-b/s2.jsonl', [assistant({ sessionId: 's2', cwd: '/work/b', cr: 5000, ts: '2026-10-01T12:00:00.000Z' })])
  write(root, '-b/s3.jsonl', [assistant({ sessionId: 's3', cwd: '/work/b', cr: 100 })])
  const sum = summarize(scan({ root, ledgerDir, now: NOW }).ledger, { sessionId: 's1', now: NOW })
  assert.deepEqual(sum.ranges.allTime.topProjects.map(p => p.project), ['/work/b', '/work/a'])
  assert.deepEqual(sum.ranges.allTime.topSessions.map(s => s.id), ['s2', 's3', 's1'])
  // s2 is from October: not in the 7 / 30 day lists.
  assert.deepEqual(sum.ranges.days7.topSessions.map(s => s.id), ['s3', 's1'])
  assert.deepEqual(sum.ranges.days30.topProjects.map(p => [p.project, p.total]), [['/work/b', 160], ['/work/a', 61]])
  assert.equal(sum.ranges.session.topSessions, null)
  assert.equal(sum.ranges.session.topProjects, null)
})

// ---------------------------------------------------------------- v2: buckets, grids, migration

/** Sum of every drawn cell of a grid, read from the grid itself. */
function cellSum(grid) {
  const cells = grid.kind === 'hours' ? grid.blocks.flatMap(b => b.rows.flatMap(r => r.cells)) : grid.weeks.flat()
  return cells.reduce((n, c) => n + (Array.isArray(c) ? c[0] : 0), 0)
}

/** Definition of done: each headline equals its grid, except what a note explains. */
function assertGridsAddUp(sum) {
  for (const key of ['session', 'days7']) {
    const r = sum.ranges[key]
    const m = r.grid.missing
    assert.equal(cellSum(r.grid), r.grid.total, `${key}: grid.total`)
    assert.equal(r.totals.total, r.grid.total + m.noHourly + m.hiddenTotal + m.unplaced, `${key}: headline`)
    if (m.noHourly === 0 && m.hiddenTotal === 0 && m.unplaced === 0) assert.equal(r.notes.length, 0, `${key}: no notes`)
    else assert.ok(r.notes.length > 0, `${key}: a note explains the gap`)
  }
  assert.equal(cellSum(sum.ranges.days30.grid), sum.ranges.days30.totals.total, 'days30: headline')
  for (const y of sum.ranges.allTime.years) assert.equal(cellSum(y.grid), y.total, `year ${y.year}`)
}

/** Turns a v2 ledger on disk into the v1 format TokenLens 0.1 wrote. */
function downgradeToV1(ledgerDir) {
  const file = path.join(ledgerDir, 'ledger.json')
  const l = JSON.parse(fs.readFileSync(file, 'utf8'))
  l.version = 1
  for (const r of Object.values(l.files)) {
    delete r.buckets
    delete r.noHourly
  }
  fs.writeFileSync(file, JSON.stringify(l))
  return fs.readFileSync(file, 'utf8')
}

test('usage goes into 10-minute buckets, and every headline equals its grid', () => {
  const { root, ledgerDir } = sandbox()
  const at = (h, m) => new Date(2026, 10, 30, h, m, 30).toISOString()
  write(root, '-p/s1.jsonl', [assistant({ ts: at(9, 3) }), assistant({ ts: at(9, 7) }), assistant({ ts: at(9, 15) }), assistant({ ts: at(23, 59) })])
  write(root, '-p/s1/subagents/agent-a.jsonl', [assistant({ ts: at(9, 52) })])
  const now = new Date(2026, 10, 30, 23, 59, 59).getTime()
  const { ledger } = scan({ root, ledgerDir, now })
  const rec = Object.values(ledger.files).find(r => !r.isSub)
  assert.equal(Object.keys(rec.buckets).length, 3) // 09:00, 09:10, 23:50
  const sum = summarize(ledger, { sessionId: 's1', now })
  const block = sum.ranges.session.grid.blocks[0]
  assert.equal(block.date, '2026-11-30')
  assert.deepEqual(block.rows.map(r => r.label), [':00', ':10', ':20', ':30', ':40', ':50'])
  assert.equal(block.rows[0].cells[9][0], 200) // 09:03 and 09:07
  assert.equal(block.rows[1].cells[9][0], 100)
  assert.equal(block.rows[5].cells[9][0], 100) // the subagent at 09:52
  assert.equal(block.rows[5].cells[23][0], 100)
  assert.equal(sum.ranges.days7.grid.blocks[0].rows[6].cells[9][0], 400)
  assert.deepEqual(sum.ranges.session.notes, [])
  assertGridsAddUp(sum)
})

test('quartile levels: none, one, identical and spread values', async () => {
  const { levelsFor } = await import('../scanner/tokenlens-scan.mjs')
  assert.equal(levelsFor([])(5), 0)
  assert.equal(levelsFor([0, 0])(0), 0)
  const one = levelsFor([0, 7, 0])
  assert.deepEqual([one(0), one(7)], [0, 4])
  const same = levelsFor([5, 5, 5])
  assert.deepEqual([same(0), same(5)], [0, 4])
  const spread = levelsFor([1, 2, 3, 4, 5, 6, 7, 8, 1_000_000])
  assert.deepEqual([1, 3, 5, 7, 1_000_000].map(spread), [1, 1, 2, 3, 4])
  // One huge day does not flatten the rest into level 1.
  assert.ok(spread(5) > spread(2))
})

test('Session shows at most 7 days, newest first, with a note for older days', () => {
  const { root, ledgerDir } = sandbox()
  const lines = Array.from({ length: 9 }, (_, i) => assistant({ ts: new Date(2026, 10, 30 - i, 10, 0, 0).toISOString() }))
  write(root, '-p/s1.jsonl', lines)
  const now = new Date(2026, 10, 30, 18, 0, 0).getTime()
  const sum = summarize(scan({ root, ledgerDir, now }).ledger, { sessionId: 's1', now })
  const g = sum.ranges.session.grid
  assert.equal(g.blocks.length, 7)
  assert.equal(g.blocks[0].date, '2026-11-30')
  assert.equal(g.blocks[6].date, '2026-11-24')
  assert.equal(g.missing.hiddenDays, 2)
  assert.match(sum.ranges.session.notes[0], /^2 older days of this session not shown \(200 tokens\)\./)
  assert.equal(sum.ranges.session.totals.total, 900)
  assertGridsAddUp(sum)
})

test('year boundary: 7 Days spans New Year, and each year has its own grid', () => {
  const { root, ledgerDir } = sandbox()
  const ts = (y, m, d) => new Date(y, m, d, 12, 0, 0).toISOString()
  write(root, '-p/s1.jsonl', [assistant({ ts: ts(2026, 11, 28) }), assistant({ ts: ts(2026, 11, 31) }), assistant({ ts: ts(2027, 0, 1) }), assistant({ ts: ts(2027, 0, 2) }), assistant({ ts: ts(2025, 5, 1) })])
  const now = new Date(2027, 0, 2, 18, 0, 0).getTime()
  const sum = summarize(scan({ root, ledgerDir, now }).ledger, { sessionId: 's1', now })
  assert.deepEqual(sum.ranges.days7.grid.blocks[0].rows.map(r => r.date), ['2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'])
  assert.equal(sum.ranges.days7.totals.responses, 4)
  const at = sum.ranges.allTime
  assert.deepEqual(at.years.map(y => [y.year, y.total]), [[2027, 200], [2026, 200], [2025, 100]])
  assert.equal(at.defaultYear, 2027)
  assert.equal(at.totals.total, 500) // categories stay all time
  // 2027 starts on a Friday: Sunday..Thursday of week 0 are outside the year; days after today are drawn empty.
  const y27 = at.years[0].grid
  assert.deepEqual(y27.weeks[0].slice(0, 5), [null, null, null, null, null])
  assert.deepEqual(y27.weeks[0][5], [100, 40, 4])
  assert.equal(y27.weeks[1][0], 0)
  assert.equal(y27.weeks.at(-1).filter(c => c === null).length, 1) // Dec 31 2027 is a Friday: that week's Saturday is not drawn
  assert.equal(y27.months[0].label, 'Jan')
  assert.equal(y27.months.length, 12)
  assertGridsAddUp(sum)
})

test('migration v1 -> v2 keeps every total, backs up first, and keeps deleted transcripts', () => {
  const { root, ledgerDir } = sandbox()
  const now = new Date(2026, 10, 30, 18, 0, 0).getTime()
  const ts = (d, h) => new Date(2026, 10, d, h, 5, 0).toISOString()
  const a = assistant({ id: 'msg_shared', ts: ts(29, 9) })
  write(root, '-p/s1.jsonl', [a, a, assistant({ ts: ts(30, 10) }), assistant({ ts: ts(28, 11) })])
  write(root, '-p/s2.jsonl', [a, assistant({ sessionId: 's2', ts: ts(30, 14) })]) // a resumed copy of msg_shared
  const gone = write(root, '-p/gone.jsonl', [assistant({ sessionId: 'gone', ts: ts(27, 8), cr: 1000 })])
  scan({ root, ledgerDir, now })
  const v1 = downgradeToV1(ledgerDir)
  const seenName = fs.readdirSync(ledgerDir).find(f => f.startsWith('seen-'))
  const seenV1 = fs.readFileSync(path.join(ledgerDir, seenName), 'utf8')
  const before = summarize(JSON.parse(v1), { sessionId: 's1', now })
  fs.unlinkSync(gone)

  const { ledger, stats } = scan({ root, ledgerDir, now })
  assert.equal(ledger.version, 2)
  assert.equal(stats.migration.files, 3)
  assert.equal(stats.migration.withoutDetail, 1)
  assert.equal(stats.newResponses, 0)
  const backup = path.join(ledgerDir, stats.migration.backup)
  assert.equal(fs.readFileSync(path.join(backup, 'ledger.json'), 'utf8'), v1)
  assert.equal(fs.readFileSync(path.join(backup, seenName), 'utf8'), seenV1)

  const after = summarize(ledger, { sessionId: 's1', now })
  assert.deepEqual(after.allTime.totals, before.allTime.totals)
  assert.deepEqual(after.allTime.models, before.allTime.models)
  assert.deepEqual(after.session.totals, before.session.totals)
  // The deleted transcript counts everywhere but has no hourly detail.
  const goneRec = Object.values(ledger.files).find(r => r.sessionId === 'gone')
  assert.deepEqual(goneRec.buckets, {})
  assert.equal(goneRec.noHourly['2026-11-27'][3], 1000)
  assert.equal(after.ranges.days7.grid.missing.noHourly, 1060)
  assert.match(after.ranges.days7.notes.join(' '), /1\.1K tokens in this range have no hourly detail/)
  assert.equal(cellSum(after.ranges.days30.grid), after.ranges.days30.totals.total) // day level: complete
  // The resumed copy of msg_shared was not counted again by the re-read.
  const s2 = Object.values(ledger.files).find(r => r.sessionId === 's2')
  assert.equal(Object.values(s2.buckets).reduce((n, v) => n + v[4], 0), 1)
  assertGridsAddUp(after)
  // Later scans keep working on v2, and a rebuild keeps the deleted record.
  const rebuilt = summarize(scan({ root, ledgerDir, rebuild: true, now }).ledger, { sessionId: 's1', now })
  assert.deepEqual(rebuilt.allTime.totals, before.allTime.totals)
  assertGridsAddUp(rebuilt)
})

test('an interrupted migration leaves v1 untouched and the next run completes it', () => {
  const { root, ledgerDir } = sandbox()
  write(root, '-p/s1.jsonl', [assistant(), assistant()])
  scan({ root, ledgerDir, now: NOW })
  const v1 = downgradeToV1(ledgerDir)
  assert.throws(() => scan({ root, ledgerDir, now: NOW, failBeforeCommit: true }), /simulated crash/)
  assert.equal(fs.readFileSync(path.join(ledgerDir, 'ledger.json'), 'utf8'), v1)
  assert.ok(!fs.existsSync(path.join(ledgerDir, 'ledger.lock')))
  const { ledger, stats } = scan({ root, ledgerDir, now: NOW })
  assert.equal(ledger.version, 2)
  assert.equal(stats.migration.withoutDetail, 0)
  assert.equal(summarize(ledger, { now: NOW }).allTime.totals.responses, 2)
})

test('summary reads a v1 ledger without writing, and a newer ledger is refused untouched', async () => {
  const { root, ledgerDir } = sandbox()
  write(root, '-p/s1.jsonl', [assistant()])
  scan({ root, ledgerDir, now: NOW })
  const v1 = downgradeToV1(ledgerDir)
  const r = await runCli(['summary', '--ledger', ledgerDir])
  assert.equal(r.json.ok, true)
  assert.equal(r.json.allTime.totals.responses, 1)
  assert.equal(fs.readFileSync(path.join(ledgerDir, 'ledger.json'), 'utf8'), v1)
  assert.ok(!fs.readdirSync(ledgerDir).some(f => f.startsWith('backup-')))
  const future = v1.replace('"version":1', '"version":9')
  fs.writeFileSync(path.join(ledgerDir, 'ledger.json'), future)
  const scanned = await runCli(['scan', '--root', root, '--ledger', ledgerDir])
  assert.equal(scanned.code, 1)
  assert.match(scanned.json.error, /newer TokenLens/)
  assert.equal(fs.readFileSync(path.join(ledgerDir, 'ledger.json'), 'utf8'), future)
})

test('the summary stays small and fast with several years of data', () => {
  // Synthetic ledger: 3 years, 1,500 transcripts, every day active, 6 busy hours a day.
  const ledger = { version: 2, nextFile: 1, seenGen: 1, seenCount: 0, files: {}, updatedAt: null }
  const t = [10, 200, 3000, 40000, 1]
  for (let f = 0; f < 1500; f++) {
    const rec = { n: f + 1, sessionId: `s${f}`, isSub: f % 3 === 0, agentId: null, projectDir: `-p${f % 40}`, project: `/work/p${f % 40}`, offset: 1, size: 1, mtimeMs: 0, ino: null, first: null, last: null, isMissing: f % 10 === 0, models: {}, days: {}, buckets: {}, noHourly: {} }
    for (let d = 0; d < 4; d++) {
      const day = new Date(2024, 0, 1 + ((f * 4 + d) * 1096) / 6000)
      const key = localDay(day.toISOString())
      rec.days[key] = { 'claude-test-1': t, 'claude-test-2': t }
      for (let s = 0; s < 36; s++) rec.buckets[Math.floor((day.getTime() + 9 * 3600e3 + s * 600e3) / 600e3)] = [20, 400, 6000, 80000, 2]
    }
    rec.models = { 'claude-test-1': t.map(v => v * 4), 'claude-test-2': t.map(v => v * 4) }
    ledger.files[`/p/${f}.jsonl`] = rec
  }
  const started = Date.now()
  const sum = summarize(ledger, { sessionId: 's1', now: new Date(2026, 11, 31, 12).getTime() })
  const ms = Date.now() - started
  const json = JSON.stringify(sum)
  assert.equal(sum.ranges.allTime.years.length, 3)
  assert.ok(json.length < 150_000, `summary is ${json.length} characters`)
  assert.ok(ms < 2000, `summarize took ${ms} ms`)
  assert.ok(JSON.stringify(ledger).length < 25_000_000)
})

test('concurrent first scans migrate a v1 ledger once and never double count', async () => {
  const { root, ledgerDir } = sandbox()
  for (let s = 0; s < 4; s++) write(root, `-p/s${s}.jsonl`, Array.from({ length: 50 }, (_, i) => assistant({ id: `msg_${s}_${i}`, sessionId: `s${s}` })))
  scan({ root, ledgerDir, now: NOW })
  downgradeToV1(ledgerDir)
  write(root, '-p/late.jsonl', [assistant({ sessionId: 'late' })])
  const runs = await Promise.all(Array.from({ length: 5 }, () => runCli(['scan', '--root', root, '--ledger', ledgerDir])))
  for (const r of runs) assert.equal(r.json.ok, true)
  assert.equal(runs.filter(r => r.json.stats.migration).length, 1)
  assert.equal(runs.reduce((n, r) => n + (r.json.stats.newResponses ?? 0), 0), 1)
  const final = await runCli(['summary', '--ledger', ledgerDir])
  assert.equal(final.json.ledgerVersion, 2)
  assert.equal(final.json.allTime.totals.responses, 201)
  assert.equal(fs.readdirSync(ledgerDir).filter(f => f.startsWith('backup-v1-')).length, 1)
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
  for (const key of ['session', 'days7', 'days30', 'allTime']) {
    assert.equal(sum.ranges[key].totals.total, 0)
    assert.equal(sum.ranges[key].stats.activeDays, 0)
    assert.equal(sum.ranges[key].stats.busiestDay, null)
  }
  assert.equal(sum.ranges.allTime.topSessions.length, 0)
  assert.equal(sum.ranges.session.grid.blocks.length, 0)
  assert.equal(sum.ranges.days7.grid.total, 0)
  assert.deepEqual(sum.ranges.allTime.years, [])
  assertGridsAddUp(sum)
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
