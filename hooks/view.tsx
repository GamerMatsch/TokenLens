// Pane drawing: range buttons, a monochrome activity grid and the totals of the
// selected range. One tree for every surface: the grid is SVG where the surface
// draws Svg (desktop, VS Code, mobile) and shade characters in the terminal.
// Everything shown below the range buttons comes from that one range.
import type { Elements, RenderChildren, RenderSurface } from 'claude-code'

import type { RangeKey, RangeView, Totals, View } from '../types'
import {
  CATEGORIES,
  LEGEND_TEXT,
  calendarSvg,
  calendarText,
  calendarTotals,
  compact,
  dateLabel,
  day,
  grouped,
  hourSvg,
  hourText,
  percent,
  shortPath,
} from './format'

type Ui = Elements[RenderSurface]

export const RANGES: { key: RangeKey; title: string; hotkey: string }[] = [
  { key: 'session', title: 'Session', hotkey: '1' },
  { key: 'days7', title: '7 Days', hotkey: '2' },
  { key: 'days30', title: '30 Days', hotkey: '3' },
  { key: 'allTime', title: 'All Time', hotkey: '4' },
]

export type PaneContext = {
  surface: RenderSurface
  columns: number
  range: RangeKey
  year: number | null
  onRefresh: () => Promise<unknown>
  onRebuild: () => Promise<unknown>
  onRange: (range: RangeKey) => Promise<unknown>
  onYear: (year: number) => Promise<unknown>
}

/** Pixel width for the SVG, from the pane's columns; the surface scales it down if needed. */
const svgWidth = (columns: number) => Math.max(280, Math.min(960, Math.round(columns * 8)))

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

  if (!summary || !summary.ranges) {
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

  const tabs = (
    <Box flexDirection="row" gap={1} marginTop={1} flexWrap="wrap">
      {RANGES.map(r => (
        <Button
          key={`range-${r.key}`}
          label={r.key === ctx.range ? `● ${r.title}` : r.title}
          hotkey={r.hotkey}
          variant={r.key === ctx.range ? 'primary' : undefined}
          onPress={() => ctx.onRange(r.key)}
        />
      ))}
    </Box>
  )

  const r: RangeView = summary.ranges[ctx.range]
  const allTime = summary.ranges.allTime
  const yearView = ctx.range === 'allTime' ? (allTime.years.find(y => y.year === ctx.year) ?? allTime.years.find(y => y.year === allTime.defaultYear) ?? allTime.years[0] ?? null) : null

  const yearTabs =
    ctx.range === 'allTime' && allTime.years.length > 0 ? (
      <Box flexDirection="row" gap={1} marginTop={1} flexWrap="wrap">
        {allTime.years.map(y => (
          <Button
            key={`year-${y.year}`}
            label={y.year === yearView?.year ? `● ${y.year}` : String(y.year)}
            variant={y.year === yearView?.year ? 'primary' : 'secondary'}
            onPress={() => ctx.onYear(y.year)}
          />
        ))}
      </Box>
    ) : null

  const headlineTotal = yearView ? yearView.total : r.totals.total
  const headlineText = yearView ? `in ${yearView.year}` : r.headline
  const headline = (
    <Box marginTop={1}>
      <Text bold>{`${grouped(headlineTotal)} tokens ${headlineText}`}</Text>
    </Box>
  )

  const isEmpty = r.totals.responses === 0
  const hasHover = ctx.surface === 'desktop'
  const canSvg = ctx.surface !== 'terminal' && 'Svg' in ui
  const notes: string[] = [...r.notes]

  // ------------------------------------------------------------ grid
  let gridBlock: RenderChildren = null
  const grid = yearView ? yearView.grid : r.grid
  if (!isEmpty && grid) {
    const large = r.key === 'days30'
    if (canSvg && 'Svg' in ui) {
      const out = grid.kind === 'hours' ? hourSvg(grid, svgWidth(ctx.columns)) : calendarSvg(grid, svgWidth(ctx.columns), large)
      if (out.note) notes.push(out.note)
      gridBlock = (
        <ui.Svg
          key="grid"
          source={out.source}
          alt={`Activity grid, ${r.title}${yearView ? ` ${yearView.year}` : ''}: ${grouped(grid.total)} tokens; darker cells mean more tokens.`}
          isInteractive={hasHover || undefined}
        />
      )
    } else {
      const out = grid.kind === 'hours' ? hourText(grid, ctx.columns) : calendarText(grid, ctx.columns, large)
      if (out.note) notes.push(out.note)
      gridBlock = (
        <Box key="grid" flexDirection="column">
          {out.lines.map(l => (
            <Text key={l.key} dimColor={l.isDim} bold={l.isBold}>
              {l.text}
            </Text>
          ))}
          <Text key="legend" dimColor>
            {LEGEND_TEXT}
          </Text>
        </Box>
      )
    }
    // Without hover, every total the grid holds is also given as text.
    if (!hasHover && grid.kind === 'calendar') {
      const text = calendarTotals(grid, yearView ? 'month' : 'week')
      if (text) notes.unshift(text)
    }
  }

  const noteBlock =
    notes.length > 0 ? (
      <Box flexDirection="column" marginTop={1}>
        {notes.map((n, i) => (
          <Text key={`note-${i}`} dimColor>
            {n}
          </Text>
        ))}
      </Box>
    ) : null

  if (isEmpty) {
    return (
      <Box flexDirection="column">
        {header}
        {error}
        {tabs}
        {yearTabs}
        {headline}
        <Text dimColor>{r.key === 'session' ? 'No token usage in this session yet.' : 'No token usage in this range.'}</Text>
      </Box>
    )
  }

  // ------------------------------------------------------------ sections
  const section = (key: string, title: string, children: RenderChildren) => (
    <Box key={key} flexDirection="column" marginTop={1}>
      <Text bold>{title}</Text>
      {children}
    </Box>
  )

  const line = (key: string, label: string, value: string, note?: string, isStrong?: boolean) => (
    <Box key={key} flexDirection="row" justifyContent="space-between" gap={1}>
      <Text bold={isStrong}>{label}</Text>
      <Text tabular bold={isStrong}>
        {value}
        {note ? <Text dimColor> {note}</Text> : null}
      </Text>
    </Box>
  )

  const categories = (t: Totals) =>
    CATEGORIES.map(c => line(`cat-${c.key}`, c.label, grouped(t[c.key]), c.key === 'total' ? undefined : percent(t[c.key], t.total), c.key === 'total'))

  const scope = r.key === 'allTime' ? ' (all time, all years)' : ''
  const st = r.stats
  const sections = [
    section('categories', `Tokens${scope}`, categories(r.totals)),
    section('stats', `Activity${scope}`, [
      line('st-active', 'Active days', String(st.activeDays)),
      line('st-busiest', 'Busiest day', st.busiestDay ? compact(st.busiestDay.total) : '—', st.busiestDay ? dateLabel(st.busiestDay.date) : undefined),
      line('st-avg', 'Average per active day', compact(st.averagePerActiveDay)),
    ]),
    section(
      'models',
      `By model${scope}`,
      r.models.slice(0, 6).map(m => line(`m-${m.model}`, m.model, compact(m.total), `${m.responses} resp.`)),
    ),
    section('agents', `Main agent vs. subagents${scope}`, [
      line('ag-main', 'Main agent', compact(r.main.total), percent(r.main.total, r.totals.total)),
      line('ag-sub', `Subagents (${r.subagentCount})`, compact(r.subagents.total), percent(r.subagents.total, r.totals.total)),
    ]),
    r.topSessions
      ? section(
          'top-sessions',
          `Top sessions${scope}`,
          r.topSessions.map((t, i) =>
            line(`ts-${i}`, `${i + 1}. ${shortPath(t.project)} · ${t.id.slice(0, 8)}${summary.session && t.id === summary.session.id ? ' (this)' : ''}`, compact(t.total), day(t.last)),
          ),
        )
      : null,
    r.topProjects ? section('top-projects', `Top projects${scope}`, r.topProjects.map((p, i) => line(`tp-${i}`, `${i + 1}. ${shortPath(p.project)}`, compact(p.total)))) : null,
    r.key === 'allTime' ? (
      <Text key="meta" dimColor>
        {`${summary.allTime.sessions} sessions since ${day(summary.allTime.earliest)} · ${summary.allTime.transcripts} transcripts`}
        {summary.allTime.missingTranscripts > 0 ? ` (${summary.allTime.missingTranscripts} deleted, kept in ledger)` : ''}
      </Text>
    ) : null,
  ]

  return (
    <Box flexDirection="column">
      {header}
      {error}
      {tabs}
      {yearTabs}
      {headline}
      <Box marginTop={1} flexDirection="column">
        {gridBlock}
      </Box>
      {noteBlock}
      {sections}
    </Box>
  )
}

