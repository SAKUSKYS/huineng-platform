import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'vite'
const vite = await createServer({configFile:false,appType:'custom',optimizeDeps:{noDiscovery:true,include:[]},
  server:{middlewareMode:true,ws:false,watch:null}})
const {runDispatch} = await vite.ssrLoadModule('/src/microgridDispatchPlan.ts')
const {defaultPlan} = await vite.ssrLoadModule('/src/energyCalendar.ts')
await vite.close()
const base = Date.parse('2026-12-20T06:55+08:00')
const item = (min,patch={})=>({timestamp:base+min*60000,soc:50,solarKw:0,loadKw:100,batteryKw:0,gridKw:100,...patch})
const plan = {mode:'tariff',capacity:100,efficiency:95,charge:45,discharge:50,reserve:20,high:90,target:120,
  plan:defaultPlan,exportRate:.32}
const close=(n,expected)=>assert.ok(Math.abs(n-expected)<1e-8,n+' not equal to '+expected)
test('valley charging uses only demand headroom and splits irregular readings at local price boundaries',()=>{
  const r=runDispatch([item(0),item(8),item(10)],plan)
  assert.equal(r.rows.length,3)
  assert.equal(r.rows[0].projected,120)
  assert.equal(r.rows[1].battery,0)
  close(r.duration,600000)
  close(r.charge,20*5/60)
  close(r.saved,-20*5/60*defaultPlan.rates['谷'])
  close(r.endDifference,r.charge*.95)
  close(r.rows.reduce((sum,row)=>sum+row.saved,0),r.saved)
})
test('battery and demand caps apply to fractional hours and explicitly report missed demand',()=>{
  const r=runDispatch([item(190,{soc:21}),item(196)],{...plan,target:40})
  close(r.rows[0].battery,9.5)
  close(r.rows[0].finalSoc,20)
  assert.ok(r.rows[0].limited)
  close(r.after.over,.1)
  close(r.discharge,.95)
  const weak=runDispatch([item(190),item(196)],{...plan,discharge:10})
  close(weak.rows[0].battery,10)
  assert.equal(weak.after.over,0)
})
test('excess PV is exported, not counted as revenue at import price, with no overnight grid charge in local mode',()=>{
  const r=runDispatch([item(0,{soc:90,solarKw:130,gridKw:-30}),item(5),item(10)],{...plan,mode:'local'})
  close(r.rows[0].projected,-30)
  close(r.charge,0)
  close(r.after.exported,2.5)
  close(r.after.cost,50*5/60*defaultPlan.rates['平'] - .32*2.5)
})
test('archive gap and invalid endpoints break integration and force measured SOC at recovery',()=>{
  const rows=[item(0),item(2,{backfilled:true}),item(4,{gapBefore:true,soc:70}),item(5),item(8,{gridKw:null}),item(9),item(29),item(30)]
  const r=runDispatch(rows,plan)
  assert.equal(r.segments,3)
  assert.equal(r.recovered,1)
  assert.equal(r.duration,4*60000)
  assert.equal(r.rows[1].initialSoc,70)
  assert.equal(r.rows[2].initialSoc,50)
  assert.equal(runDispatch([item(0),item(0)],plan),undefined)
  assert.equal(runDispatch([item(10),item(3)],plan),undefined)
  assert.equal(runDispatch([item(0),item(40)],plan),undefined)
  assert.equal(runDispatch([item(0),item(5,{soc:101})],plan),undefined)
})
test('blank, nonfinite and invalid constraints and tariffs cannot produce a strategy',()=>{
  for (const patch of [{target:''},{reserve:90},{high:0},{charge:0},{discharge:-1},{efficiency:101},
    {capacity:Infinity},{plan:{...defaultPlan,bands:[]}},{exportRate:-.1}]) {
    assert.equal(runDispatch([item(0),item(5)],{...plan,...patch}),undefined)
  }
})
