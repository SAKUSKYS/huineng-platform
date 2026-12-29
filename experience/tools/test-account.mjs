// node --test experience/tools/test-account.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { account } from '../account.mjs'

const origin = 'https://demo.huinengkj.com'
const initial = {name:'演示服务器',origin,revision:1}
const frame = {site:{projectId:'enterprise-demo'},points:[{id:'in1.p'},{id:'in1.ua'}]}
const reply = (body,status=200)=>({body,status})

function setup(t) {
  const state = new Map()
  const access = {started:Date.now()-1000,loggedIn:()=>access.started>0}
  const storage = {getItem:k=>state.get(k)??null,setItem:(k,v)=>state.set(k,v)}
  for (const [key,value] of Object.entries({HNExperience:access,sessionStorage:storage})) {
    const previous = Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{value,configurable:true})
    t.after(()=>{
      if (previous) Object.defineProperty(globalThis,key,previous)
      else delete globalThis[key]
    })
  }
  t.mock.method(globalThis,'fetch',()=>assert.fail('Unexpected network request'))
  const get = (path,sample=frame)=>account(path,{method:'GET'},new URLSearchParams(),sample,reply)
  const save = (data,path='mobile-access',query='')=>account(path,
    {method:'POST',json:async()=>data},new URLSearchParams(query),frame,reply)
  return {get,save,state,access}
}

test('station QR contains only binding fields, supports revision checks and withdrawal',async t=>{
  const {get,save,state} = setup(t)
  const read = async()=>(await get('mobile-access')).body
  const data = await read()
  assert.deepEqual(JSON.parse(data.qr),{type:'huineng-station',version:1,origin,name:initial.name})
  assert.deepEqual(data.mobile,{configured:true,apiVersion:1,version:null,lastSeenAt:null})
  assert.equal(data.canManage,true)
  const update = {...initial,name:'园区体验',origin:origin+':443/'}
  const changed = await save(update)
  assert.equal(changed.status,200)
  assert.equal(changed.body.revision,2)
  assert.equal(changed.body.origin,origin)
  assert.equal(JSON.parse(changed.body.qr).name,update.name)
  assert.deepEqual(await read(),changed.body)
  assert.equal((await save(initial)).status,409)
  const removed = await save({...initial,origin:'',revision:2})
  assert.equal(removed.body.configured,false)
  assert.equal(removed.body.mobile.configured,false)
  assert.equal((await read()).qr,null)
  state.clear()
  assert.deepEqual(await read(),data)
})

test('rejects external origins, credentials, extra fields and interrupted writes',async t=>{
  const {save,state,access,get} = setup(t)
  for (const input of [{origin:'https://example.invalid'},{origin:origin+'.invalid'},
    {origin:origin+'?token=text'},{origin:'https://user@demo.huinengkj.com'},
    {origin:origin+'/path'},{revision:'1'},{name:'a\nb'},{name:'a'.repeat(81)},
    {name:''},{password:'test'},{name:'https://example.invalid'}]) {
    assert.equal((await save({...initial,...input})).status,400)
  }
  assert.equal((await save(initial,'mobile-access','extra=1')).status,400)
  assert.equal(state.size,0)
  state.set('mobile-access',JSON.stringify({...initial,origin:'https://example.invalid'}))
  assert.equal((await get('mobile-access')).body.origin,origin)
  state.clear()
  const pending = save(initial)
  access.started=0
  assert.equal((await pending).status,401)
  assert.equal(state.size,0)
  for (const path of ['mobile-access','session/devices','api-catalog']) assert.equal((await get(path)).status,401)
})

test('only the current tab is shown and session changes are refused',async t=>{
  const {get,save,access} = setup(t)
  const {serverTime,sessions} = (await get('session/devices')).body
  assert.equal(sessions.length,1)
  const [row] = sessions
  assert.match(row.id,/^[a-f0-9]{32}$/)
  assert.equal(row.current,true)
  assert.equal(row.client,'web')
  assert.equal(row.createdAt,access.started)
  assert.equal(row.lastSeenAt,serverTime)
  assert.ok(row.expiresAt>serverTime)
  assert.equal((await save({id:row.id},'session/devices')).status,405)
  assert.equal(await get('session/logout'),undefined)
})

test('project API console accepts read-only demo routes for the selected station',async t=>{
  const {get,save} = setup(t)
  for (const projectId of ['enterprise-demo','power-room','solar-station','storage-station']) {
    const {scope,items} = (await get('api-catalog',{...frame,site:{projectId}})).body
    assert.equal(scope,'project')
    assert.equal(new Set(items.map(i=>i.path)).size,items.length)
    assert.equal(items.some(i=>i.path==='/api/project-directory'),projectId==='enterprise-demo')
    for (const item of items) {
      assert.ok(['采集数据','后端服务','平台业务'].includes(item.group))
      assert.match(item.path,/^\/api\/[a-z-]+$/)
      assert.doesNotMatch(item.path,/session|password|login|control|token/)
      assert.equal(item.method,'GET')
      assert.equal(item.callable,true)
      assert.ok(item.name && item.access && item.fields.length && item.fields.every(f=>typeof f==='string'))
      for (const p of item.params) {
        assert.ok(p.label && /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(p.key))
        if (p.options) assert.ok(p.options.includes(p.default) && p.options.every(v=>typeof v==='string'))
      }
    }
    assert.equal(items.find(i=>i.path==='/api/history').params[0].default,frame.points[0].id)
  }
  assert.equal((await save({},'api-catalog')).status,405)
})
