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

export type DayPoint = { date: string; total: number; cacheRead: number; responses: number }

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
  history: { days: DayPoint[]; today: Totals; last7: Totals; last30: Totals }
  topProjects: (Totals & { project: string })[]
  topSessions: (Totals & { id: string; project: string | null; last: string | null })[]
  stats: {
    files?: number
    scannedFiles?: number
    newResponses?: number
    malformedLines?: number
    replacedFiles?: number
    missingFiles?: number
    isBusy?: boolean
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
    tokenlens: { view: Shaped<View> }
  }
}
