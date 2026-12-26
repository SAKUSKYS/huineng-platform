import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null } })
const { backfillBands } = await vite.ssrLoadModule('/src/backfillBands.ts')
const { normalizeQuerySamples } = await vite.ssrLoadModule('/src/dataQuery.ts')
await vite.close()

test('normalize readings without losing recovered zeroes or inferring a delivery from timestamps', () => {
  const recovered = { time: 10, value: 0, receivedAt: 80, backfilled: true }
  assert.deepEqual(normalizeQuerySamples([recovered, { time: 20, value: null, receivedAt: 80 },
    { time: 30, value: 5, backfilled: true, receivedAt: 'unknown' }]), [recovered,
    { time: 20, value: null }, { time: 30, value: 5, backfilled: true }])
})

test('render narrow, clipped and overlapping original ranges independently of downsampling', () => {
  const view = { start: 10, end: 110 }
  const line = { samples: [], backfillRanges: [
    { start: 0, end: 10 }, { start: 32, end: 48 }, { start: 30, end: 38 },
    { start: 110, end: 110 }, { start: 111, end: 120 }] }
  assert.deepEqual(backfillBands([line, line], view, 10, 110),
    [{ x: 10, width: 5 }, { x: 30, width: 18 }, { x: 105, width: 5 }])
  assert.deepEqual(backfillBands([{ samples: [{ time: 50, value: 0, backfilled: true }] }], view, 10, 110), [{ x: 47.5, width: 5 }])
  assert.deepEqual(backfillBands([{ samples: [{ time: 50, value: 0 }] }], view, 10, 110), [])
})
