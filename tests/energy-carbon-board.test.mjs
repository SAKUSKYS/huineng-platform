import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null } })
const { boardData, carbonFlows, decodeBasis, intensity } = await vite.ssrLoadModule('/src/energyCarbonBoard.ts')
const { inventory } = await vite.ssrLoadModule('/src/carbonAccounting.ts')
const { emptyCarbonPlan } = await vite.ssrLoadModule('/src/carbonAnalysis.ts')
await vite.close()

function row(month, sourceId, quantity, unit, kgPerUnit, method = 'manual') {
  return { month, sourceId, quantity, sourceName: sourceId, factor: { unit, kgPerUnit },
    kind: sourceId === 'gas' ? 'fuel' : 'electricity', method }
}

function data(activities) {
  const plan = { ...emptyCarbonPlan(), activities, sources: [...new Set(activities.map(a => a.sourceId))].map(id => ({ id })) }
  return boardData(plan, inventory(plan, 2026, '2026-03'))
}

test('compares the same reported months with their original factors and keeps unlike activity units separate', () => {
  const result = data([row('2025-01', 'a', 3000, 'kWh', 1), row('2025-01', 'gas', 500, 'm³', 2),
    row('2025-02', 'gas', 100, 'm³', 2), row('2026-01', 'a', 2000, 'kWh', .5), row('2026-01', 'gas', 500, 'm³', 2)])
  assert.deepEqual(result.resources.map(r => [r.unit, r.current]), [['kWh', 2000], ['m³', 500]])
  assert.equal(result.carbon.current, 2)
  assert.equal(result.carbon.prior, 4)
  assert.equal(result.carbon.rate, -50)
  assert.equal(result.carbon.series[1].value, null)
  assert.equal(result.carbon.series[1].prior, null)
  assert.equal(result.carbon.series.length, 12)
})

test('does not promote a single day, a missing source or an open month to a complete total', () => {
  const result = data([row('2026-01', 'a', 0, 'kWh', 1), row('2026-02', 'a', 100, 'kWh', 1, 'demo-meter'),
    row('2026-02', 'gas', 50, 'm³', 2), row('2026-03', 'gas', 50, 'm³', 2), row('2026-03', 'a', 500, 'kWh', 1)])
  assert.equal(result.carbon.series[0].value, 0)
  assert.equal(result.carbon.rate, null)
  assert.equal(result.carbon.series.some(row => row.complete), false)
  assert.equal(data([]).carbon.current, null)
  assert.equal(carbonFlows([]).links.length, 0)
})

test('flow shares distinguish site and category denominators and combine each source over months', () => {
  const flows = carbonFlows([row('2026-01', 'a', 800, 'kWh', 1), row('2026-02', 'a', 200, 'kWh', 1),
    row('2026-01', 'b', 3000, 'kWh', 1), row('2026-01', 'gas', 500, 'm³', 2)])
  assert.equal(flows.total, 5)
  assert.equal(flows.links.length, 3)
  const source = flows.links.find(item => item.sourceId === 'a')
  assert.equal(source.fraction, .2)
  assert.equal(source.inCategory, .25)
  assert.equal(carbonFlows([row('2026-01', 'a', 0, 'kWh', 1)]).links[0].inCategory, null)
})

test('monthly intensity never invents a denominator or a fully metered month', () => {
  assert.equal(intensity(null, 20, true).hint, '无活动记录')
  assert.equal(intensity(1, 2, false).hint, '月度数据不完整')
  assert.equal(intensity(0, 0, true).hint, '分母为零')
  assert.equal(intensity(100, undefined, true).hint, '分母未填报')
  assert.equal(intensity(500, 4, true).value, 125)
  assert.deepEqual(decodeBasis('{"2026-10":{"people":1.5,"output":0,"added":2.3,"area":-9},"bad":{}}'),
    { '2026-10': { output: 0, added: 2.3 } })
})
