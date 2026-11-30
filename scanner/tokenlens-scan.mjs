#!/usr/bin/env node
// TokenLens scanner: reads Claude Code transcripts (~/.claude/projects/**/*.jsonl)
// line by line, keeps a persistent ledger of token usage in ~/.claude/tokenlens/,
// and prints a compact JSON summary to stdout.
//
// Privacy: only metadata (ids, timestamps, model names, cwd, token counts) is read
// from each line. Message content is never stored or printed. No network access.
//
// Usage:
//   node tokenlens-scan.mjs scan    [--session <id>] [--root <dir>] [--ledger <dir>] [--days <n>]
//   node tokenlens-scan.mjs rebuild [--session <id>] [--root <dir>] [--ledger <dir>]
//   node tokenlens-scan.mjs summary [--session <id>] [--ledger <dir>]
//
// Exit codes: 0 ok, 1 error (JSON `{ ok: false, error }` on stdout), 2 usage error.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const LEDGER_VERSION = 1
const CHUNK = 1 << 20 // 1 MiB read chunks
const LOCK_STALE_MS = 120_000
const LOCK_WAIT_MS = 25_000
const PARTIAL_LINE_GRACE_MS = 5 * 60_000
const USAGE_MARKER = Buffer.from('"usage"')
const NEWLINE = 0x0a

// ---------------------------------------------------------------- totals

// A totals vector: [input, output, cacheWrite, cacheRead, responses]
const zero = () => [0, 0, 0, 0, 0]
const addInto = (a, b) => {
  for (let i = 0; i < 5; i++) a[i] += b[i]
  return a
}
const subInto = (a, b) => {
  for (let i = 0; i < 5; i++) a[i] -= b[i]
  return a
}
export const totalsObject = t => ({
  input: t[0],
  output: t[1],
  cacheWrite: t[2],
  cacheRead: t[3],
  total: t[0] + t[1] + t[2] + t[3],
  responses: t[4],
})
const sumOf = t => t[0] + t[1] + t[2] + t[3]

// ---------------------------------------------------------------- paths

function configDir() {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
}

/** Local calendar date (YYYY-MM-DD) of an ISO timestamp, in the machine's time zone. */
export function localDay(ts) {
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return null
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}

/**
 * Classifies a transcript path relative to the projects root:
 *   <projectDir>/<sessionId>.jsonl                          main transcript
 *   <projectDir>/<sessionId>/subagents/agent-<id>.jsonl     subagent transcript
 * Works with any platform separator.
 */
export function classify(root, file) {
  const parts = path.relative(root, file).split(/[\\/]+/)
  const projectDir = parts[0] ?? ''
  const base = parts[parts.length - 1].replace(/\.jsonl$/, '')
  const subIdx = parts.indexOf('subagents')
  if (subIdx > 0) {
    return {
      projectDir,
      sessionId: parts.length > 2 ? parts[1] : base,
      isSub: true,
      agentId: base.replace(/^agent-/, ''),
    }
  }
  return {
    projectDir,
    sessionId: parts.length > 2 ? parts[1] : base,
    isSub: false,
    agentId: null,
  }
}

function listTranscripts(root) {
  const out = []
  const walk = dir => {
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      const p = path.join(dir, ent.name)
      if (ent.isDirectory()) walk(p)
      else if (ent.isFile() && ent.name.endsWith('.jsonl')) out.push(p)
    }
  }
  walk(root)
  return out
}

// ---------------------------------------------------------------- io helpers

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (err) {
    if (err.code === 'ENOENT') return fallback
    throw new Error(`cannot read ${path.basename(file)}: ${err.message}`)
  }
}

/** Writes a file atomically: temp file in the same folder, fsync, rename. */
export function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  const fd = fs.openSync(tmp, 'w')
  try {
    fs.writeSync(fd, data)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  try {
    fs.renameSync(tmp, file)
  } catch (err) {
    // Windows can refuse a rename over a file another process has open: retry once.
    if (err.code === 'EPERM' || err.code === 'EACCES') {
      sleep(50)
      fs.renameSync(tmp, file)
    } else {
      try {
        fs.unlinkSync(tmp)
      } catch {}
      throw err
    }
  }
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

// ---------------------------------------------------------------- lock

function pidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err.code === 'EPERM'
  }
}

/** Exclusive lock via O_EXCL create; breaks locks that are stale or whose owner died. */
export function acquireLock(dir, waitMs = LOCK_WAIT_MS) {
  const lock = path.join(dir, 'ledger.lock')
  const deadline = Date.now() + waitMs
  for (;;) {
    try {
      const fd = fs.openSync(lock, 'wx')
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }))
      fs.closeSync(fd)
      return () => {
        try {
          fs.unlinkSync(lock)
        } catch {}
      }
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
    }
    let holder = null
    try {
      holder = JSON.parse(fs.readFileSync(lock, 'utf8'))
    } catch {}
    const stat = (() => {
      try {
        return fs.statSync(lock)
      } catch {
        return null
      }
    })()
    const isStale =
      stat &&
      (Date.now() - stat.mtimeMs > LOCK_STALE_MS ||
        (holder && typeof holder.pid === 'number' && !pidAlive(holder.pid)))
    if (isStale) {
      try {
        fs.unlinkSync(lock)
      } catch {}
      continue
    }
    if (Date.now() > deadline) return null
    sleep(50 + Math.floor(Math.random() * 50))
  }
}

// ---------------------------------------------------------------- ledger

function emptyLedger() {
  return {
    version: LEDGER_VERSION,
    nextFile: 1,
    seenGen: 1,
    seenCount: 0,
    files: {},
    updatedAt: null,
  }
}

function emptyFileRecord(n, info) {
  return {
    n,
    sessionId: info.sessionId,
    isSub: info.isSub,
    agentId: info.agentId,
    projectDir: info.projectDir,
    project: null,
    offset: 0,
    size: 0,
    mtimeMs: 0,
    ino: null,
    first: null,
    last: null,
    isMissing: false,
    models: {},
    days: {},
  }
}

/**
 * Loads the ledger and its seen-ID list. seen-<gen>.txt holds one "fileN id" per
 * line; only the first `seenCount` lines are trusted (a crash between appending
 * IDs and committing the ledger leaves extra lines, which are dropped here).
 */
function loadLedger(dir) {
  const ledger = readJson(path.join(dir, 'ledger.json'), null) ?? emptyLedger()
  if (ledger.version !== LEDGER_VERSION) {
    throw new Error(`unsupported ledger version ${ledger.version}; run /tokens rebuild after upgrading`)
  }
  const seen = new Map() // id -> fileN
  const seenFile = path.join(dir, `seen-${ledger.seenGen}.txt`)
  let text = ''
  try {
    text = fs.readFileSync(seenFile, 'utf8')
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }
  let count = 0
  let start = 0
  while (count < ledger.seenCount) {
    const end = text.indexOf('\n', start)
    if (end < 0) break
    const line = text.slice(start, end)
    start = end + 1
    const sp = line.indexOf(' ')
    if (sp > 0) seen.set(line.slice(sp + 1), Number(line.slice(0, sp)))
    count++
  }
  if (start < text.length || count !== ledger.seenCount) {
    // Drop uncommitted tail (or repair a short file) by rewriting from what we trust.
    ledger.seenCount = count
    rewriteSeenSameGen(dir, ledger, seen)
  }
  return { ledger, seen }
}

function serializeSeen(seen) {
  let s = ''
  for (const [id, n] of seen) s += `${n} ${id}\n`
  return s
}

function rewriteSeenSameGen(dir, ledger, seen) {
  writeAtomic(path.join(dir, `seen-${ledger.seenGen}.txt`), serializeSeen(seen))
  ledger.seenCount = seen.size
}

/**
 * Commits a scan. Appending (the common case) adds new lines to the current
 * seen file, then writes the ledger. A rewrite (rebuild or a replaced file)
 * writes a new generation file and switches the ledger to it in one rename.
 */
function commit(dir, ledger, seen, appended, needsRewrite) {
  ledger.updatedAt = new Date().toISOString()
  if (needsRewrite) {
    const oldGen = ledger.seenGen
    ledger.seenGen = oldGen + 1
    writeAtomic(path.join(dir, `seen-${ledger.seenGen}.txt`), serializeSeen(seen))
    ledger.seenCount = seen.size
    writeAtomic(path.join(dir, 'ledger.json'), JSON.stringify(ledger))
    try {
      fs.unlinkSync(path.join(dir, `seen-${oldGen}.txt`))
    } catch {}
    return
  }
  if (appended.length > 0) {
    const fd = fs.openSync(path.join(dir, `seen-${ledger.seenGen}.txt`), 'a')
    try {
      fs.writeSync(fd, appended.join(''))
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
  }
  ledger.seenCount = seen.size
  writeAtomic(path.join(dir, 'ledger.json'), JSON.stringify(ledger))
}

// ---------------------------------------------------------------- parsing

/**
 * Extracts the usage record of one transcript line, or null. Reads only
 * metadata fields; content is never touched beyond JSON parsing.
 */
export function usageOf(obj) {
  if (!obj || obj.type !== 'assistant') return null
  const msg = obj.message
  const u = msg && msg.usage
  if (!u || typeof u !== 'object') return null
  const t = [
    num(u.input_tokens),
    num(u.output_tokens),
    num(u.cache_creation_input_tokens),
    num(u.cache_read_input_tokens),
    1,
  ]
  if (sumOf(t) === 0) return null // synthetic or empty responses
  const id = (typeof msg.id === 'string' && msg.id) || (typeof obj.requestId === 'string' && `req:${obj.requestId}`) || (typeof obj.uuid === 'string' && `uuid:${obj.uuid}`)
  if (!id) return null
  return {
    id,
    model: typeof msg.model === 'string' ? msg.model : 'unknown',
    ts: typeof obj.timestamp === 'string' ? obj.timestamp : null,
    cwd: typeof obj.cwd === 'string' ? obj.cwd : null,
    sessionId: typeof obj.sessionId === 'string' ? obj.sessionId : null,
    t,
  }
}

const num = v => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)

/**
 * Reads complete lines of `file` from byte `offset`. Calls `onLine(buf)` for
 * each complete line and returns the offset after the last newline consumed.
 * A trailing line without newline is left for the next scan unless the file has
 * been quiet for a while and the line parses (a writer that died mid-session).
 */
function readLines(file, offset, size, mtimeMs, onLine, now) {
  const fd = fs.openSync(file, 'r')
  let pos = offset
  let carry = null
  let consumed = offset
  try {
    const buf = Buffer.allocUnsafe(CHUNK)
    while (pos < size) {
      const n = fs.readSync(fd, buf, 0, Math.min(CHUNK, size - pos), pos)
      if (n <= 0) break
      pos += n
      let data = buf.subarray(0, n)
      let start = 0
      for (;;) {
        const nl = data.indexOf(NEWLINE, start)
        if (nl < 0) break
        const piece = data.subarray(start, nl)
        const line = carry ? Buffer.concat([carry, piece]) : piece
        carry = null
        onLine(line)
        start = nl + 1
      }
      if (start > 0) consumed = pos - (n - start)
      if (start < n) {
        const rest = Buffer.from(data.subarray(start))
        carry = carry ? Buffer.concat([carry, rest]) : rest
      }
    }
  } finally {
    fs.closeSync(fd)
  }
  if (carry && carry.length > 0 && now - mtimeMs > PARTIAL_LINE_GRACE_MS) {
    try {
      JSON.parse(carry.toString('utf8'))
      onLine(carry)
      consumed += carry.length
    } catch {}
  }
  return consumed
}

// ---------------------------------------------------------------- scanning

function bump(map, key, t) {
  addInto((map[key] ??= zero()), t)
}

function removeFileIds(seen, n) {
  for (const [id, owner] of seen) if (owner === n) seen.delete(id)
}

/**
 * Scans transcripts under `root` into the ledger. `rebuild` reprocesses every
 * transcript that still exists from byte 0 while keeping the records (and seen
 * IDs) of transcripts that no longer exist.
 */
export function scan({ root, ledgerDir, rebuild = false, now = Date.now() }) {
  fs.mkdirSync(ledgerDir, { recursive: true })
  const release = acquireLock(ledgerDir)
  if (!release) return { ledger: loadLedger(ledgerDir).ledger, stats: { isBusy: true } }
  try {
    const { ledger, seen } = loadLedger(ledgerDir)
    const stats = { files: 0, scannedFiles: 0, newResponses: 0, malformedLines: 0, replacedFiles: 0, missingFiles: 0, isBusy: false }
    let needsRewrite = rebuild
    const appended = []

    const found = listTranscripts(root)
    const foundSet = new Set(found)
    stats.files = found.length

    for (const [file, rec] of Object.entries(ledger.files)) {
      rec.isMissing = !foundSet.has(file)
      if (rec.isMissing) stats.missingFiles++
    }

    // Stat everything first, so rebuild can process files oldest first: the
    // original of a resumed or forked session then claims its responses.
    const entries = []
    for (const file of found) {
      let st
      try {
        st = fs.statSync(file)
      } catch {
        continue
      }
      entries.push({ file, st, born: st.birthtimeMs || st.mtimeMs })
    }
    entries.sort((a, b) => a.born - b.born || (a.file < b.file ? -1 : 1))

    if (rebuild) {
      for (const { file } of entries) {
        const rec = ledger.files[file]
        if (rec) removeFileIds(seen, rec.n)
        delete ledger.files[file]
      }
    }

    for (const { file, st } of entries) {
      let rec = ledger.files[file]
      const ino = st.ino ? String(st.ino) : null
      if (rec && (st.size < rec.offset || (rec.ino && ino && rec.ino !== ino))) {
        // Truncated or replaced: forget what this file contributed and read it again.
        removeFileIds(seen, rec.n)
        needsRewrite = true
        stats.replacedFiles++
        rec = null
      }
      if (!rec) {
        rec = emptyFileRecord(ledger.nextFile++, classify(root, file))
        ledger.files[file] = rec
      }
      rec.ino = ino
      if (st.size === rec.offset) {
        rec.size = st.size
        rec.mtimeMs = st.mtimeMs
        continue
      }
      stats.scannedFiles++
      rec.offset = readLines(
        file,
        rec.offset,
        st.size,
        st.mtimeMs,
        line => {
          if (line.indexOf(USAGE_MARKER) < 0) return
          let obj
          try {
            obj = JSON.parse(line.toString('utf8'))
          } catch {
            stats.malformedLines++
            return
          }
          const u = usageOf(obj)
          if (!u) return
          if (!rec.project && u.cwd) rec.project = u.cwd
          if (seen.has(u.id)) return
          seen.set(u.id, rec.n)
          appended.push(`${rec.n} ${u.id}\n`)
          stats.newResponses++
          bump(rec.models, u.model, u.t)
          const day = u.ts ? localDay(u.ts) : null
          if (day) {
            const dm = (rec.days[day] ??= {})
            bump(dm, u.model, u.t)
            if (!rec.first || u.ts < rec.first) rec.first = u.ts
            if (!rec.last || u.ts > rec.last) rec.last = u.ts
          }
        },
        now,
      )
      rec.size = st.size
      rec.mtimeMs = st.mtimeMs
    }

    commit(ledgerDir, ledger, seen, appended, needsRewrite)
    return { ledger, stats }
  } finally {
    release()
  }
}

// ---------------------------------------------------------------- summary

function shortProject(rec) {
  if (rec.project) return rec.project
  return rec.projectDir || 'unknown'
}

/** Builds the JSON summary the mod renders. Pure: reads only the ledger. */
export function summarize(ledger, { sessionId = null, days = 30, now = Date.now() } = {}) {
  const all = zero()
  const allModels = {}
  const sessions = new Map()
  const dayTotals = {}
  let earliest = null
  let missing = 0

  for (const rec of Object.values(ledger.files)) {
    if (rec.isMissing) missing++
    const ft = zero()
    for (const [m, t] of Object.entries(rec.models)) {
      addInto(ft, t)
      bump(allModels, m, t)
    }
    addInto(all, ft)
    for (const [d, models] of Object.entries(rec.days)) {
      for (const t of Object.values(models)) bump(dayTotals, d, t)
    }
    if (rec.first && (!earliest || rec.first < earliest)) earliest = rec.first

    let s = sessions.get(rec.sessionId)
    if (!s) {
      s = { id: rec.sessionId, project: null, main: zero(), sub: zero(), models: {}, first: null, last: null, agents: 0 }
      sessions.set(rec.sessionId, s)
    }
    addInto(rec.isSub ? s.sub : s.main, ft)
    if (rec.isSub && ft[4] > 0) s.agents++
    for (const [m, t] of Object.entries(rec.models)) bump(s.models, m, t)
    if (!rec.isSub || !s.project) s.project = rec.project ?? s.project
    if (!s.project) s.project = shortProject(rec)
    if (rec.first && (!s.first || rec.first < s.first)) s.first = rec.first
    if (rec.last && (!s.last || rec.last > s.last)) s.last = rec.last
  }

  for (const s of sessions.values()) s.total = addInto(addInto(zero(), s.main), s.sub)

  const modelsList = obj =>
    Object.entries(obj)
      .map(([model, t]) => ({ model, ...totalsObject(t) }))
      .sort((a, b) => b.total - a.total)

  // History: the last `days` local days, zero-filled, oldest first.
  const history = []
  const today = new Date(now)
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i)
    const key = localDay(d.toISOString())
    const t = dayTotals[key] ?? zero()
    history.push({ date: key, total: sumOf(t), cacheRead: t[3], responses: t[4] })
  }
  const windowSum = n => {
    const t = zero()
    for (let i = 0; i < n; i++) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i)
      const v = dayTotals[localDay(d.toISOString())]
      if (v) addInto(t, v)
    }
    return totalsObject(t)
  }

  const projectTotals = new Map()
  for (const s of sessions.values()) {
    const key = s.project ?? 'unknown'
    addInto(projectTotals.get(key) ?? projectTotals.set(key, zero()).get(key), s.total)
  }

  const current = sessionId ? sessions.get(sessionId) : null
  const sessionsWithUsage = [...sessions.values()].filter(s => s.total[4] > 0)

  return {
    ok: true,
    ledgerVersion: ledger.version,
    updatedAt: ledger.updatedAt,
    session: sessionId
      ? current
        ? {
            id: current.id,
            project: current.project,
            first: current.first,
            last: current.last,
            totals: totalsObject(current.total),
            main: totalsObject(current.main),
            subagents: totalsObject(current.sub),
            subagentCount: current.agents,
            models: modelsList(current.models),
          }
        : { id: sessionId, project: null, first: null, last: null, totals: totalsObject(zero()), main: totalsObject(zero()), subagents: totalsObject(zero()), subagentCount: 0, models: [] }
      : null,
    allTime: {
      totals: totalsObject(all),
      models: modelsList(allModels),
      sessions: sessionsWithUsage.length,
      earliest,
      transcripts: Object.keys(ledger.files).length,
      missingTranscripts: missing,
    },
    history: {
      days: history,
      today: windowSum(1),
      last7: windowSum(7),
      last30: windowSum(30),
    },
    topProjects: [...projectTotals.entries()]
      .map(([project, t]) => ({ project, ...totalsObject(t) }))
      .filter(p => p.responses > 0)
      .sort((a, b) => b.total - a.total)
      .slice(0, 5),
    topSessions: sessionsWithUsage
      .map(s => ({ id: s.id, project: s.project, last: s.last, ...totalsObject(s.total) }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 5),
  }
}

// ---------------------------------------------------------------- cli

function parseArgs(argv) {
  const [cmd, ...rest] = argv
  const opts = { cmd }
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i]
    if (!k.startsWith('--')) throw new UsageError(`unexpected argument ${k}`)
    const v = rest[i + 1]
    if (v === undefined) throw new UsageError(`missing value for ${k}`)
    opts[k.slice(2)] = v
    i++
  }
  return opts
}

class UsageError extends Error {}

export function main(argv) {
  let opts
  try {
    opts = parseArgs(argv)
    if (!['scan', 'rebuild', 'summary'].includes(opts.cmd)) throw new UsageError('command must be scan, rebuild or summary')
  } catch (err) {
    process.stdout.write(JSON.stringify({ ok: false, error: err.message }) + '\n')
    return 2
  }
  const root = opts.root ?? path.join(configDir(), 'projects')
  const ledgerDir = opts.ledger ?? path.join(configDir(), 'tokenlens')
  const days = Math.min(366, Math.max(1, Number(opts.days ?? 30) || 30))
  const started = Date.now()
  try {
    let ledger
    let stats = null
    if (opts.cmd === 'summary') {
      fs.mkdirSync(ledgerDir, { recursive: true })
      ledger = readJson(path.join(ledgerDir, 'ledger.json'), null) ?? emptyLedger()
    } else {
      ;({ ledger, stats } = scan({ root, ledgerDir, rebuild: opts.cmd === 'rebuild' }))
    }
    const out = summarize(ledger, { sessionId: opts.session ?? null, days })
    out.stats = { ...stats, durationMs: Date.now() - started, rootExists: fs.existsSync(root) }
    process.stdout.write(JSON.stringify(out) + '\n')
    return 0
  } catch (err) {
    process.stdout.write(JSON.stringify({ ok: false, error: String(err && err.message ? err.message : err) }) + '\n')
    return 1
  }
}

const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
})()
if (isMain) process.exitCode = main(process.argv.slice(2))
