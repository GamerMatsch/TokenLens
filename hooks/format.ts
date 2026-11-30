// Pure formatting helpers shared by the status line, the pane and the text output.
import type { DayPoint, Summary, Totals } from '../types'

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

/** A text bar of `width` cells for value/max, using eighth blocks. */
export function textBar(value: number, max: number, width: number): string {
  if (max <= 0 || value <= 0) return ''
  const eighths = Math.max(1, Math.round((value / max) * width * 8))
  const full = Math.floor(eighths / 8)
  const rest = eighths % 8
  return '█'.repeat(full) + (rest ? ' ▏▎▍▌▋▊▉'[rest] : '')
}

/** Daily bar chart as SVG markup; bars split into cache reads (light) and the rest. */
export function historySvg(days: DayPoint[], width: number): string {
  const h = 120
  const pad = { l: 4, r: 4, t: 8, b: 18 }
  const n = Math.max(1, days.length)
  const max = Math.max(1, ...days.map(d => d.total))
  const slot = (width - pad.l - pad.r) / n
  const bw = Math.max(2, slot * 0.7)
  const plot = h - pad.t - pad.b
  let bars = ''
  days.forEach((d, i) => {
    const x = pad.l + i * slot + (slot - bw) / 2
    const totalH = (d.total / max) * plot
    const readH = (d.cacheRead / max) * plot
    const otherH = totalH - readH
    const y = pad.t + plot - totalH
    const label = `${d.date}: ${grouped(d.total)} tokens (${grouped(d.cacheRead)} cache read)`
    bars += `<g><title>${label}</title>`
    if (otherH > 0) bars += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${otherH.toFixed(1)}" fill="#D97757"/>`
    if (readH > 0) bars += `<rect x="${x.toFixed(1)}" y="${(y + otherH).toFixed(1)}" width="${bw.toFixed(1)}" height="${readH.toFixed(1)}" fill="#D97757" fill-opacity="0.35"/>`
    if (d.total === 0) bars += `<rect x="${x.toFixed(1)}" y="${(pad.t + plot - 1).toFixed(1)}" width="${bw.toFixed(1)}" height="1" fill="#888" fill-opacity="0.4"/>`
    bars += '</g>'
  })
  const first = days[0]?.date.slice(5) ?? ''
  const last = days[days.length - 1]?.date.slice(5) ?? ''
  const axis =
    `<text x="${pad.l}" y="${h - 4}" font-size="10" font-family="system-ui, sans-serif" fill="#888">${first}</text>` +
    `<text x="${width - pad.r}" y="${h - 4}" font-size="10" font-family="system-ui, sans-serif" fill="#888" text-anchor="end">${last}</text>` +
    `<text x="${width - pad.r}" y="${pad.t + 2}" font-size="10" font-family="system-ui, sans-serif" fill="#888" text-anchor="end" dominant-baseline="hanging">max ${compact(max)}</text>`
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${h}" viewBox="0 0 ${width} ${h}">${bars}${axis}</svg>`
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
