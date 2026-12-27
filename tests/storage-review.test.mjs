import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'vite'
const vite = await createServer({configFile:false,appType:'custom',optimizeDeps:{noDiscovery:true,include:[]},
  server:{middlewareMode:true,ws:false,watch:null}})
const { batteryReview,baseRevenue,payback } = await vite.ssrLoadModule('/src/storageReview.ts')
await vite.close()
const rows = values => values.map((value,time)=>({time,value}))
const window = {start:0,end:6}
test('temperature pairs reject invalid or asynchronous samples and retain genuine zero and backfill',()=>{
  const tmin=rows([21,21,21,21,21,21]),tmax=rows([21,23,22,20,23,24])
  tmin[2].time=2.1
  tmax[5].backfilled=true
  const {spread,inverted,unmatched}=batteryReview({tmin,tmax},window,1,1)
  assert.equal(spread.first.value,0)
  assert.equal(spread.peak.value,3)
  assert.equal(spread.count,4)
  assert.equal(spread.duration,2)
  assert.equal(spread.over,3)
  assert.equal(spread.above,1)
  assert.equal(spread.replay,1)
  assert.equal(unmatched,1)
  assert.equal(inverted,1)
})
test('SOH comparisons require two valid endpoints, with no interpolation over breaks or duplicates',()=>{
  const soh = rows([99,100,20,null,101,-1,99.2])
  soh[1].breakBefore=true
  soh.push({time:2,value:10})
  const result=batteryReview({soh},window,1,'')
  assert.equal(result.state.count,3)
  assert.equal(result.state.duration,0)
  assert.ok(Math.abs(result.loss+.2)<1e-8)
  assert.equal(batteryReview({soh:rows([100])},window,1,'').loss,undefined)
  assert.equal(batteryReview({},window,1,'').spread.peak,undefined)
})
test('daily return base requires complete history',()=>{
  assert.equal(baseRevenue(70,7*86400000,168),10)
  assert.equal(baseRevenue(70,86400000-1,24),undefined)
  assert.equal(baseRevenue(0,86400000,24),0)
  assert.equal(baseRevenue(0,0,24),undefined)
})
test('year-on-year decline acts on traded energy, excluding fixed costs, with unrecovered outcomes',()=>{
  const params = {investment:1500,decline:10,years:2,annualCost:100,days:100}
  const result=payback(10,params)
  assert.equal(result.rows[1].flow,800)
  assert.equal(result.recovery,1.75)
  assert.equal(result.balance,200)
  assert.equal(payback(-5,params).recovery,undefined)
  assert.equal(payback(10,{...params,decline:100}).balance,-700)
  assert.equal(payback(undefined,params),undefined)
  for (const change of [{days:0},{days:366},{decline:''},{years:2.2},{investment:0},{annualCost:-1},{decline:NaN}]) {
    assert.equal(payback(10,{...params,...change}),undefined)
  }
})
