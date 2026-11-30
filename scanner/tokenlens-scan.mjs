#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const LEDGER_VERSION = 2
const SLOT_MS = 600_000
const CHUNK = 1 << 20
const LOCK_STALE_MS = 120_000
const LOCK_WAIT_MS = 25_000
const PARTIAL_LINE_GRACE_MS = 5 * 60_000
const USAGE_MARKER = Buffer.from('"usage"')
const NEWLINE = 0x0a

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

function configDir() {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
}

export function localDay(ts) {
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return null
  return dayKeyOf(d)
}

function dayKeyOf(d) {
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}

export const slotOf = ms => Math.floor(ms / SLOT_MS)

function dayDate(key) {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, m - 1, d)
}

export function addDays(key, n) {
  const d = dayDate(key)
  return dayKeyOf(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n))
}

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

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (err) {
    if (err.code === 'ENOENT') return fallback
    throw new Error(`cannot read ${path.basename(file)}: ${err.message}`)
  }
}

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

function pidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err.code === 'EPERM'
  }
}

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

    buckets: {},
    noHourly: {},
  }
}

function loadLedger(dir) {
  const ledger = readJson(path.join(dir, 'ledger.json'), null) ?? emptyLedger()
  checkVersion(ledger)
  const seen = new Map()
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
    ledger.seenCount = count
    rewriteSeenSameGen(dir, ledger, seen)
  }
  return { ledger, seen }
}

function checkVersion(ledger) {
  if (ledger.version === 1 || ledger.version === LEDGER_VERSION) return
  throw new Error(`ledger version ${ledger.version} was written by a newer TokenLens; update the mod (nothing was changed)`)
}

function peekLedger(dir) {
  const ledger = readJson(path.join(dir, 'ledger.json'), null) ?? emptyLedger()
  checkVersion(ledger)
  return ledger
}

function backupV1(dir, raw) {
  const name = `backup-v1-${new Date().toISOString().replace(/[:.]/g, '-')}`
  const tmp = path.join(dir, `${name}.tmp-${process.pid}`)
  fs.mkdirSync(tmp, { recursive: true })
  const files = ['ledger.json', `seen-${raw.seenGen}.txt`]
  for (const f of files) {
    const src = path.join(dir, f)
    if (!fs.existsSync(src)) continue
    fs.copyFileSync(src, path.join(tmp, f))
    const fd = fs.openSync(path.join(tmp, f), 'r')
    try {
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
  }
  fs.renameSync(tmp, path.join(dir, name))
  return name
}

const dayVec = models => {
  const t = zero()
  for (const v of Object.values(models)) addInto(t, v)
  return t
}

export function migrateV1(ledger, seen, now = Date.now()) {
  const report = { files: 0, reread: 0, withoutDetail: 0 }
  for (const [file, rec] of Object.entries(ledger.files)) {
    report.files++
    rec.buckets = {}
    rec.noHourly = {}
    const readDays = {}
    const readBuckets = {}
    if (rec.offset > 0) {
      try {
        const st = fs.statSync(file)
        const counted = new Set()
        readLines(
          file,
          0,
          Math.min(st.size, rec.offset),
          0,
          line => {
            if (line.indexOf(USAGE_MARKER) < 0) return
            let obj
            try {
              obj = JSON.parse(line.toString('utf8'))
            } catch {
              return
            }
            const u = usageOf(obj)
            if (!u || !u.ts || seen.get(u.id) !== rec.n || counted.has(u.id)) return
            counted.add(u.id)
            const ms = Date.parse(u.ts)
            const day = localDay(u.ts)
            if (!day || !Number.isFinite(ms)) return
            addInto((readDays[day] ??= zero()), u.t)
            bump((readBuckets[day] ??= {}), slotOf(ms), u.t)
          },
          now,
        )
        report.reread++
      } catch {}
    }
    let isPartial = false
    for (const [day, models] of Object.entries(rec.days)) {
      const stored = dayVec(models)
      const got = readDays[day]
      if (got && got.every((v, i) => v <= stored[i])) {
        Object.assign(rec.buckets, readBuckets[day])
        const rest = subInto(stored, got)
        if (rest.some(v => v !== 0)) {
          rec.noHourly[day] = rest
          isPartial = true
        }
      } else {
        rec.noHourly[day] = stored
        isPartial = true
      }
    }
    if (isPartial) report.withoutDetail++
  }
  ledger.version = LEDGER_VERSION
  return report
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
  if (sumOf(t) === 0) return null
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

function bump(map, key, t) {
  addInto((map[key] ??= zero()), t)
}

function removeFileIds(seen, n) {
  for (const [id, owner] of seen) if (owner === n) seen.delete(id)
}

export function scan({ root, ledgerDir, rebuild = false, now = Date.now(), failBeforeCommit = false }) {
  fs.mkdirSync(ledgerDir, { recursive: true })
  const release = acquireLock(ledgerDir)
  if (!release) return { ledger: peekLedger(ledgerDir), stats: { isBusy: true } }
  try {
    const raw = readJson(path.join(ledgerDir, 'ledger.json'), null)
    if (raw) checkVersion(raw)
    const backup = raw && raw.version === 1 ? backupV1(ledgerDir, raw) : null
    const { ledger, seen } = loadLedger(ledgerDir)
    const stats = { files: 0, scannedFiles: 0, newResponses: 0, malformedLines: 0, replacedFiles: 0, missingFiles: 0, isBusy: false, migration: null }
    if (ledger.version === 1) stats.migration = { backup, ...migrateV1(ledger, seen, now) }
    let needsRewrite = rebuild
    const appended = []

    const found = listTranscripts(root)
    const foundSet = new Set(found)
    stats.files = found.length

    for (const [file, rec] of Object.entries(ledger.files)) {
      rec.isMissing = !foundSet.has(file)
      if (rec.isMissing) stats.missingFiles++
    }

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
            bump((rec.buckets ??= {}), slotOf(Date.parse(u.ts)), u.t)
            if (!rec.first || u.ts < rec.first) rec.first = u.ts
            if (!rec.last || u.ts > rec.last) rec.last = u.ts
          }
        },
        now,
      )
      rec.size = st.size
      rec.mtimeMs = st.mtimeMs
    }

    if (failBeforeCommit) throw new Error('simulated crash before commit')
    commit(ledgerDir, ledger, seen, appended, needsRewrite)
    return { ledger, stats }
  } finally {
    release()
  }
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export const MAX_SESSION_DAYS = 7

function compact(n) {
  const abs = Math.abs(n)
  const fmt = (v, unit) => `${(v >= 100 ? v.toFixed(0) : v.toFixed(1)).replace(/\.0$/, '')}${unit}`
  if (abs >= 1e12) return fmt(n / 1e12, 'T')
  if (abs >= 1e9) return fmt(n / 1e9, 'B')
  if (abs >= 1e6) return fmt(n / 1e6, 'M')
  if (abs >= 1e3) return fmt(n / 1e3, 'K')
  return String(Math.round(n))
}

export function dayLabel(key) {
  const d = dayDate(key)
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`
}

export function levelsFor(values) {
  const nz = values.filter(v => v > 0).sort((a, b) => a - b)
  if (nz.length === 0) return () => 0
  if (nz[0] === nz[nz.length - 1]) return v => (v > 0 ? 4 : 0)
  const q = p => nz[Math.floor(p * (nz.length - 1))]
  const q1 = q(0.25)
  const q2 = q(0.5)
  const q3 = q(0.75)
  return v => (v <= 0 ? 0 : v <= q1 ? 1 : v <= q2 ? 2 : v <= q3 ? 3 : 4)
}

function finishCells(raw) {
  const level = levelsFor(raw.filter(Boolean).map(c => c[0]))
  return c => (c === null ? null : c[0] > 0 ? [c[0], c[1], level(c[0])] : 0)
}

const recBuckets = rec => rec.buckets ?? {}

const recNoHourly = rec => {
  if (rec.buckets) return rec.noHourly ?? {}
  const out = {}
  for (const [d, models] of Object.entries(rec.days)) out[d] = dayVec(models)
  return out
}

function collect(recs, window) {
  const c = { totals: zero(), models: {}, main: zero(), sub: zero(), agents: 0, perDay: {}, perSession: new Map(), recs: [] }
  for (const rec of recs) {
    const ft = zero()
    if (window) {
      for (const [d, models] of Object.entries(rec.days)) {
        if (d < window.from || d > window.to) continue
        for (const [m, t] of Object.entries(models)) {
          addInto(ft, t)
          bump(c.models, m, t)
        }
        bump(c.perDay, d, dayVec(models))
      }
    } else {
      for (const [m, t] of Object.entries(rec.models)) {
        addInto(ft, t)
        bump(c.models, m, t)
      }
      for (const [d, models] of Object.entries(rec.days)) bump(c.perDay, d, dayVec(models))
    }
    if (ft[4] === 0 && sumOf(ft) === 0) continue
    addInto(c.totals, ft)
    addInto(rec.isSub ? c.sub : c.main, ft)
    if (rec.isSub) c.agents++
    addInto(c.perSession.get(rec.sessionId) ?? c.perSession.set(rec.sessionId, zero()).get(rec.sessionId), ft)
    c.recs.push(rec)
  }
  return c
}

const modelsList = obj =>
  Object.entries(obj)
    .map(([model, t]) => ({ model, ...totalsObject(t) }))
    .sort((a, b) => b.total - a.total)

function dayStats(perDay) {
  let active = 0
  let sum = 0
  let busiest = null
  for (const [date, t] of Object.entries(perDay)) {
    const total = sumOf(t)
    if (total <= 0) continue
    active++
    sum += total
    if (!busiest || total > busiest.total || (total === busiest.total && date > busiest.date)) busiest = { date, total }
  }
  return { activeDays: active, busiestDay: busiest, averagePerActiveDay: active ? Math.round(sum / active) : 0 }
}

function baseRange(key, title, headline, c, info, withTops) {
  let topSessions = null
  let topProjects = null
  if (withTops) {
    const rows = [...c.perSession.entries()].map(([id, t]) => ({ id, project: info.get(id)?.project ?? null, last: info.get(id)?.last ?? null, ...totalsObject(t) }))
    topSessions = rows
      .filter(s => s.responses > 0)
      .sort((a, b) => b.total - a.total)
      .slice(0, 5)
    const projects = new Map()
    for (const [id, t] of c.perSession) {
      const p = info.get(id)?.project ?? 'unknown'
      addInto(projects.get(p) ?? projects.set(p, zero()).get(p), t)
    }
    topProjects = [...projects.entries()]
      .map(([project, t]) => ({ project, ...totalsObject(t) }))
      .filter(p => p.responses > 0)
      .sort((a, b) => b.total - a.total)
      .slice(0, 5)
  }
  return {
    key,
    title,
    headline,
    totals: totalsObject(c.totals),
    models: modelsList(c.models),
    main: totalsObject(c.main),
    subagents: totalsObject(c.sub),
    subagentCount: c.agents,
    stats: dayStats(c.perDay),
    topSessions,
    topProjects,
    grid: null,
    notes: [],
  }
}

function hourGrid(recs, dayKeys, slotMinutes) {
  const nRows = slotMinutes === 10 ? 6 : 1
  const index = new Map(dayKeys.map(k => [k, Array.from({ length: nRows }, () => Array.from({ length: 24 }, () => [0, 0]))]))
  if (dayKeys.length > 0) {
    const sorted = [...dayKeys].sort()
    const lo = slotOf(dayDate(sorted[0]).getTime())
    const hi = slotOf(dayDate(addDays(sorted[sorted.length - 1], 1)).getTime())
    for (const rec of recs) {
      for (const [k, v] of Object.entries(recBuckets(rec))) {
        const s = Number(k)
        if (s < lo || s >= hi) continue
        const d = new Date(s * SLOT_MS)
        const rows = index.get(dayKeyOf(d))
        if (!rows) continue
        const cell = rows[nRows === 6 ? Math.floor(d.getMinutes() / 10) : 0][d.getHours()]
        cell[0] += sumOf(v)
        cell[1] += v[3]
      }
    }
  }
  const finish = finishCells([...index.values()].flat(2))
  const rowOf = (label, cells, date) => {
    const out = cells.map(finish)
    return { label, ...(date ? { date } : {}), total: cells.reduce((n, c) => n + c[0], 0), cells: out }
  }
  let blocks
  if (nRows === 6) {
    blocks = dayKeys.map(k => {
      const rows = index.get(k).map((cells, i) => rowOf(`:${i}0`, cells))
      return { date: k, label: dayLabel(k), total: rows.reduce((n, r) => n + r.total, 0), rows }
    })
  } else {
    const rows = dayKeys.map(k => rowOf(dayLabel(k), index.get(k)[0], k))
    blocks = [{ date: null, label: '', total: rows.reduce((n, r) => n + r.total, 0), rows }]
  }
  return { kind: 'hours', slotMinutes, blocks, total: blocks.reduce((n, b) => n + b.total, 0) }
}

function calendarGrid(perDay, from, to, today) {
  const start = addDays(from, -dayDate(from).getDay())
  const raw = []
  const months = []
  let key = start
  for (let w = 0; key <= to; w++) {
    const week = []
    for (let i = 0; i < 7; i++) {
      if (key < from || key > to) week.push(null)
      else if (key > today) week.push([0, 0])
      else {
        const t = perDay[key]
        week.push(t ? [sumOf(t), t[3]] : [0, 0])
      }
      if (key >= from && key <= to && key.endsWith('-01')) months.push({ week: w, label: MONTHS[Number(key.slice(5, 7)) - 1] })
      key = addDays(key, 1)
    }
    raw.push(week)
  }
  if (months.length === 0 || months[0].week > 1) months.unshift({ week: 0, label: MONTHS[Number(from.slice(5, 7)) - 1] })
  const finish = finishCells(raw.flat())
  const weeks = raw.map(w => w.map(finish))
  const total = raw.flat().reduce((n, c) => n + (c ? c[0] : 0), 0)
  return { kind: 'calendar', start, weeks, months, total }
}

const sumNoHourly = (recs, days) => {
  const set = new Set(days)
  let n = 0
  for (const rec of recs) for (const [d, t] of Object.entries(recNoHourly(rec))) if (set.has(d)) n += sumOf(t)
  return n
}

function gridNotes(range, grid, noHourly, hidden) {
  const notes = []
  if (hidden.days > 0) notes.push(`${hidden.days} older day${hidden.days === 1 ? '' : 's'} of this session not shown (${compact(hidden.total)} tokens).`)
  if (noHourly > 0) notes.push(`${compact(noHourly)} tokens in this range have no hourly detail (older records of deleted transcripts), so the grid shows less than the total.`)
  const unplaced = range.totals.total - grid.total - noHourly - hidden.total
  if (unplaced !== 0) notes.push(`${compact(Math.abs(unplaced))} tokens are not placed in the grid (missing timestamps or a time zone change).`)
  grid.missing = { noHourly, hiddenDays: hidden.days, hiddenTotal: hidden.total, unplaced }
  return notes
}

export function summarize(ledger, { sessionId = null, now = Date.now() } = {}) {
  const recs = Object.values(ledger.files)
  const today = dayKeyOf(new Date(now))

  const info = new Map()
  let earliest = null
  let missing = 0
  for (const rec of recs) {
    if (rec.isMissing) missing++
    if (rec.first && (!earliest || rec.first < earliest)) earliest = rec.first
    let s = info.get(rec.sessionId)
    if (!s) info.set(rec.sessionId, (s = { project: null, first: null, last: null }))
    if (!rec.isSub || !s.project) s.project = rec.project ?? s.project
    if (!s.project) s.project = rec.project || rec.projectDir || 'unknown'
    if (rec.first && (!s.first || rec.first < s.first)) s.first = rec.first
    if (rec.last && (!s.last || rec.last > s.last)) s.last = rec.last
  }

  const sessionRecs = sessionId ? recs.filter(r => r.sessionId === sessionId) : []
  const sc = collect(sessionRecs, null)
  const session = baseRange('session', 'Session', 'in this session', sc, info, false)
  {
    const active = Object.keys(sc.perDay)
      .filter(d => sumOf(sc.perDay[d]) > 0)
      .sort()
      .reverse()
    const shown = active.slice(0, MAX_SESSION_DAYS)
    const hiddenDays = active.slice(MAX_SESSION_DAYS)
    session.grid = hourGrid(sessionRecs, shown, 10)
    session.notes = gridNotes(session, session.grid, sumNoHourly(sessionRecs, shown), {
      days: hiddenDays.length,
      total: hiddenDays.reduce((n, d) => n + sumOf(sc.perDay[d]), 0),
    })
  }

  const from7 = addDays(today, -6)
  const c7 = collect(recs, { from: from7, to: today })
  const days7 = baseRange('days7', '7 Days', 'in the last 7 days', c7, info, true)
  {
    const keys = Array.from({ length: 7 }, (_, i) => addDays(from7, i))
    days7.grid = hourGrid(c7.recs, keys, 60)
    days7.notes = gridNotes(days7, days7.grid, sumNoHourly(c7.recs, keys), { days: 0, total: 0 })
  }

  const from30 = addDays(today, -29)
  const c30 = collect(recs, { from: from30, to: today })
  const days30 = baseRange('days30', '30 Days', 'in the last 30 days', c30, info, true)
  days30.grid = calendarGrid(c30.perDay, from30, today, today)

  const ca = collect(recs, null)
  const allTimeRange = baseRange('allTime', 'All Time', 'all time', ca, info, true)
  const yearSet = new Set()
  for (const [d, t] of Object.entries(ca.perDay)) if (sumOf(t) > 0) yearSet.add(Number(d.slice(0, 4)))
  const years = [...yearSet]
    .sort((a, b) => b - a)
    .map(year => {
      const grid = calendarGrid(ca.perDay, `${year}-01-01`, `${year}-12-31`, today)
      let cacheRead = 0
      for (const [d, t] of Object.entries(ca.perDay)) if (d.startsWith(`${year}-`)) cacheRead += t[3]
      return { year, total: grid.total, cacheRead, grid }
    })
  const thisYear = Number(today.slice(0, 4))
  allTimeRange.years = years
  allTimeRange.defaultYear = yearSet.has(thisYear) || years.length === 0 ? thisYear : years[0].year
  const inYears = years.reduce((n, y) => n + y.total, 0)
  if (allTimeRange.totals.total > inYears) {
    allTimeRange.notes.push(`${compact(allTimeRange.totals.total - inYears)} tokens have no usable timestamp and are in no year's grid.`)
  }

  const current = sessionId ? info.get(sessionId) : null
  const sessionsWithUsage = [...ca.perSession.values()].filter(t => t[4] > 0).length
  const todayTotals = ca.perDay[today] ?? zero()

  return {
    ok: true,
    ledgerVersion: ledger.version,
    updatedAt: ledger.updatedAt,
    session: sessionId
      ? {
          id: sessionId,
          project: current?.project ?? null,
          first: current?.first ?? null,
          last: current?.last ?? null,
          totals: session.totals,
          main: session.main,
          subagents: session.subagents,
          subagentCount: session.subagentCount,
          models: session.models,
        }
      : null,
    allTime: {
      totals: allTimeRange.totals,
      models: allTimeRange.models,
      sessions: sessionsWithUsage,
      earliest,
      transcripts: recs.length,
      missingTranscripts: missing,
    },
    history: { today: totalsObject(todayTotals), last7: days7.totals, last30: days30.totals },
    ranges: { session, days7, days30, allTime: allTimeRange },
  }
}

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
  const started = Date.now()
  try {
    let ledger
    let stats = null
    if (opts.cmd === 'summary') {
      ledger = peekLedger(ledgerDir)
    } else {
      ;({ ledger, stats } = scan({ root, ledgerDir, rebuild: opts.cmd === 'rebuild' }))
    }
    const out = summarize(ledger, { sessionId: opts.session ?? null })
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
