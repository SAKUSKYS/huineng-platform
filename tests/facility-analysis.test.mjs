import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'
const vite=await createServer({configFile:false,appType:'custom',optimizeDeps:{noDiscovery:true,include:[]},
  server:{middlewareMode:true,ws:false,watch:null}})
const {performance,facilityPeriod,initialFacility,suggested,template,parseTemplate,facilities,kinds}=await vite.ssrLoadModule('/src/facilityAnalysis.ts')
await vite.close()
const points=['p','supply','ret','flow'].map((k,i)=>({id:'out3.'+k,unit:['kW','℃','℃','m³/h'][i]}))
const step=300000, span={start:0,end:4*step}
const rows=values=>values.map((value,i)=>({time:i*step,value}))
test('templates cover all six applications and auto-select only complete equipment bindings',()=>{
  assert.equal(kinds.length,6)
  assert.equal(initialFacility('out3',points),'cooling')
  assert.equal(initialFacility('m1',[{id:'m1.torque'},{id:'m1.rpm'}]),'motor')
  assert.equal(suggested('cooling','out3',points).inlet,'out3.supply')
  assert.equal(suggested('cooling','out3',points.slice(1)).inlet,'')
  for (const kind of kinds) {
    const ids=suggested(kind,'out3',points)
    if (kind!=='cooling') assert.ok(Object.values(ids).every(v=>v===''))
    assert.deepEqual(parseTemplate(JSON.stringify(template(kind,ids)),points),{kind,ids})
  }
})
test('template validation rejects oversized, malformed and foreign point data, unexpected roles and fields',()=>{
  const raw=template('cooling',suggested('cooling','out3',points))
  const apply=obj=>parseTemplate(JSON.stringify(obj),points)
  for (const change of [{version:0},{kind:'__proto__'},{source:'ignored'},{fields:[]},{fields:[...raw.fields,raw.fields[0]]}]) {
    assert.throws(()=>apply({...raw,...change}))
  }
  for (const change of [{key:'return'},{key:'__proto__'},{pointId:'out3.flow'},{pointId:'remote.p'},{unit:'W'},{pointId:1},{name:'x'},{url:'other'}]) {
    assert.throws(()=>apply({...raw,fields:[{...raw.fields[0],...change},...raw.fields.slice(1)]}))
  }
  assert.throws(()=>apply(template('data',{input:'out3.p',output:'out3.p'})))
  assert.throws(()=>parseTemplate('无'.repeat(5500),points),/16 KB/)
  assert.throws(()=>parseTemplate('null',points))
  assert.throws(()=>parseTemplate('partial',points))
})
test('thermal, motor, charging, compressed air, water and data-center calculations enforce units and signs',()=>{
  const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-9)
  close(performance('cooling',{input:10,inlet:7,return:12,flow:10}).ratio,5.815)
  close(performance('motor',{input:10,speed:1500,torque:180/Math.PI}).ratio,90)
  close(performance('charging',{input:10,output:9}).ratio,90)
  close(performance('air',{input:60,flow:10}).ratio,.1)
  close(performance('water',{input:3,flow:30}).ratio,.1)
  close(performance('data',{input:135,output:100}).ratio,1.35)
  assert.equal(performance('data',{input:10,output:0}).ratio,null)
  for (const [kind,values] of [['cooling',{input:10,inlet:8,return:7,flow:10}],['charging',{input:10,output:11}],
    ['motor',{input:1,speed:2000,torque:300}],['air',{input:3,flow:-2}],['water',{input:3,flow:null}],['data',{input:3,output:4}]]){
    assert.equal(performance(kind,values),undefined,facilities[kind].name)
  }
})
test('ratio uses same-period integrals and counts replay, gaps and contradictory readings',()=>{
  const input=rows([6,120,8,0,0]),output=rows([3,40,10,0,0])
  input[0].backfilled=true
  const r=facilityPeriod('data',{input,output},span,step)
  assert.equal(r.coverage,.5)
  assert.equal(r.conflict,1)
  assert.equal(r.replay,1)
  assert.equal(r.ratio,2)
  const full=facilityPeriod('data',{input:rows([6,120,0]),output:rows([3,40,0])},span,step)
  assert.ok(Math.abs(full.ratio-126/43)<1e-9)
  const air=facilityPeriod('air',{input:rows([60,60]),flow:rows([2,2])},span,step)
  assert.equal(air.output,10)
  assert.equal(air.ratio,.5)
})
test('asynchronous data, duplicate timestamps and breaks never create phantom volume or energy',()=>{
  const input=rows([6,8,12,14,14]),flow=rows([8,5,0,4,4])
  flow[1].time++
  input[3].breakBefore=true
  input.push({time:step*4,value:14})
  const result=facilityPeriod('water',{input,flow},span,step)
  assert.equal(result.duration,0)
  assert.equal(result.ratio,null)
  assert.equal(result.unmatched,3)
})
