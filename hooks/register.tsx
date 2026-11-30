// TokenLens: token usage for the current session and all time.
//
// Transcripts are the single source of truth. Events (session start, the end of
// every turn, /tokens) only trigger the scanner script, which reads transcripts
// incrementally into a ledger and prints a JSON summary. Nothing here calls the
// model, and nothing leaves the machine.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { RangeKey, Summary, View } from '../types'
import { statusLine, textReport } from './format'
import { RANGES, paneTree } from './view'

const PANE = 'tokenlens'
const TITLE = 'TokenLens'
// view-2: the summary carries `ranges` (TokenLens 0.2); a view-1 value is dropped.
const view = atom({ plugin: 'tokenlens', key: 'view' } as const, { phase: 'loading', summary: null, error: null, scannedAt: null }, { shape: 'view-2' })
const range = atom({ plugin: 'tokenlens', key: 'range' } as const, 'session', { shape: 'range-1' })
const year = atom({ plugin: 'tokenlens', key: 'year' } as const, null, { shape: 'year-1' })
const STORE_RANGE = 'range'

const isRange = (v: unknown): v is RangeKey => RANGES.some(r => r.key === v)

/** Selecting a range only changes state: no scan, no model call. Remembered across sessions. */
async function selectRange($: EngineInterface, next: RangeKey): Promise<void> {
  await update($, range, () => next)
  await $.store.set(STORE_RANGE, next).catch(err => $.ui.log(`could not remember the range: ${err instanceof Error ? err.message : String(err)}`))
}

type Mode = 'scan' | 'rebuild'

// Module state: the scan in flight and whether another was asked for meanwhile.
let inFlight: Promise<void> | null = null
let pending: Mode | null = null
let nodeBinary: string | null = null

/** Node executables to try, in order. The desktop app can start with a short PATH. */
async function nodeCandidates($: EngineInterface): Promise<string[]> {
  const fromEnv = await $.env.get('TOKENLENS_NODE')
  const info = await $.session.info().catch(() => null)
  const platform = info?.platform
  const list = [fromEnv, 'node']
  if (platform === 'windows') list.push('node.exe', 'C:\\Program Files\\nodejs\\node.exe')
  else list.push('/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node')
  return [...new Set(list.filter((x): x is string => Boolean(x)))]
}

async function runScanner($: EngineInterface, mode: Mode): Promise<Summary> {
  const script = `${$.plugin.root}/scanner/tokenlens-scan.mjs`
  const sessionId = await $.session.id()
  const argv = [script, mode, '--session', sessionId]
  const timeoutMs = mode === 'rebuild' ? 600_000 : 120_000
  const candidates = nodeBinary ? [nodeBinary] : await nodeCandidates($)
  let lastError = 'Node.js was not found'
  for (const bin of candidates) {
    let res
    try {
      res = await $.process.run([bin, ...argv], { timeoutMs })
    } catch (err) {
      lastError = `could not start ${bin}: ${err instanceof Error ? err.message : String(err)}`
      continue
    }
    nodeBinary = bin
    let parsed: { ok?: boolean; error?: string } | null = null
    try {
      parsed = JSON.parse(res.stdout.trim().split('\n').pop() ?? '')
    } catch {
      throw new Error(res.stderr.trim().split('\n').pop() || `scanner exited with code ${res.exitCode}`)
    }
    if (!parsed || parsed.ok !== true) throw new Error(parsed?.error ?? `scanner exited with code ${res.exitCode}`)
    return parsed as Summary
  }
  nodeBinary = null
  throw new Error(`${lastError}. Install Node.js 18+ or set TOKENLENS_NODE to its path.`)
}

/** Runs a scan now, or queues one behind the scan in flight. Never throws. */
function refresh($: EngineInterface, mode: Mode = 'scan'): Promise<void> {
  if (inFlight) {
    if (pending !== 'rebuild') pending = mode
    return inFlight
  }
  inFlight = (async () => {
    let next: Mode | null = mode
    while (next) {
      const current = next
      pending = null
      await update($, view, (v): View => ({ ...v, phase: 'loading' }))
      try {
        const summary = await runScanner($, current)
        await update($, view, (): View => ({ phase: 'idle', summary, error: null, scannedAt: Date.now() }))
        $.ui.status(statusLine(summary))
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        await update($, view, (v): View => ({ ...v, phase: 'error', error: message }))
        $.ui.status(`TokenLens: scan failed (${message.slice(0, 60)})`)
      }
      next = pending
    }
  })().finally(() => {
    inFlight = null
  })
  return inFlight
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    $.ui.status(statusLine(null))
    void refresh($)
    try {
      const stored = await $.store.get(STORE_RANGE)
      if (isRange(stored)) await update($, range, () => stored)
    } catch (err) {
      $.ui.log(`could not read the remembered range: ${err instanceof Error ? err.message : String(err)}`)
    }
    try {
      await $.command.register({
        name: 'tokens',
        description: 'Show token usage for this session and all time',
        argumentHint: '[refresh | rebuild]',
      })
    } catch (err) {
      $.ui.log(`could not register /tokens: ${err instanceof Error ? err.message : String(err)}`)
    }
    return started
  })

  // Every finished turn (main loop and subagents) triggers a rescan. The numbers
  // come from the transcripts, never from this event, so nothing is counted twice.
  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    void refresh($)
    return result
  })

  on('command.run', { command: 'tokens' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg !== '' && arg !== 'refresh' && arg !== 'rebuild') {
      return { text: 'Usage: /tokens [refresh | rebuild]', isTextDisplayOnly: true }
    }
    if (arg === '') {
      const opened = await $.ui.open({ id: PANE, title: TITLE }).catch(() => ({ isPlaced: false }))
      await refresh($)
      const v = await read($, view)
      if (opened.isPlaced) return { text: 'TokenLens pane opened.', isTextDisplayOnly: true }
      return { text: v.summary ? textReport(v.summary) : `TokenLens: ${v.error ?? 'no data yet'}`, isTextDisplayOnly: true }
    }
    await refresh($, arg === 'rebuild' ? 'rebuild' : 'scan')
    const v = await read($, view)
    if (v.phase === 'error' || !v.summary) {
      return { text: `TokenLens ${arg} failed: ${v.error ?? 'no data'}`, isTextDisplayOnly: true }
    }
    const done = arg === 'rebuild' ? 'Rebuilt the ledger from the transcripts on disk.' : 'Rescanned transcripts.'
    return { text: `${done}\n${textReport(v.summary)}`, isTextDisplayOnly: true }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const v = await read($, view)
    return paneTree(ui, v, {
      surface: e.surface,
      columns: e.props.bodyColumns,
      range: await read($, range),
      year: await read($, year),
      onRefresh: () => refresh($, 'scan'),
      onRebuild: () => refresh($, 'rebuild'),
      onRange: next => selectRange($, next),
      onYear: y => update($, year, () => y),
    })
  })
}
