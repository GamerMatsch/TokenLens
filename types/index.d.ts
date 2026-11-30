export type Totals = {
  input: number
  output: number
  cacheWrite: number
  cacheRead: number
  total: number
  responses: number
}

export type ModelTotals = Totals & { model: string }

export type SessionSummary = {
  id: string
  project: string | null
  first: string | null
  last: string | null
  totals: Totals
  main: Totals
  subagents: Totals
  subagentCount: number
  models: ModelTotals[]
}

export type Cell = null | 0 | [total: number, cacheRead: number, level: 1 | 2 | 3 | 4]

export type GridGap = { noHourly: number; hiddenDays: number; hiddenTotal: number; unplaced: number }

export type HourRow = { label: string; date?: string; total: number; cells: Cell[] }
export type HourBlock = { date: string | null; label: string; total: number; rows: HourRow[] }

export type HourGrid = { kind: 'hours'; slotMinutes: 10 | 60; blocks: HourBlock[]; total: number; missing?: GridGap }

export type CalendarGrid = { kind: 'calendar'; start: string; weeks: Cell[][]; months: { week: number; label: string }[]; total: number }

export type Grid = HourGrid | CalendarGrid

export type RangeKey = 'session' | 'days7' | 'days30' | 'allTime'

export type TopSession = Totals & { id: string; project: string | null; last: string | null }
export type TopProject = Totals & { project: string }

export type RangeView = {
  key: RangeKey
  title: string

  headline: string
  totals: Totals
  models: ModelTotals[]
  main: Totals
  subagents: Totals
  subagentCount: number
  stats: { activeDays: number; busiestDay: { date: string; total: number } | null; averagePerActiveDay: number }

  topSessions: TopSession[] | null
  topProjects: TopProject[] | null

  grid: Grid | null
  notes: string[]
}

export type YearView = { year: number; total: number; cacheRead: number; grid: CalendarGrid }

export type AllTimeView = RangeView & { years: YearView[]; defaultYear: number }

export type Summary = {
  ok: true
  ledgerVersion: number
  updatedAt: string | null
  session: SessionSummary | null
  allTime: {
    totals: Totals
    models: ModelTotals[]
    sessions: number
    earliest: string | null
    transcripts: number
    missingTranscripts: number
  }
  history: { today: Totals; last7: Totals; last30: Totals }
  ranges: { session: RangeView; days7: RangeView; days30: RangeView; allTime: AllTimeView }
  stats: {
    files?: number
    scannedFiles?: number
    newResponses?: number
    malformedLines?: number
    replacedFiles?: number
    missingFiles?: number
    isBusy?: boolean
    migration?: { backup: string | null; files: number; reread: number; withoutDetail: number } | null
    durationMs: number
    rootExists: boolean
  }
}

export type View = {
  phase: 'idle' | 'loading' | 'error'
  summary: Summary | null
  error: string | null
  scannedAt: number | null
}

declare module 'claude-code' {
  interface PluginState {
    tokenlens: {
      view: Shaped<View>

      range: Shaped<RangeKey>

      year: Shaped<number | null>
    }
  }
}
