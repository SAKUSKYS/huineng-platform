import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ configFile:false, appType:'custom',
  optimizeDeps:{ noDiscovery:true, include:[] }, server:{ middlewareMode:true, ws:false, watch:null } })
const { stationSeries, step, linePath } = await vite.ssrLoadModule('/src/enterpriseOperations.ts')
await vite.close()

const end = 400 * step
const sample = (i, powerKw) => ({ time:end - i * step, powerKw })
const site = { id:'storage', profile:'storage', status:'online',
  trend:[sample(100, 3), sample(99, 5), sample(97, 0), sample(96, -500),
    sample(4, -8), sample(3, 0), sample(2, null), sample(1, 10), sample(0, 500)] }

test('unfinished bucket is shown but excluded from extrema and paired comparisons', () => {
  const row = stationSeries(site, end, 6)
  assert.equal(row.data.length, 24)
  assert.equal(row.data.at(-1).powerKw, 500)
  assert.equal(row.previous.at(-1).powerKw, null)
  assert.equal(row.pairs, 3)
  assert.deepEqual(row.peak, { time:end-step, value:10 })
  assert.deepEqual(row.valley, { time:end-step*4, value:-8 })
  assert.deepEqual(row.deviation, { time:end-step*4, value:-11 })
  assert.equal(row.mean, 2/3)
  assert.equal(row.valid, 3)
  assert.equal(linePath(row.data, t=>t, n=>n).split('M').length - 1, 2)
})
test('missing values and unavailable stations never turn into zero', () => {
  for (const sample of [{ ...site, trend:[] }, { ...site, status:'protected' }, { ...site, status:'offline' }]) {
    const row = stationSeries(sample, end, 168)
    assert.equal(row.data.length, 672)
    assert.ok(row.data.every(p => p.powerKw === null))
    assert.equal(row.mean, null)
    assert.equal(row.valid, 0)
    assert.equal(row.peak, undefined)
    assert.equal(row.deviation, undefined)
  }
})
