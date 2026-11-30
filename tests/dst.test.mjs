// DST change days. Run with: node --test tests/
// Its own file: node --test runs each file in its own process, so the time zone
// set here (before any date is made) applies to this file alone.
process.env.TZ = 'America/New_York'

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const { scan, summarize } = await import('../scanner/tokenlens-scan.mjs')

let counter = 0
const line = ts =>
  JSON.stringify({ type: 'assistant', sessionId: 's1', timestamp: ts, message: { id: `msg_${++counter}`, model: 'm', usage: { input_tokens: 1, output_tokens: 2, cache_creation_input_tokens: 3, cache_read_input_tokens: 4 } } })

function run(lines, now) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokenlens-dst-'))
  const root = path.join(dir, 'projects')
  fs.mkdirSync(path.join(root, '-p'), { recursive: true })
  fs.writeFileSync(path.join(root, '-p', 's1.jsonl'), lines.map(line).join('\n') + '\n')
  return summarize(scan({ root, ledgerDir: path.join(dir, 'tokenlens'), now }).ledger, { sessionId: 's1', now })
}

const cellsOf = (sum, date) => sum.ranges.days7.grid.blocks[0].rows.find(r => r.date === date).cells

test('fall back: the repeated 01:00 hour holds both responses, and nothing is lost', () => {
  // 2026-11-01: 01:30 EDT (05:30Z) and 01:30 EST (06:30Z) are both local hour 1.
  const sum = run(['2026-11-01T05:30:00Z', '2026-11-01T06:30:00Z', '2026-11-01T04:59:00Z'], Date.parse('2026-11-03T15:00:00Z'))
  const cells = cellsOf(sum, '2026-11-01')
  assert.equal(cells[1][0], 20)
  assert.equal(cells[0][0], 10) // 00:59 EDT
  const session = sum.ranges.session.grid.blocks[0]
  assert.equal(session.rows[3].cells[1][0], 20) // :30 row, hour 1
  assert.equal(sum.ranges.days7.grid.total, sum.ranges.days7.totals.total)
  assert.equal(sum.ranges.session.grid.total, sum.ranges.session.totals.total)
  assert.deepEqual(sum.ranges.days7.notes, [])
})

test('spring forward: the skipped 02:00 hour stays empty, 03:00 follows 01:00', () => {
  // 2026-03-08: 01:50 EST (06:50Z) and, ten minutes later, 03:00 EDT (07:00Z).
  const sum = run(['2026-03-08T06:50:00Z', '2026-03-08T07:00:00Z'], Date.parse('2026-03-10T15:00:00Z'))
  const cells = cellsOf(sum, '2026-03-08')
  assert.equal(cells[1][0], 10)
  assert.equal(cells[2], 0)
  assert.equal(cells[3][0], 10)
  assert.equal(sum.ranges.days7.grid.total, sum.ranges.days7.totals.total)
  // The calendar day of each response is the local one.
  assert.equal(sum.ranges.days30.grid.total, 20)
})
