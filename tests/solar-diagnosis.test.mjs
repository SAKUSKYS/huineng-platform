import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'vite'
const vite = await createServer({configFile:false,appType:'custom',optimizeDeps:{noDiscovery:true,include:[]},
  server:{middlewareMode:true,ws:false,watch:null}})
const {underproduction,peers,strings,planDate,cleaningReturn} = await vite.ssrLoadModule('/src/solarDiagnosis.ts')
await vite.close()
const step = 300000
const range = {start:0,end:step*2}
const series = (values,offset=0)=>values.map((value,i)=>({time:i*step+offset,value}))
test('reference honors common intervals, daylight, clipping, missing and replay flags',()=>{
  const p = series([0,0,0]),irr = series([1000,1000,1000])
  const evaluate = ()=>underproduction({p,irr},24,[range],100,60,80)
  p[1].backfilled = true
  assert.equal(evaluate().gap,10)
  assert.equal(evaluate().rows[0].recovered,true)
  irr[1].breakBefore=true
  assert.equal(evaluate().gap,5)
  irr[1].value = null
  assert.equal(evaluate().gap,null)
  assert.equal(underproduction({p,irr:series([0,0,0])},24,[range],100,60,80).gap,null)
  assert.equal(underproduction({p,irr},24,[range],undefined,60,80).evaluated,0)
})
test('peer reference uses the all-device intersection and never assumes comparable arrays',()=>{
  const devices = [1,2].map(i=>({code:'pv'+i,binding:{dcKwp:100}}))
  const history = new Map([['pv1.p',{samples:series([50,50,50])}],['pv2.p',{samples:series([30,30,30],step)}],
    ['pv1.irr',{samples:series([1000,1000,1000])}],['pv2.irr',{samples:series([1000,1000,1000])}]])
  const compare = ()=>peers(devices,history,24,range)
  assert.equal(compare().coverage,.5)
  assert.ok(Math.abs(compare().median-40)<1e-6)
  assert.ok(Math.abs(compare().rows[1].delta+10)<1e-6)
  history.delete('pv2.irr')
  assert.equal(compare().median,null)
  assert.equal(compare().coverage,.5)
  history.delete('pv2.p')
  assert.equal(compare().coverage,0)
  assert.equal(compare().rows[0].energy,null)
})
test('string dispersion honors zero readings and refuses duplicate IDs',()=>{
  assert.equal(strings('1\n3').cv,50)
  assert.equal(strings('A,0\nB,2').cv,100)
  assert.equal(strings('A,0\nB,0').cv,null)
  assert.match(strings('A,1\nA,2').error,/重复/)
  assert.match(strings('A,1\nB,-2').error,/第 2 行/)
})
test('cleaning plans follow calendar days and require positive gains for payback',()=>{
  assert.deepEqual(planDate('2024-02-28',2,'2024-03-03'),{next:'2024-03-01',remaining:-2})
  assert.equal(planDate('2024-02-30',2,'2024-03-03'),undefined)
  assert.equal(cleaningReturn(128,10,.6),22)
  assert.equal(cleaningReturn(128,0,.6),null)
})
