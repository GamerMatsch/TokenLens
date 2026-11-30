// Pure formatting helpers shared by the status line, the pane and the text output.
import type { CalendarGrid, Cell, HourGrid, Summary, Totals } from '../types'

/** 1234 -> "1.2K", 1234567 -> "1.2M", 2.5e9 -> "2.5B". */
export function compact(n: number): string {
  const abs = Math.abs(n)
  const fmt = (v: number, unit: string) => {
    const s = v >= 100 ? v.toFixed(0) : v.toFixed(1)
    return `${s.replace(/\.0$/, '')}${unit}`
  }
  if (abs >= 1e12) return fmt(n / 1e12, 'T')
  if (abs >= 1e9) return fmt(n / 1e9, 'B')
  if (abs >= 1e6) return fmt(n / 1e6, 'M')
  if (abs >= 1e3) return fmt(n / 1e3, 'K')
  return String(Math.round(n))
}

/** 1234567 -> "1,234,567" (locale independent, so tests are stable). */
export function grouped(n: number): string {
  return Math.round(n)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

export function percent(part: number, whole: number): string {
  if (whole <= 0) return '0%'
  const p = (part / whole) * 100
  return p >= 10 || p === 0 ? `${Math.round(p)}%` : `${p.toFixed(1)}%`
}

export function statusLine(summary: Summary | null): string {
  if (!summary) return 'Session … · All time …'
  const session = summary.session?.totals.total ?? 0
  return `Session ${compact(session)} · All time ${compact(summary.allTime.totals.total)}`
}

/** "2026-11-05T18:52:37Z" -> "2026-11-05"; null-safe. */
export function day(ts: string | null | undefined): string {
  return ts ? ts.slice(0, 10) : '—'
}

/** Last two path segments of a project folder, for narrow panes. */
export function shortPath(p: string | null | undefined): string {
  if (!p) return 'unknown'
  const parts = p.split(/[\\/]+/).filter(Boolean)
  return parts.length <= 2 ? p : `…/${parts.slice(-2).join('/')}`
}

export const CATEGORIES: { key: keyof Totals; label: string }[] = [
  { key: 'input', label: 'Input' },
  { key: 'output', label: 'Output' },
  { key: 'cacheWrite', label: 'Cache write' },
  { key: 'cacheRead', label: 'Cache read' },
  { key: 'total', label: 'Total' },
]

// ---------------------------------------------------------------- dates
// Day keys (YYYY-MM-DD) are calendar dates: computed in UTC so no time zone or
// DST change can shift them.

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const keyParts = (key: string) => key.split('-').map(Number) as [number, number, number]

export function addDaysKey(key: string, n: number): string {
  const [y, m, d] = keyParts(key)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

/** "2026-11-30" -> "Mon 30 Nov 2026" (or without the year). */
export function dateLabel(key: string, withYear = true): string {
  const [y, m, d] = keyParts(key)
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
  return `${WEEKDAYS[wd]} ${d} ${MONTHS[m - 1]}${withYear ? ` ${y}` : ''}`
}

const hh = (h: number) => String(h).padStart(2, '0')

// ---------------------------------------------------------------- grid cells

export const LEVEL_CHARS = ['·', '░', '▒', '▓', '█'] as const
export const LEGEND_TEXT = `Less ${LEVEL_CHARS.join(' ')} More`

const levelOf = (c: Cell): number => (Array.isArray(c) ? c[2] : 0)
const totalOf = (c: Cell): number => (Array.isArray(c) ? c[0] : 0)
const readOf = (c: Cell): number => (Array.isArray(c) ? c[1] : 0)

/** Quartile levels of the non-zero values (same rule as the scanner), for merged cells. */
export function levelsFor(values: number[]): (v: number) => number {
  const nz = values.filter(v => v > 0).sort((a, b) => a - b)
  if (nz.length === 0) return () => 0
  if (nz[0] === nz[nz.length - 1]) return v => (v > 0 ? 4 : 0)
  const q = (p: number) => nz[Math.floor(p * (nz.length - 1))] as number
  const [q1, q2, q3] = [q(0.25), q(0.5), q(0.75)]
  return v => (v <= 0 ? 0 : v <= q1 ? 1 : v <= q2 ? 2 : v <= q3 ? 3 : 4)
}

// ---------------------------------------------------------------- SVG
// Strictly monochrome: five gray levels. With no color-scheme hint the fills are
// one neutral gray at rising opacity, readable on light and dark; where the
// surface reports its scheme, darker (light) or lighter (dark) grays take over.

export const SVG_LIMIT = 131_072

const STYLE =
  '<style>' +
  '.l0{fill:#888;fill-opacity:.16}.l1{fill:#888;fill-opacity:.4}.l2{fill:#888;fill-opacity:.62}.l3{fill:#888;fill-opacity:.82}.l4{fill:#888;fill-opacity:1}' +
  'text{font:9px system-ui,-apple-system,"Segoe UI",sans-serif;fill:#888}.b{font-weight:600}.f{fill:none;stroke:#888;stroke-opacity:.35}' +
  '@media (prefers-color-scheme:light){.l0{fill:#000;fill-opacity:.06}.l1{fill:#000;fill-opacity:.2}.l2{fill:#000;fill-opacity:.4}.l3{fill:#000;fill-opacity:.62}.l4{fill:#000;fill-opacity:.86}text{fill:#6b6b6b}}' +
  '@media (prefers-color-scheme:dark){.l0{fill:#fff;fill-opacity:.07}.l1{fill:#fff;fill-opacity:.24}.l2{fill:#fff;fill-opacity:.44}.l3{fill:#fff;fill-opacity:.68}.l4{fill:#fff;fill-opacity:.92}text{fill:#a0a0a0}}' +
  '</style>'

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')

function svgDoc(width: number, height: number, cell: number, body: string): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    STYLE +
    `<defs><rect id="tl-c${cell}" width="${cell}" height="${cell}" rx="2"/></defs>` +
    `<rect class="f" x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="6"/>` +
    body +
    '</svg>'
  )
}

// Cell ids carry their size: several of these SVGs inlined in one page stay apart.
function useCell(x: number, y: number, size: number, c: Cell, tip: () => string): string {
  if (c === null) return ''
  const head = `<use href="#tl-c${size}" x="${x}" y="${y}" class="l${levelOf(c)}"`
  return totalOf(c) > 0 ? `${head}><title>${esc(tip())}</title></use>` : `${head}/>`
}

function legend(x: number, y: number, cell: number): string {
  let s = `<text x="${x}" y="${y + cell - 1}" text-anchor="end">Less</text>`
  for (let l = 0; l <= 4; l++) s += `<use href="#tl-c${cell}" x="${x + 4 + l * (cell + 2)}" y="${y}" class="l${l}"/>`
  return s + `<text x="${x + 4 + 5 * (cell + 2) + 2}" y="${y + cell - 1}">More</text>`
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

/**
 * Hour grid as SVG: 24 columns of hours. Session: one block per day, six
 * 10-minute rows each; 7 Days: one row per day. Row totals on the right, so
 * the numbers are readable without hover. Drops the oldest blocks if the
 * markup would pass the size limit.
 */
export function hourSvg(grid: HourGrid, widthPx: number): { source: string; note: string | null } {
  const pad = 10
  const gutter = 66
  const right = 46
  const pitch = clamp(Math.floor((widthPx - 2 * pad - gutter - right) / 24), 7, 18)
  const cell = pitch - 2
  const width = 2 * pad + gutter + 24 * pitch + right
  const isSession = grid.slotMinutes === 10
  const build = (blocks: HourGrid['blocks']) => {
    let y = pad + 12
    let body = ''
    for (let h = 0; h < 24; h += 3) body += `<text x="${pad + gutter + h * pitch}" y="${y - 3}">${h}</text>`
    for (const b of blocks) {
      if (isSession) {
        y += 13
        body += `<text class="b" x="${pad}" y="${y - 3}">${esc(b.label)}</text><text class="b" x="${width - pad}" y="${y - 3}" text-anchor="end">${compact(b.total)}</text>`
      }
      for (const [ri, row] of b.rows.entries()) {
        if (!isSession || ri % 2 === 0) body += `<text x="${pad + (isSession ? 34 : 0)}" y="${y + cell - 1}">${esc(row.label)}</text>`
        if (!isSession) body += `<text x="${width - pad}" y="${y + cell - 1}" text-anchor="end">${compact(row.total)}</text>`
        row.cells.forEach((c, h) => {
          body += useCell(pad + gutter + h * pitch, y, cell, c, () => {
            const what = isSession ? `${b.label} ${hh(h)}:${ri}0–${ri === 5 ? hh(h + 1) + ':00' : `${hh(h)}:${ri + 1}0`}` : `${row.label} ${hh(h)}:00–${hh(h + 1)}:00`
            return `${what} · ${(isSession ? compact : grouped)(totalOf(c))} tokens · cache read ${(isSession ? compact : grouped)(readOf(c))}`
          })
        })
        y += pitch
      }
      if (isSession) y += 6
    }
    y += 8
    body += legend(width - pad - 5 * (cell + 2) - 30, y, cell)
    return svgDoc(width, y + cell + pad, cell, body)
  }
  let blocks = grid.blocks
  let source = build(blocks)
  while (source.length > SVG_LIMIT && blocks.length > 1) {
    blocks = blocks.slice(0, -1)
    source = build(blocks)
  }
  const dropped = grid.blocks.length - blocks.length
  return { source, note: dropped > 0 ? `${dropped} more day${dropped === 1 ? '' : 's'} not drawn to keep the chart small.` : null }
}

/**
 * Calendar grid as SVG: one column per week (Sunday on top), month labels,
 * Mon/Wed/Fri labels. `large` for 30 Days. When the pane is too narrow for
 * every week, only the most recent weeks are drawn, with a note.
 */
export function calendarSvg(grid: CalendarGrid, widthPx: number, large: boolean): { source: string; note: string | null } {
  const pad = 10
  const gutter = 28
  const minPitch = large ? 12 : 8
  const fit = Math.floor((widthPx - 2 * pad - gutter) / minPitch)
  const first = Math.max(0, grid.weeks.length - Math.max(1, fit))
  const weeks = grid.weeks.slice(first)
  const pitch = clamp(Math.floor((widthPx - 2 * pad - gutter) / weeks.length), minPitch, large ? 30 : 15)
  const cell = pitch - (large ? 3 : 2)
  const width = 2 * pad + gutter + weeks.length * pitch
  const top = pad + 12
  let body = ''
  for (const m of grid.months) if (m.week >= first) body += `<text x="${pad + gutter + (m.week - first) * pitch}" y="${top - 3}">${m.label}</text>`
  for (const [i, wd] of [[1, 'Mon'], [3, 'Wed'], [5, 'Fri']] as const) body += `<text x="${pad}" y="${top + i * pitch + cell - 1}">${wd}</text>`
  weeks.forEach((week, w) => {
    week.forEach((c, i) => {
      body += useCell(pad + gutter + w * pitch, top + i * pitch, cell, c, () => {
        const key = addDaysKey(grid.start, (first + w) * 7 + i)
        return `${dateLabel(key)} · ${grouped(totalOf(c))} tokens · cache read ${grouped(readOf(c))}`
      })
    })
  })
  const ly = top + 7 * pitch + 6
  const lc = Math.min(cell, 11)
  if (lc !== cell) body += `<defs><rect id="tl-c${lc}" width="${lc}" height="${lc}" rx="2"/></defs>`
  body += legend(width - pad - 5 * (lc + 2) - 30, ly, lc)
  return {
    source: svgDoc(width, ly + lc + pad, cell, body),
    note: first > 0 ? `Showing the last ${weeks.length} weeks; widen the pane for the whole range.` : null,
  }
}

// ---------------------------------------------------------------- text grids (terminal)

const charOf = (c: Cell): string => (c === null ? ' ' : (LEVEL_CHARS[levelOf(c)] ?? '·'))

/** Merges hourly cells into 2-hour cells and recomputes their levels. */
function mergeHours(rows: Cell[][]): Cell[][] {
  const merged = rows.map(cells =>
    Array.from({ length: 12 }, (_, i) => {
      const a = cells[2 * i] ?? 0
      const b = cells[2 * i + 1] ?? 0
      return [totalOf(a) + totalOf(b), readOf(a) + readOf(b)] as [number, number]
    }),
  )
  const level = levelsFor(merged.flat().map(c => c[0]))
  return merged.map(r => r.map(([t, cr]): Cell => (t > 0 ? [t, cr, level(t) as 1 | 2 | 3 | 4] : 0)))
}

export type TextGrid = { lines: { key: string; text: string; isDim?: boolean; isBold?: boolean }[]; note: string | null }

/** Hour grid in shade characters, narrowed to dense or 2-hour columns as needed. */
export function hourText(grid: HourGrid, columns: number): TextGrid {
  const label = 11
  const totalW = 7
  const mode = columns >= label + 48 + totalW ? 'spaced' : columns >= label + 24 + totalW ? 'dense' : 'two-hour'
  const step = mode === 'two-hour' ? 2 : 1
  const cw = mode === 'spaced' ? 2 : 1
  const n = 24 / step
  const header = Array.from({ length: n * cw }, () => ' ')
  for (let h = 0; h < 24; h += mode === 'two-hour' ? 6 : 3) {
    const s = String(h)
    const at = (h / step) * cw
    for (let k = 0; k < s.length && at + k < header.length; k++) header[at + k] = s[k] as string
  }
  const lines: TextGrid['lines'] = [{ key: 'hdr', text: `${''.padEnd(label)}${header.join('').trimEnd()}`, isDim: true }]
  const isSession = grid.slotMinutes === 10
  for (const b of grid.blocks) {
    const rows = b.rows.map(r => r.cells)
    const cells = mode === 'two-hour' ? mergeHours(rows) : rows
    if (isSession) lines.push({ key: `b-${b.date}`, text: `${b.label} · ${compact(b.total)}`, isBold: true })
    b.rows.forEach((r, i) => {
      const body = (cells[i] ?? []).map(c => charOf(c).padEnd(cw)).join('')
      const tail = isSession ? '' : ` ${compact(r.total)}`
      lines.push({ key: `r-${b.date ?? ''}-${r.date ?? r.label}`, text: `${r.label.padEnd(label)}${body.trimEnd()}${tail}` })
    })
  }
  return { lines, note: mode === 'two-hour' ? 'Narrow pane: one column per two hours.' : null }
}

/** Calendar grid in shade characters; only the most recent weeks if the pane is narrow. */
export function calendarText(grid: CalendarGrid, columns: number, large: boolean): TextGrid {
  const label = 4
  const cw = large ? 3 : columns >= label + 2 * grid.weeks.length ? 2 : 1
  const fit = Math.max(1, Math.floor((columns - label) / cw))
  const first = Math.max(0, grid.weeks.length - fit)
  const weeks = grid.weeks.slice(first)
  const header = Array.from({ length: weeks.length * cw + 3 }, () => ' ')
  let lastEnd = -1
  for (const m of grid.months) {
    if (m.week < first) continue
    const at = (m.week - first) * cw
    if (at <= lastEnd) continue
    for (let k = 0; k < m.label.length; k++) header[at + k] = m.label[k] as string
    lastEnd = at + m.label.length
  }
  const lines: TextGrid['lines'] = [{ key: 'hdr', text: `${''.padEnd(label)}${header.join('').trimEnd()}`, isDim: true }]
  for (let i = 0; i < 7; i++) {
    const name = i === 1 ? 'Mon' : i === 3 ? 'Wed' : i === 5 ? 'Fri' : ''
    const body = weeks.map(w => charOf(w[i] ?? null).padEnd(cw)).join('')
    lines.push({ key: `d-${i}`, text: `${name.padEnd(label)}${body.trimEnd()}` })
  }
  return { lines, note: first > 0 ? `Narrow pane: showing the last ${weeks.length} weeks.` : null }
}

/**
 * Totals as text for surfaces without hover: per week (30 Days) or per month
 * (a year), skipping empty ones.
 */
export function calendarTotals(grid: CalendarGrid, by: 'week' | 'month'): string {
  const parts: string[] = []
  if (by === 'week') {
    grid.weeks.forEach((w, i) => {
      const t = w.reduce<number>((n, c) => n + totalOf(c), 0)
      const firstDay = w.findIndex(c => c !== null)
      if (t > 0) parts.push(`${dateLabel(addDaysKey(grid.start, i * 7 + Math.max(0, firstDay)), false).slice(4)} ${compact(t)}`)
    })
    return parts.length ? `Weeks from: ${parts.join(' · ')}` : ''
  }
  const months = new Map<string, number>()
  grid.weeks.forEach((w, wi) =>
    w.forEach((c, i) => {
      if (totalOf(c) <= 0) return
      const m = MONTHS[Number(addDaysKey(grid.start, wi * 7 + i).slice(5, 7)) - 1] as string
      months.set(m, (months.get(m) ?? 0) + totalOf(c))
    }),
  )
  for (const [m, t] of months) parts.push(`${m} ${compact(t)}`)
  return parts.length ? `By month: ${parts.join(' · ')}` : ''
}

/** Plain-text report for the terminal transcript and headless runs. */
export function textReport(summary: Summary): string {
  const s = summary.session?.totals
  const a = summary.allTime.totals
  const row = (label: string, t: Totals) =>
    `${label.padEnd(9)} ${compact(t.total).padStart(7)}  (in ${compact(t.input)} · out ${compact(t.output)} · cache write ${compact(t.cacheWrite)} · cache read ${compact(t.cacheRead)})`
  const lines = [
    s ? row('Session', s) : 'Session   no usage recorded yet',
    row('All time', a),
    row('Today', summary.history.today),
    row('7 days', summary.history.last7),
    row('30 days', summary.history.last30),
    `${summary.allTime.sessions} sessions since ${day(summary.allTime.earliest)}`,
  ]
  return lines.join('\n')
}
