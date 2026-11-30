// Mod tests: run with `claude plugin test .`
// The scanner process is stubbed: these tests cover the hooks, the status line,
// the range buttons and the pane on every surface. tests/*.test.mjs cover the scanner.
import { expect, test } from 'claude-code/testing'
import type { Engine, TestBody } from 'claude-code/testing'

type On = Parameters<TestBody>[1]

import type { AllTimeView, CalendarGrid, Cell, HourGrid, RangeKey, RangeView, Summary, Totals } from '../types'
import { SVG_LIMIT, calendarSvg, hourSvg } from './format'

const SESSION = 'sess-0001'

const totals = (input: number, output: number, cacheWrite: number, cacheRead: number, responses: number): Totals => ({
  input,
  output,
  cacheWrite,
  cacheRead,
  total: input + output + cacheWrite + cacheRead,
  responses,
})
const ZERO = totals(0, 0, 0, 0, 0)

const cell = (v: number, level: 1 | 2 | 3 | 4 = 4): Cell => (v > 0 ? [v, Math.round(v * 0.8), level] : 0)
const hours = (hot: Record<number, number>): Cell[] => Array.from({ length: 24 }, (_, h) => cell(hot[h] ?? 0))

/** Session grid: one day, activity at 09:00-09:20. */
function sessionGrid(): HourGrid {
  const rows = [':00', ':10', ':20', ':30', ':40', ':50'].map((label, i) => {
    const cells = hours(i < 2 ? { 9: 600_050 } : {})
    return { label, total: i < 2 ? 600_050 : 0, cells }
  })
  return { kind: 'hours', slotMinutes: 10, blocks: [{ date: '2026-11-30', label: 'Mon 30 Nov', total: 1_200_100, rows }], total: 1_200_100, missing: { noHourly: 0, hiddenDays: 0, hiddenTotal: 0, unplaced: 0 } }
}

function weekGrid(): HourGrid {
  const days = ['Tue 24 Nov', 'Wed 25 Nov', 'Thu 26 Nov', 'Fri 27 Nov', 'Sat 28 Nov', 'Sun 29 Nov', 'Mon 30 Nov']
  const rows = days.map((label, i) => ({ label, date: `2026-11-${24 + i}`, total: i === 6 ? 2_000_000 : 0, cells: hours(i === 6 ? { 9: 2_000_000 } : {}) }))
  return { kind: 'hours', slotMinutes: 60, blocks: [{ date: null, label: '', total: 2_000_000, rows }], total: 2_000_000 }
}

/** Calendar cells for from..to (Sunday-first weeks), `value` on every in-range day. */
function calendar(from: string, to: string, value: (key: string) => number): CalendarGrid {
  const utc = (k: string) => Date.UTC(Number(k.slice(0, 4)), Number(k.slice(5, 7)) - 1, Number(k.slice(8, 10)))
  const key = (t: number) => new Date(t).toISOString().slice(0, 10)
  const startT = utc(from) - new Date(utc(from)).getUTCDay() * 86_400_000
  const weeks: Cell[][] = []
  let total = 0
  for (let t = startT; t <= utc(to); ) {
    const week: Cell[] = []
    for (let i = 0; i < 7; i++, t += 86_400_000) {
      const k = key(t)
      if (k < from || k > to) week.push(null)
      else {
        const v = value(k)
        total += v
        week.push(cell(v, 2))
      }
    }
    weeks.push(week)
  }
  return { kind: 'calendar', start: key(startT), weeks, months: [{ week: 0, label: 'Nov' }], total }
}

function range(key: RangeKey, title: string, headline: string, t: Totals, extra: Partial<RangeView> = {}): RangeView {
  return {
    key,
    title,
    headline,
    totals: t,
    models: [{ model: 'claude-test-1', ...t }],
    main: totals(0, 0, 0, Math.round(t.total * 0.75), Math.round(t.responses * 0.75)),
    subagents: totals(0, 0, 0, t.total - Math.round(t.total * 0.75), t.responses - Math.round(t.responses * 0.75)),
    subagentCount: 2,
    stats: { activeDays: 3, busiestDay: { date: '2026-11-30', total: t.total }, averagePerActiveDay: Math.round(t.total / 3) },
    topSessions: [{ id: SESSION, project: '/work/alpha', last: '2026-11-30T08:00:00.000Z', ...t }],
    topProjects: [{ project: '/Users/someone/work/alpha', ...t }],
    grid: null,
    notes: [],
    ...extra,
  }
}

function summary(overrides: Partial<Summary> = {}, rangeOverrides: Partial<Summary['ranges']> = {}): Summary {
  const sessionT = totals(100, 50_000, 150_000, 1_000_000, 20)
  const allT = totals(5_000, 3_000_000, 6_500_000, 75_000_000, 900)
  const y2026 = calendar('2026-01-01', '2026-12-31', k => (k <= '2026-11-30' && k >= '2026-11-01' ? 1_000_000 : 0))
  const y2025 = calendar('2025-01-01', '2025-12-31', k => (k === '2025-12-24' ? 54_500_000 : 0))
  const allTime: AllTimeView = {
    ...range('allTime', 'All Time', 'all time', allT),
    years: [
      { year: 2026, total: y2026.total, cacheRead: 0, grid: y2026 },
      { year: 2025, total: y2025.total, cacheRead: 0, grid: y2025 },
    ],
    defaultYear: 2026,
  }
  return {
    ok: true,
    ledgerVersion: 2,
    updatedAt: '2026-11-30T08:00:00.000Z',
    session: {
      id: SESSION,
      project: '/work/alpha',
      first: '2026-11-30T07:00:00.000Z',
      last: '2026-11-30T08:00:00.000Z',
      totals: sessionT,
      main: totals(90, 40_000, 100_000, 900_000, 15),
      subagents: totals(10, 10_000, 50_000, 100_000, 5),
      subagentCount: 2,
      models: [{ model: 'claude-test-1', ...sessionT }],
    },
    allTime: { totals: allT, models: [{ model: 'claude-test-1', ...allT }], sessions: 42, earliest: '2025-11-05T18:52:37.138Z', transcripts: 50, missingTranscripts: 3 },
    history: { today: totals(0, 0, 200_000, 1_000_000, 20), last7: totals(0, 0, 0, 2_000_000, 40), last30: totals(0, 0, 0, 30_000_000, 90) },
    ranges: {
      session: range('session', 'Session', 'in this session', sessionT, { grid: sessionGrid(), topSessions: null, topProjects: null }),
      days7: range('days7', '7 Days', 'in the last 7 days', totals(0, 0, 0, 2_001_060, 41), {
        grid: weekGrid(),
        notes: ['1.1K tokens in this range have no hourly detail (older records of deleted transcripts), so the grid shows less than the total.'],
      }),
      days30: range('days30', '30 Days', 'in the last 30 days', totals(0, 0, 0, 30_000_000, 90), { grid: calendar('2026-10-31', '2026-11-30', k => (k >= '2026-11-01' ? 1_000_000 : 0)) }),
      allTime,
      ...rangeOverrides,
    },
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
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

/** Stubs the engine beneath the mod; `scanner` decides what each process run answers. */
function engine(on: On, scanner: (argv: readonly string[]) => { stdout: string; exitCode?: number } | 'missing', stored: Record<string, unknown> = {}) {
  const status: (string | undefined)[] = []
  const runs: string[][] = []
  on('command.register', () => ({ value: { command: 'tokens' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: SESSION }))
  on('session.info', () => ({ value: { transcriptPath: '', platform: 'macos' as const } }))
  on('env.get', () => ({ value: undefined }))
  on('store.get', (_, e) => ({ value: stored[e.key] }))
  on('store.set', (_, e) => {
    stored[e.key] = e.value
    return { value: undefined }
  })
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
  return { status, runs, stored }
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

test('the pane opens on Session: SVG grid on desktop, VS Code and mobile, shade characters in the terminal', async ($, on) => {
  engine(on, () => ({ stdout: JSON.stringify(summary()) }))
  await start($)
  await $.command.run(tokens(''))
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: '1,200,100 tokens in this session' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'Cache read' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Subagents \(2\)/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'Busiest day' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'Top sessions' })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: 'Top projects' })).toBeUndefined()
    const active = await ui.find({ type: 'Button', key: 'range-session' })
    expect(active?.props.label).toBe('● Session')
    expect(active?.props.variant).toBe('primary')
    expect(active?.props.hotkey).toBe('1')
    expect((await ui.find({ type: 'Button', key: 'range-allTime' }))?.props.hotkey).toBe('4')
    const svg = await ui.find({ type: 'Svg' })
    if (surface === 'terminal') {
      expect(svg).toBeUndefined()
      expect(await ui.find({ type: 'Text', text: /^Mon 30 Nov · 1\.2M$/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /^:00 {8}(· ){9}█/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: 'Less · ░ ▒ ▓ █ More' })).toBeDefined()
    } else {
      expect(svg).toBeDefined()
      expect(svg?.props.isInteractive).toBe(surface === 'desktop' ? true : undefined)
      const source = String(svg?.props.source)
      expect(source).toContain('<title>Mon 30 Nov 09:00–09:10 · 600K tokens · cache read 480K</title>')
      expect(source.length).toBeLessThan(SVG_LIMIT)
    }
    await ui.unmount()
  }
})

test('each range button switches everything below it, without scanning', async ($, on) => {
  const { runs, stored } = engine(on, () => ({ stdout: JSON.stringify(summary()) }))
  await start($)
  await $.command.run(tokens('refresh'))
  const before = runs.length
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  await ui.press({ key: 'range-days7' })
  expect(await ui.find({ type: 'Text', text: '2,001,060 tokens in the last 7 days' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^1\.1K tokens in this range have no hourly detail/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Top sessions' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '2,001,060' })).toBeDefined() // the category total follows
  expect((await ui.find({ type: 'Button', key: 'range-days7' }))?.props.label).toBe('● 7 Days')
  expect((await ui.find({ type: 'Button', key: 'range-session' }))?.props.label).toBe('Session')
  expect(String((await ui.find({ type: 'Svg' }))?.props.source)).toContain('Mon 30 Nov 09:00–10:00 · 2,000,000 tokens')
  expect(stored.range).toBe('days7')

  await ui.press({ key: 'range-days30' })
  expect(await ui.find({ type: 'Text', text: '30,000,000 tokens in the last 30 days' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Top projects' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /no hourly detail/ })).toBeUndefined()

  await ui.press({ key: 'range-allTime' })
  expect(await ui.find({ type: 'Text', text: '30,000,000 tokens in 2026' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Tokens (all time, all years)' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '84,505,000' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /42 sessions since 2025-11-05 · 50 transcripts \(3 deleted, kept in ledger\)/ })).toBeDefined()
  expect((await ui.find({ type: 'Button', key: 'year-2026' }))?.props.label).toBe('● 2026')
  await ui.press({ key: 'year-2025' })
  expect(await ui.find({ type: 'Text', text: '54,500,000 tokens in 2025' })).toBeDefined()
  expect(String((await ui.find({ type: 'Svg' }))?.props.source)).toContain('Wed 24 Dec 2025 · 54,500,000 tokens')

  await ui.press({ key: 'range-session' })
  expect(await ui.find({ type: 'Text', text: '1,200,100 tokens in this session' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'year-2026' })).toBeUndefined()
  await ui.unmount()
  expect(runs.length).toBe(before)
  expect(stored.range).toBe('session')
})

test('the remembered range is restored in a new session', async ($, on) => {
  engine(on, () => ({ stdout: JSON.stringify(summary()) }), { range: 'days30' })
  await start($)
  await $.command.run(tokens('refresh'))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: '30,000,000 tokens in the last 30 days' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Mon/ })).toBeDefined() // weekday labels of the calendar
  expect(await ui.find({ type: 'Text', text: /^Weeks from: 1 Nov 7M/ })).toBeDefined() // totals as text without hover
  await ui.unmount()
})

test('a range with no usage says so', async ($, on) => {
  const empty = range('days7', '7 Days', 'in the last 7 days', ZERO, { grid: { kind: 'hours', slotMinutes: 60, blocks: [], total: 0 }, topSessions: [], topProjects: [], stats: { activeDays: 0, busiestDay: null, averagePerActiveDay: 0 } })
  engine(on, () => ({ stdout: JSON.stringify(summary({}, { days7: empty })) }), { range: 'days7' })
  await start($)
  await $.command.run(tokens('refresh'))
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: '0 tokens in the last 7 days' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'No token usage in this range.' })).toBeDefined()
    expect(await ui.find({ type: 'Svg' })).toBeUndefined()
    await ui.unmount()
  }
})

test('a narrow terminal pane gets 2-hour columns and the most recent weeks', async ($, on) => {
  const { stored } = engine(on, () => ({ stdout: JSON.stringify(summary()) }), { range: 'days7' })
  await start($)
  await $.command.run(tokens('refresh'))
  const narrow = { ...PANE, props: { ...PANE.props, bodyColumns: 36 }, surface: 'terminal' as const }
  let ui = await $.ui.mount(narrow)
  expect(await ui.find({ type: 'Text', text: 'Narrow pane: one column per two hours.' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Mon 30 Nov · · · · █/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^Mon 30 Nov ····█······· 2M$/ })).toBeDefined()
  await ui.unmount()
  stored.range = 'allTime'
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  ui = await $.ui.mount(narrow)
  expect(await ui.find({ type: 'Text', text: /^Narrow pane: showing the last \d+ weeks\.$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^By month: Nov 30M$/ })).toBeDefined()
  await ui.unmount()
})

test('worst-case SVGs stay under the size limit and use only grays', () => {
  const big = 987_654_321_012
  const full = (): Cell[] => Array.from({ length: 24 }, () => [big, big, 4] as Cell)
  const blocks = Array.from({ length: 7 }, (_, d) => ({
    date: `2026-11-${String(24 + d).padStart(2, '0')}`,
    label: `Wed ${24 + d} Nov`,
    total: big * 144,
    rows: [':00', ':10', ':20', ':30', ':40', ':50'].map(label => ({ label, total: big * 24, cells: full() })),
  }))
  const session = hourSvg({ kind: 'hours', slotMinutes: 10, blocks, total: 0 }, 960)
  expect(session.source.length).toBeLessThan(SVG_LIMIT)
  expect(session.note).toBe(null) // all seven days fit
  const year = calendarSvg(calendar('2024-01-01', '2024-12-31', () => big), 960, false)
  expect(year.source.length).toBeLessThan(SVG_LIMIT)
  expect(year.source.match(/<title>/g)?.length).toBe(366)
  for (const source of [session.source, year.source]) {
    const colors = new Set(source.match(/#[0-9a-fA-F]{3,6}\b/g) ?? [])
    for (const c of colors) expect(['#888', '#000', '#fff', '#6b6b6b', '#a0a0a0']).toContain(c)
    expect(source).not.toMatch(/<script|on[a-z]+=/i)
  }
  // A narrow pane draws the most recent weeks of a year rather than clipping.
  const narrow = calendarSvg(calendar('2024-01-01', '2024-12-31', () => big), 280, false)
  expect(narrow.note).toMatch(/^Showing the last \d+ weeks/)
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
  expect(await ui.find({ type: 'Text', text: '1,200,100 tokens in this session' })).toBeDefined()
  await ui.unmount()
})

test('the empty state explains where numbers come from', async ($, on) => {
  const empty = summary({ session: null, allTime: { totals: ZERO, models: [], sessions: 0, earliest: null, transcripts: 0, missingTranscripts: 0 } })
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
