// Pane drawing: one tree for every surface; the history chart is SVG where the
// surface draws Svg (desktop, VS Code, mobile) and text bars in the terminal.
import type { Elements, RenderChildren, RenderSurface } from "claude-code"

import type { Summary, Totals, View } from '../types'
import { CATEGORIES, compact, day, grouped, historySvg, percent, shortPath, textBar } from './format'

type Ui = Elements[RenderSurface]

export type PaneContext = {
  surface: RenderSurface
  columns: number
  onRefresh: () => Promise<unknown>
  onRebuild: () => Promise<unknown>
}

export function paneTree(ui: Ui, view: View | undefined, ctx: PaneContext) {
  const { Box, Text, Button } = ui
  const summary = view?.summary ?? null
  const phase = view?.phase ?? 'loading'

  const header = (
    <Box flexDirection="row" justifyContent="space-between" gap={1}>
      <Text dimColor>
        {phase === 'loading'
          ? 'Scanning transcripts…'
          : view?.scannedAt
            ? `Updated ${new Date(view.scannedAt).toLocaleTimeString()}`
            : ' '}
      </Text>
      <Box flexDirection="row" gap={1}>
        <Button key="refresh" label="Refresh" onPress={ctx.onRefresh} />
        <Button key="rebuild" label="Rebuild" variant="secondary" onPress={ctx.onRebuild} />
      </Box>
    </Box>
  )

  const error =
    phase === 'error' ? (
      <Box flexDirection="column" marginTop={1}>
        <Text color="error">Scan failed: {view?.error ?? 'unknown error'}</Text>
        <Text dimColor>{summary ? 'Showing the last successful scan.' : 'Try /tokens refresh, or see the README’s troubleshooting section.'}</Text>
      </Box>
    ) : null

  if (!summary) {
    return (
      <Box flexDirection="column">
        {header}
        {error ?? <Text dimColor>Reading your transcripts for the first time…</Text>}
      </Box>
    )
  }

  if (summary.allTime.totals.responses === 0) {
    return (
      <Box flexDirection="column">
        {header}
        {error}
        <Box flexDirection="column" marginTop={1}>
          <Text bold>No token usage recorded yet.</Text>
          <Text dimColor>
            {summary.stats.rootExists
              ? 'TokenLens counts the transcripts Claude Code keeps on this machine. Numbers appear after the first answer.'
              : 'No transcript folder found on this machine yet (~/.claude/projects).'}
          </Text>
        </Box>
      </Box>
    )
  }

  const section = (title: string, children: RenderChildren) => (
    <Box flexDirection="column" marginTop={1}>
      <Text bold>{title}</Text>
      {children}
    </Box>
  )

  const line = (key: string, label: string, value: string, note?: string, isStrong?: boolean) => (
    <Box key={key} flexDirection="row" justifyContent="space-between" gap={1}>
      <Text bold={isStrong} dimColor={!isStrong && label.startsWith('  ')}>
        {label}
      </Text>
      <Text tabular bold={isStrong}>
        {value}
        {note ? <Text dimColor> {note}</Text> : null}
      </Text>
    </Box>
  )

  const categories = (prefix: string, t: Totals) =>
    CATEGORIES.map(c =>
      line(
        `${prefix}-${c.key}`,
        c.label,
        grouped(t[c.key]),
        c.key === 'total' ? undefined : percent(t[c.key], t.total),
        c.key === 'total',
      ),
    )

  const s = summary.session
  const sessionBlock = s
    ? section('This session', [
        ...categories('s', s.totals),
        line('s-main', 'Main agent', compact(s.main.total)),
        line('s-sub', `Subagents (${s.subagentCount})`, compact(s.subagents.total)),
        ...s.models.map(m => line(`s-m-${m.model}`, `  ${m.model}`, compact(m.total), `${m.responses} resp.`)),
      ])
    : null

  const a = summary.allTime
  const allBlock = section('All time', [
    ...categories('a', a.totals),
    ...a.models.slice(0, 6).map(m => line(`a-m-${m.model}`, `  ${m.model}`, compact(m.total))),
    <Text key="a-meta" dimColor>
      {`${a.sessions} sessions since ${day(a.earliest)} · ${a.transcripts} transcripts`}
      {a.missingTranscripts > 0 ? ` (${a.missingTranscripts} deleted, kept in ledger)` : ''}
    </Text>,
  ])

  const hist = summary.history
  const chart =
    ctx.surface === 'terminal' ? (
      textHistory(ui, hist.days.slice(-14), ctx.columns)
    ) : 'Svg' in ui ? (
      <ui.Svg
        source={historySvg(hist.days, 600)}
        alt={`Daily tokens for the last ${hist.days.length} days; highest ${compact(Math.max(...hist.days.map(d => d.total)))}`}
        isInteractive
      />
    ) : (
      textHistory(ui, hist.days.slice(-14), ctx.columns)
    )
  const historyBlock = section('History', [
    line('h-today', 'Today', compact(hist.today.total), `cache read ${compact(hist.today.cacheRead)}`),
    line('h-7', 'Last 7 days', compact(hist.last7.total), `cache read ${compact(hist.last7.cacheRead)}`),
    line('h-30', 'Last 30 days', compact(hist.last30.total), `cache read ${compact(hist.last30.cacheRead)}`),
    <Box key="h-chart" marginTop={1} flexDirection="column">
      {chart}
    </Box>,
    ctx.surface === 'terminal' ? null : (
      <Text key="h-legend" dimColor>
        Solid: input, output, cache write · Light: cache read
      </Text>
    ),
  ])

  const projectsBlock = section(
    'Top projects',
    summary.topProjects.map((p, i) => line(`p-${i}`, `${i + 1}. ${shortPath(p.project)}`, compact(p.total))),
  )
  const sessionsBlock = section(
    'Top sessions',
    summary.topSessions.map((t, i) =>
      line(
        `t-${i}`,
        `${i + 1}. ${shortPath(t.project)} · ${t.id.slice(0, 8)}${s && t.id === s.id ? ' (this)' : ''}`,
        compact(t.total),
        day(t.last),
      ),
    ),
  )

  return (
    <Box flexDirection="column">
      {header}
      {error}
      {sessionBlock}
      {allBlock}
      {historyBlock}
      {projectsBlock}
      {sessionsBlock}
    </Box>
  )
}

function textHistory(ui: Ui, days: Summary['history']['days'], columns: number) {
  const { Box, Text } = ui
  const max = Math.max(1, ...days.map(d => d.total))
  const width = Math.max(4, Math.min(40, columns - 16))
  return (
    <Box flexDirection="column">
      {days.map(d => (
        <Text key={d.date}>
          <Text dimColor>{d.date.slice(5)} </Text>
          {textBar(d.total, max, width) || '·'}
          <Text dimColor> {compact(d.total)}</Text>
        </Text>
      ))}
    </Box>
  )
}
