import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {createServer} from 'vite'
const vite=await createServer({configFile:false,appType:'custom',optimizeDeps:{noDiscovery:true,include:[]},
  server:{middlewareMode:true,ws:false,watch:null}})
const {serializeThing,parseThing,newParameter,newService,thingModel,maxParameters,maxServices} = await vite.ssrLoadModule('/src/thingModel.ts')
await vite.close()
const {models,version}=JSON.parse(await readFile('provider/site/yq-catalog.json','utf8'))
const model=models[0]
const param=()=>({...newParameter(),identifier:'seconds',name:'间隔',type:'integer',min:1,max:120,unit:'s'})
const make=()=>thingModel(model,version,[{...newService(),identifier:'readWindow',name:'查询区间',inputs:[param()],
  outputs:[{...newParameter(),identifier:'status',name:'状态',type:'enum',values:['available','missing']}]}])
const parse=raw=>parseThing(JSON.stringify(raw),model,version)
test('all product models produce round-trip read-only properties and local event identifiers',()=>{
  for(const product of models){
    const doc=thingModel(product,version,[])
    assert.deepEqual(parseThing(serializeThing(doc),product,version),doc)
    assert.ok(doc.properties.every(p=>p.access==='read'))
    assert.deepEqual(doc.properties.map(p=>p.identifier),product.points.map(p=>p.key))
    assert.deepEqual(doc.events.map(e=>e.name),product.events)
    assert.equal(new Set(doc.events.map(e=>e.identifier)).size,doc.events.length)
    assert.deepEqual(doc.services,[])
  }
  assert.deepEqual(parse(make()),make())
})
test('schema, model ID, version, immutable event/property details and extra fields are enforced',()=>{
  for(const patch of [{modelId:models[1].id},{schema:'x'},{api:'url'},{catalogVersion:version+1},{events:[]},{services:null}]){
    assert.throws(()=>parse({...make(),...patch}))
  }
  const doc=make()
  doc.properties[0].access='write'
  assert.throws(()=>parse(doc))
  assert.throws(()=>parseThing('【'.repeat(48000),model,version),/128 KB/)
  assert.throws(()=>parseThing('{',model,version),/JSON/)
})
test('duplicate service, property and event names, invalid IDs and malformed parameters are rejected',()=>{
  for(const id of ['1bad','constructor','__proto__','a b','EVENT_001',model.points[0].key.toUpperCase(),'x'.repeat(49)]) {
    const doc=make()
    doc.services[0].identifier=id
    assert.throws(()=>parse(doc))
  }
  const duplicate=make()
  duplicate.services.push({...duplicate.services[0],identifier:'READWINDOW'})
  assert.throws(()=>parse(duplicate))
  for(const patch of [{type:'toString'},{max:0},{min:1.1},{type:'boolean'},{name:' '},{extra:true},{required:1},{values:['a']},{unit:'\n'}]){
    const doc=make()
    Object.assign(doc.services[0].inputs[0],patch)
    assert.throws(()=>parse(doc))
  }
  const doc=make()
  doc.services[0].inputs.push(param())
  assert.throws(()=>parse(doc))
})
test('enum validity and resource limits apply on import and export',()=>{
  for(const values of [['only'],['a','a'],['','x'],['a',' b'],['a，b','c'],['a,b','c'],[null,1],{},null]){
    const doc=make()
    doc.services[0].outputs[0].values=values
    assert.throws(()=>serializeThing(doc))
  }
  assert.throws(()=>parse({...make(),services:Array(maxServices+1).fill(make().services[0])}))
  const doc=make()
  doc.services[0].inputs=Array(maxParameters+1).fill(param())
  assert.throws(()=>serializeThing(doc))
})
