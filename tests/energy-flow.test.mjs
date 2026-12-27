import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const server = await createServer({ configFile:false, appType:'custom', optimizeDeps:{noDiscovery:true,include:[]},
  server:{ middlewareMode:true,ws:false,watch:null } })
const { balance, prepareCircuits, defaultNight, nightDates, nightReview } = await server.ssrLoadModule('/src/energyFlow.ts')
await server.close()

const origin = Date.parse('2026-12-20T22:00:00+08:00')
const step = 300_000, day = 86_400_000
const span = {start:origin,end:origin+step*2}
const ids = ['in1.p','out1.p','out2.p']
function traces(...rows) {
  return prepareCircuits(ids.map(id => ({id,name:id})),new Map(rows.map((samples,i) =>
    [ids[i],{samples:samples.map((v,j) => v && typeof v==='object' ? v : {time:origin+j*step,value:v})}])))
}
const near = (a,b) => assert.ok(Math.abs(a-b)<1e-9,a+' vs '+b)
test('directional integration splits the zero crossing and balances incoming and outgoing energy', () => {
  const flow = balance(traces([12,12,12],[12,-12,12],[6,6,6]),span)
  near(flow.coverage,1)
  near(flow.lines[1].forward,.5)
  near(flow.lines[1].reverse,.5)
  near(flow.lines[1].energy,0)
  near(flow.supply,2.5)
  near(flow.demand,1.5)
  near(flow.delta,1)
  assert.equal(flow.outgoing.at(-1).id,'difference')
  const deficit = balance(traces([6,6,6],[6,6,6],[6,6,6]),span)
  near(deficit.delta,-1)
  assert.equal(deficit.incoming.at(-1).id,'difference')
  assert.equal(balance(traces([0,0,0],[0,0,0],[0,0,0]),span).incoming.length,0)
})
test('a missing branch or broken sample blocks comparison even with valid independent readings', () => {
  const missing = balance(traces([1,1,1],[2,2,2]),span)
  assert.equal(missing.delta,null)
  near(missing.lines[0].energy,1/6)
  const blocked = balance(traces([1,{time:origin+step,value:1,breakBefore:true},1],[1,1,null],[1,1,1]),span)
  assert.equal(blocked.coverage,0)
  const overlap = balance(traces([1,1,1],[1,1,null],[1,{time:origin+step,value:1,backfilled:true},1]),span)
  near(overlap.coverage,.5)
  near(overlap.lines[2].forward,1/12)
  assert.equal(overlap.lines[2].replay,true)
})
test('Beijing overnight period, robust baseline, sustained events, no extrapolation across gaps or an unfinished slot', () => {
  const end = origin + day/3
  const rows = Array.from({length:6*288+97},(_,i) => ({time:origin-6*day+i*step,value: i>=6*288? 30 : i<288? 300:10}))
  const [night] = nightDates(end,defaultNight)
  assert.equal(night.day,'2026-12-20')
  assert.equal(night.start,origin)
  const review = (settings=defaultNight,asOf=end) => nightReview(traces(rows)[0],night,settings,asOf)
  const all = review()
  assert.equal(all.events.length,1)
  near(all.excess,144)
  assert.equal(all.cells[0].count,6)
  near(all.cells[1].baseline,10)
  rows[6*288+8].value=null
  const broken = review()
  assert.equal(broken.cells[0].state,'短时偏高')
  assert.equal(broken.cells[0].abnormal,false)
  assert.equal(broken.cells[1].state,'缺测')
  assert.equal(broken.minutes,420)
  const running = review({...defaultNight,fixed:25,minutes:30},origin+7*step)
  assert.equal(running.finished,1)
  assert.equal(running.minutes,30)
  near(running.excess,2.5)
})
test('insufficient reference nights and reverse flow cannot be treated as normal operation', () => {
  const end = origin+day/3
  const [night] = nightDates(end,defaultNight)
  const trace = traces([1,1,1,1,1,1,1,-5,-5,-5,-5,-5,-5])[0]
  const review = nightReview(trace,night,defaultNight,end)
  assert.equal(review.assessed,0)
  assert.equal(review.cells[0].state,'缺基线')
  assert.equal(review.cells[1].state,'反送')
})
