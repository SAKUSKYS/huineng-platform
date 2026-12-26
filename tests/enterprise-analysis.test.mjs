import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { snapshot } from './enterprise-analysis.mjs'
const vite = await createServer({ configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, ws: false, watch: null } })
const { analyseSites, analysisDays, examplePricing, rankRows, checkPricing } = await vite.ssrLoadModule('/src/enterpriseAnalysis.ts')
await vite.close()
const days = analysisDays(snapshot)
const selected = days.slice(-1)
const rows = analyseSites(snapshot, selected, 0, 24, examplePricing())

test('quarter means are not trapezoids, skip unfinished intervals and keep missing values distinct from zero', () => {
  assert.equal(days.length, 7)
  assert.deepEqual(rows.map(row => row.energy), [6, 3, 3, 2, null])
  assert.deepEqual(rows.map(row => row.valid), [4, 3, 4, 4, 0])
  assert.equal(rows[0].peak, 12)
  assert.equal(rows[1].mean, 4)
  assert.equal(rows[4].cost, null)
  assert.deepEqual(rankRows(rows, 'energy', true).map(item => item.rank), [1, 2, 3, null, null])
  assert.equal(analyseSites(snapshot, selected, 1, 24, examplePricing())[0].energy, null)
})
test('tariff edits are direction-specific and invalid inputs disable analysis', () => {
  const pricing = examplePricing()
  pricing.rates.charge.谷 = 2
  pricing.rates.discharge.谷 = 3
  const result = analyseSites(snapshot, selected, 0, 1, pricing)
  assert.equal(result[2].cost, 6)
  assert.equal(result[3].cost, 6)
  pricing.rates.charge.谷 = -1
  assert.ok(checkPricing(pricing))
  assert.equal(analyseSites(snapshot, selected, 0, 1, pricing).length, 0)
})
