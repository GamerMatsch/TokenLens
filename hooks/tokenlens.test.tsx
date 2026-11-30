// Mod tests: run with `claude plugin test .`
// The scanner process is stubbed: these tests cover the hooks, the status line
// and the pane on every surface. tests/scanner.test.mjs covers the scanner.
import { expect, test } from 'claude-code/testing'
import type { Engine, TestBody } from 'claude-code/testing'

type On = Parameters<TestBody>[1]

import type { Summary } from '../types'

const SESSION = 'sess-0001'

const totals = (input: number, output: number, cacheWrite: number, cacheRead: number, responses: number) => ({
  input,
  output,
  cacheWrite,
  cacheRead,
  total: input + output + cacheWrite + cacheRead,
  responses,
})

function summary(overrides: Partial<Summary> = {}): Summary {
  const days = Array.from({ length: 30 }, (_, i) => ({
    date: `2026-11-${String(i + 1).padStart(2, '0')}`,
    total: i === 29 ? 1_200_000 : i * 1000,
    cacheRead: i === 29 ? 1_000_000 : i * 500,
    responses: i,
  }))
  return {
    ok: true,
    ledgerVersion: 1,
    updatedAt: '2026-11-30T08:00:00.000Z',
    session: {
      id: SESSION,
      project: '/work/alpha',
      first: '2026-11-30T07:00:00.000Z',
      last: '2026-11-30T08:00:00.000Z',
      totals: totals(100, 50_000, 150_000, 1_000_000, 20),
      main: totals(90, 40_000, 100_000, 900_000, 15),
      subagents: totals(10, 10_000, 50_000, 100_000, 5),
      subagentCount: 2,
      models: [{ model: 'claude-test-1', ...totals(100, 50_000, 150_000, 1_000_000, 20) }],
    },
    allTime: {
      totals: totals(5_000, 3_000_000, 6_500_000, 75_000_000, 900),
      models: [{ model: 'claude-test-1', ...totals(5_000, 3_000_000, 6_500_000, 75_000_000, 900) }],
      sessions: 42,
      earliest: '2026-11-05T18:52:37.138Z',
      transcripts: 50,
      missingTranscripts: 3,
    },
    history: { days, today: totals(0, 0, 200_000, 1_000_000, 20), last7: totals(0, 0, 0, 2_000_000, 40), last30: totals(0, 0, 0, 3_000_000, 90) },
    topProjects: [{ project: '/Users/someone/work/alpha', ...totals(0, 0, 0, 50_000_000, 10) }],
    topSessions: [{ id: SESSION, project: '/work/alpha', last: '2026-11-30T08:00:00.000Z', ...totals(0, 0, 0, 1_200_000, 20) }],
    stats: { durationMs: 12, rootExists: true },
    ...overrides,
  }
}

const PANE = {
  plugin: 'tokenlens',
  component: 'Pane',
  requestId: 'tokenlens',
  props: {
    title: 'TokenLens',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

/** Stubs the engine beneath the mod; `scanner` decides what each process run answers. */
function engine(on: On, scanner: (argv: readonly string[]) => { stdout: string; exitCode?: number } | 'missing') {
  const status: (string | undefined)[] = []
  const runs: string[][] = []
  on('command.register', () => ({ value: { command: 'tokens' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: SESSION }))
  on('session.info', () => ({ value: { transcriptPath: '', platform: 'macos' as const } }))
  on('env.get', () => ({ value: undefined }))
  on('ui.status', (_, e) => {
    status.push(e.text)
    return { value: undefined }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.log', () => ({ value: undefined }))
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    const answer = scanner(e.argv)
    if (answer === 'missing') return { deny: 'ENOENT' }
    return { value: { exitCode: answer.exitCode ?? 0, stdout: answer.stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  return { status, runs }
}

const tokens = (args: string) => ({
  command: 'tokens',
  args,
  origin: { kind: 'composer' as const },
  presentation: { isFullscreen: true, columns: 120 },
})

const start = ($: Engine) => $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

test('the status line shows session and all-time totals after a scan', async ($, on) => {
  const { status, runs } = engine(on, () => ({ stdout: JSON.stringify(summary()) }))
  await start($)
  await $.command.run(tokens('refresh'))
  expect(status[0]).toBe('Session … · All time …')
  expect(status[status.length - 1]).toBe('Session 1.2M · All time 84.5M')
  const argv = runs[0] ?? []
  expect(argv[0]).toBe('node')
  expect(argv[1]?.endsWith('/scanner/tokenlens-scan.mjs')).toBe(true)
  expect(argv.slice(2)).toEqual(['scan', '--session', SESSION])
})

test('/tokens refresh and rebuild answer with a text report', async ($, on) => {
  const { runs } = engine(on, () => ({ stdout: JSON.stringify(summary()) }))
  await start($)
  const refreshed = await $.command.run(tokens('refresh'))
  expect(refreshed.text).toMatch(/^Rescanned transcripts\./)
  expect(refreshed.text).toMatch(/Session\s+1\.2M .*cache read 1M/)
  expect(refreshed.text).toMatch(/All time\s+84\.5M/)
  const rebuilt = await $.command.run(tokens('rebuild'))
  expect(rebuilt.text).toMatch(/^Rebuilt the ledger/)
  expect(runs.some(r => r[2] === 'rebuild')).toBe(true)
  const bad = await $.command.run(tokens('nope'))
  expect(bad.text).toBe('Usage: /tokens [refresh | rebuild]')
})

test('the pane draws totals on every surface, SVG on desktop and text bars in the terminal', async ($, on) => {
  engine(on, () => ({ stdout: JSON.stringify(summary()) }))
  await start($)
  await $.command.run(tokens(''))
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: 'This session' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'Cache read' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^1,200,100/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /42 sessions since 2026-11-05/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /3 deleted, kept in ledger/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Subagents \(2\)/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /…\/work\/alpha/ })).toBeDefined()
    const svg = await ui.find({ type: 'Svg' })
    if (surface === 'terminal') {
      expect(svg).toBeUndefined()
      expect(await ui.find({ type: 'Text', text: /11-30 █+ 1\.2M/ })).toBeDefined()
    } else {
      expect(svg).toBeDefined()
    }
    await ui.unmount()
  }
})

test('a failing scanner shows the error state and keeps the last good numbers', async ($, on) => {
  let fail = false
  const { status } = engine(on, () => (fail ? { stdout: JSON.stringify({ ok: false, error: 'disk on fire' }), exitCode: 1 } : { stdout: JSON.stringify(summary()) }))
  await start($)
  await $.command.run(tokens('refresh'))
  fail = true
  const answer = await $.command.run(tokens('refresh'))
  expect(answer.text).toBe('TokenLens refresh failed: disk on fire')
  expect(status[status.length - 1]).toMatch(/^TokenLens: scan failed \(disk on fire\)/)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: 'Scan failed: disk on fire' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Showing the last successful scan.' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'This session' })).toBeDefined()
  await ui.unmount()
})

test('the empty state explains where numbers come from', async ($, on) => {
  const zero = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, total: 0, responses: 0 }
  const empty = summary({ session: null, allTime: { totals: zero, models: [], sessions: 0, earliest: null, transcripts: 0, missingTranscripts: 0 } })
  engine(on, () => ({ stdout: JSON.stringify(empty) }))
  await start($)
  await $.command.run(tokens('refresh'))
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: 'No token usage recorded yet.' })).toBeDefined()
    await ui.unmount()
  }
})

test('the loading state shows before the first scan answers', async ($, on) => {
  engine(on, () => ({ stdout: JSON.stringify(summary()) }))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: 'Scanning transcripts…' })).toBeDefined()
  await ui.unmount()
})

test('falls back to another Node path when `node` cannot start', async ($, on) => {
  const { runs } = engine(on, argv => (argv[0] === 'node' ? 'missing' : { stdout: JSON.stringify(summary()) }))
  await start($)
  const answer = await $.command.run(tokens('refresh'))
  expect(answer.text).toMatch(/^Rescanned/)
  expect(runs.map(r => r[0]).slice(0, 2)).toEqual(['node', '/opt/homebrew/bin/node'])
})

test('reports a missing Node.js clearly', async ($, on) => {
  engine(on, () => 'missing')
  await start($)
  const answer = await $.command.run(tokens('refresh'))
  expect(answer.text).toMatch(/Install Node\.js 18\+ or set TOKENLENS_NODE/)
})

test('the pane buttons rescan', async ($, on) => {
  const { runs } = engine(on, () => ({ stdout: JSON.stringify(summary()) }))
  await start($)
  await $.command.run(tokens('refresh'))
  const before = runs.length
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  await ui.press({ key: 'rebuild' })
  await ui.unmount()
  expect(runs.length).toBeGreaterThan(before)
  expect(runs.some(r => r[2] === 'rebuild')).toBe(true)
})
