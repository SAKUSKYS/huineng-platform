// node --test experience/tools/test-api.mjs
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createApi } from '../server.mjs'
import { exportActivity } from './activity.mjs'

test('Android demo API with an isolated gateway replay', async t=>{
  const dist = await mkdtemp(join(tmpdir(),'hn-demo-'))
  const data = join(dist,'data')
  const credentials = {username:'演示账号',password:randomBytes(18).toString('base64url')}
  const digest = createHash('sha256').update(credentials.password).digest('hex')
  let api
  t.after(async ()=>{
    if (api?.listening) {
      api.close()
      api.closeAllConnections()
      await once(api,'close')
    }
    await rm(dist,{recursive:true,force:true})
  })
  execFileSync(process.env.PYTHON || (process.platform==='win32'?'python':'python3'),
    ['-B','-X','utf8',fileURLToPath(new URL('./replay.py',import.meta.url)),data])
  await copyFile(new URL('../portal/replay.mjs',import.meta.url),join(dist,'replay.mjs'))
  await writeFile(join(data,'access.json'),JSON.stringify({user:credentials.username,digest}))
  const file = join(data,'enterprise.json')
  const sample = JSON.parse(await readFile(file,'utf8'))
  await exportActivity(data,'enterprise')
  let time = 10000
  api = await createApi({dist,now:()=>time,maxSessions:1})
  api.listen(0,'127.0.0.1')
  await once(api,'listening')
  const base = 'http://127.0.0.1:'+api.address().port
  const login = '/api/session/login'
  const logout = '/api/session/logout'
  const telemetry = '/api/telemetry'
  const history = '/api/history?point=in1.p&hours='
  const request = async (path,status,body,extra={})=>{
    const headers = {Origin:'https://demo.huinengkj.com','Content-Type':'application/json; charset=utf-8',...extra}
    const res = await fetch(base+path,{method:body===undefined?'GET':'POST',redirect:'error',headers,
      body:typeof body === 'string' ? body : JSON.stringify(body)})
    assert.equal(res.status,status,path)
    assert.equal(res.headers.get('content-type'),'application/json; charset=utf-8')
    assert.equal(res.headers.get('cache-control'),'no-store')
    const json = await res.json()
    return {json,cookie:res.headers.get('set-cookie'),timestamp:Number(res.headers.get('x-huineng-server-time'))}
  }

  await t.test('only the exact app routes and public origin are accepted',async ()=>{
    assert.deepEqual((await request('/api/session',200)).json,{mode:'login',canSetup:false,user:null})
    for (const path of [telemetry,history+'1','/api/alarms']) await request(path,401)
    for (const path of ['/','/data/access.json','/api/accounts','/api/session/setup','/api/telemetry/',
      '/api/telemetry?x=1','/api/control',history+'1&x=1',history+'24&resolution=5m',history+'2'])
      await request(path,404)
    await request(login,405)
    await request(telemetry,405,{})
    await request(login,403,credentials,{Origin:'https://other.invalid'})
    await request(login,415,credentials,{'Content-Type':'text/plain'})
    await request(login,413,{...credentials,password:'x'.repeat(4096)})
    await request(login,400,'{')
    await request(login,401,{...credentials,username:'other'})
    assert.equal((await request(login,401,{...credentials,password:'wrong'})).cookie,null)
  })

  const auth = await request(login,200,credentials)
  const signed = {Cookie:auth.cookie.split(';')[0]}
  const signout = {...signed,'X-CSRF-Token':auth.json.csrfToken}
  await t.test('Android session contract and capacity',async ()=>{
    assert.equal(auth.json.mode,'authenticated')
    assert.equal(auth.json.user.username,credentials.username)
    assert.equal(auth.json.user.administrator,false)
    assert.deepEqual(auth.json.user.permissions,['monitor.view','devices.view','alarms.view','analysis.view'])
    assert.match(auth.json.csrfToken,/^[A-Za-z0-9_-]{43}$/)
    assert.match(auth.cookie,/^huineng_session_api=[A-Za-z0-9_-]{43}; Path=\/api; Max-Age=3600; Secure; HttpOnly; SameSite=Strict$/)
    assert.ok(!auth.cookie.includes(auth.json.csrfToken))
    assert.equal((await request('/api/session',200,undefined,signed)).json.mode,'login')
    await request(login,429,credentials)
    await request(telemetry,401,undefined,{Cookie:signed.Cookie+'; '+signed.Cookie})
    await request(logout,403,{},signed)
  })

  await t.test('replay timestamps and values come from the same gateway frames as the Web UI',async ()=>{
    const first = await request(telemetry,200,undefined,signed)
    assert.equal(typeof first.json.site.id,'string')
    assert.equal(first.timestamp,sample.telemetry.timestamp)
    assert.deepEqual(first.json.points,sample.telemetry.points)
    time += 2000
    const next = await request(telemetry,200,undefined,signed)
    assert.equal(next.timestamp,sample.frames[0].timestamp)
    assert.equal(next.json.delivery.lastReceivedAt,next.timestamp)
    assert.deepEqual(next.json.points.map(p=>p.value),sample.frames[0].values)
    const current = next.json.points.find(p=>p.id==='in1.p')
    for (const span of ['1','6','24','168','168&resolution=5m']) {
      const feed = await request(history+span,200,undefined,signed)
      assert.equal(feed.timestamp,next.timestamp)
      assert.equal(feed.json.source,'simulation')
      assert.deepEqual(feed.json.samples.at(-1),{time:current.time,value:current.value})
      assert.ok(feed.json.samples[0].time >= next.timestamp-parseInt(span,10)*3600000)
    }
    await request('/api/history?point=unknown.p&hours=1',404,undefined,signed)
    const end=sample.telemetry.timestamp-7200000
    for (const hours of [1,6]) {
      const {json}=await request(history+hours+'&end='+end,200,undefined,signed)
      assert.ok(json.samples.length>=12 && !json.today && !json.yesterday)
      assert.ok(json.samples.every(r=>r.time<=end && r.time>=end-hours*3600000))
      assert.ok(json.recent.every(r=>r.time<=end))
    }
    await request(history+'24&end='+end,400,undefined,signed)
    await request(history+'1&end='+(end-7*86400000),400,undefined,signed)
    await request(history+'6&end='+(end+86400000),400,undefined,signed)
    const alerts=(await request('/api/alarms',200,undefined,signed)).json
    assert.equal(alerts.source,'simulation')
    assert.ok(alerts.events.length>200 && alerts.events.some(e=>e.workOrderId))
    assert.ok(alerts.events.every(e=>!e.records && sample.telemetry.points.some(p=>p.id===e.pointId)))
    time += sample.frames.length * 2000
    assert.equal((await request(telemetry,200,undefined,signed)).timestamp,first.timestamp)
  })

  await t.test('logout, rotation and expiry invalidate the previous cookie',async ()=>{
    assert.match((await request(logout,200,{},signout)).cookie,/Max-Age=0/)
    await request(telemetry,401,undefined,signed)
    const again = await request(login,200,credentials)
    const old = {Cookie:again.cookie.split(';')[0]}
    const rotated = await request(login,200,credentials,old)
    await request(telemetry,401,undefined,old)
    time += 3600000
    await request(telemetry,401,undefined,{Cookie:rotated.cookie.split(';')[0]})
    await request(login,200,credentials)
  })

  await t.test('reject non-simulation input and missing files at startup',async ()=>{
    assert.deepEqual(JSON.parse(await readFile(file,'utf8')),sample)
    await writeFile(file,JSON.stringify({telemetry:{source:'ingest'}}))
    await assert.rejects(createApi({dist}),/仿真网关/)
    await rm(file)
    await assert.rejects(createApi({dist}),{code:'ENOENT'})
  })
})
