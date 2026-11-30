// TokenLens type contract: the scanner's JSON summary and the mod's $.state values.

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

/** One grid cell: not drawn (outside the range), empty, or [total, cache read, level 1-4]. */
export type Cell = null | 0 | [total: number, cacheRead: number, level: 1 | 2 | 3 | 4]

/** What a headline has that its grid does not, each explained by a note. */
export type GridGap = { noHourly: number; hiddenDays: number; hiddenTotal: number; unplaced: number }

export type HourRow = { label: string; date?: string; total: number; cells: Cell[] }
export type HourBlock = { date: string | null; label: string; total: number; rows: HourRow[] }

/** 24 hourly columns. Session: one block per day with six 10-minute rows. 7 Days: one block, one row per day. */
export type HourGrid = { kind: 'hours'; slotMinutes: 10 | 60; blocks: HourBlock[]; total: number; missing?: GridGap }

/** One column per week (Sunday first), one cell per local day; `start` is the first column's Sunday. */
export type CalendarGrid = { kind: 'calendar'; start: string; weeks: Cell[][]; months: { week: number; label: string }[]; total: number }

export type Grid = HourGrid | CalendarGrid

export type RangeKey = 'session' | 'days7' | 'days30' | 'allTime'

export type TopSession = Totals & { id: string; project: string | null; last: string | null }
export type TopProject = Totals & { project: string }

export type RangeView = {
  key: RangeKey
  title: string
  /** "in this session", "in the last 7 days", ... */
  headline: string
  totals: Totals
  models: ModelTotals[]
  main: Totals
  subagents: Totals
  subagentCount: number
  stats: { activeDays: number; busiestDay: { date: string; total: number } | null; averagePerActiveDay: number }
  /** null where the range hides them (Session). */
  topSessions: TopSession[] | null
  topProjects: TopProject[] | null
  /** null for All Time, which has one grid per year. */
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

/** What the pane draws from: the last good summary plus the current phase. */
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
      /** The selected range; also kept in $.store under "range". */
      range: Shaped<RangeKey>
      /** The All Time year shown; null is the summary's default year. */
      year: Shaped<number | null>
    }
  }
}
