import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const loader = await createServer({ configFile:false, appType:'custom', optimizeDeps:{ noDiscovery:true, include:[] },
  server:{ middlewareMode:true, ws:false, watch:null } })
const { demandEvidence, evaluateContract, quoteContract, contractError } = await loader.ssrLoadModule('/src/contractDemand.ts')
const { demandBranchShares } = await loader.ssrLoadModule('/src/demandAnalysis.ts')
await loader.close()

const end = Date.parse('2026-12-21T10:00:00+08:00')
const terms = { current:80, price:30, allowance:5, multiplier:2, proposed:92, growth:0 }
const samples = Array.from({length:2017}, (_, i) => ({time:end - (2016-i)*300000,value:i>2012?100:68}))
test('15 minute evidence excludes unfinished slots and preserves the 95th percentile', () => {
  const seen = demandEvidence(samples, end)
  assert.equal(seen.total, 672)
  assert.equal(seen.count, 672)
  assert.equal(seen.complete, true)
  assert.equal(seen.peak.demand, 100)
  assert.equal(seen.p95, 68)
  assert.equal(seen.days.length, 8)
  const live = demandEvidence(samples, end + 60000)
  assert.equal(live.total, 671)
  assert.equal(live.start, seen.start + 900000)
  assert.equal(live.end, end)
})
test('a signaled break invalidates a complete-spaced slot and blocks the shortlist', () => {
  const broken = samples.map((s,i) => i===2015 ? {...s,breakBefore:true} : s)
  const seen = demandEvidence(broken, end)
  assert.equal(seen.complete, false)
  assert.equal(seen.count, 671)
  assert.equal(evaluateContract(terms,seen).lowest, null)
  assert.deepEqual(demandBranchShares([samples,broken], {start:end-900000,end}).demand, [null,null])
})
test('applies an explicit excess threshold, rate and growth without double charging', () => {
  assert.deepEqual(quoteContract(terms,80,100), {kw:80, ceiling:84, excess:16, base:2400, extra:960,total:3360})
  assert.equal(quoteContract(terms,80,84).extra, 0)
  const analysis = evaluateContract(terms,demandEvidence(samples,end))
  assert.equal(analysis.lowest.kw,95)
  assert.equal(analysis.lowest.total,2865)
  assert.equal(analysis.lowest.difference,-495)
  assert.equal(analysis.exceeded.length,1)
  const growth = evaluateContract({...terms,growth:10},demandEvidence(samples,end))
  assert.equal(growth.lowest.kw,105)
  assert.equal(growth.current.total,3960)
  assert.equal(growth.exceeded.length,1)
})
test('incomplete input and non-positive or missing demands never yield a quote', () => {
  for (const extra of [{current:0},{allowance:-1},{multiplier:0},{price:Infinity},{proposed:0},{growth:101}]) {
    assert.ok(contractError({...terms,...extra}))
  }
  assert.equal(evaluateContract(terms,demandEvidence([],end)),null)
  assert.equal(evaluateContract(terms,demandEvidence(samples.map(s => ({ ...s,value:-5 })),end)),null)
})
