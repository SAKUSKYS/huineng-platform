import { frameAt, siteSummary, energySeries } from './portal/replay.mjs'
import { analysis } from './analysis.mjs'
import { historyRequest } from './history.mjs'
import { administration } from './administration.mjs'
import { monitoring } from './monitoring.mjs'
import { workDesk } from './work.mjs'
import { settings } from './settings.mjs'
import { account } from './account.mjs'

const access = window.HNExperience
const site = location.pathname.split('/')[1]
const network = window.fetch.bind(window)
const paths = ['power','solar','storage']
const samples = new Map()
async function readAsset(key) {
  if (!samples.has(key)) {
    const p = network('/data/'+key+'.json',{credentials:'omit',redirect:'error'})
      .then(r=>{ if (!r.ok) throw Error('资源不可用'); return r.json() })
      .catch(error=>{ samples.delete(key); throw error })
    samples.set(key,p)
  }
  return samples.get(key)
}
const user = { id:'demo', username:'演示账号', name:'站点管理员', administrator:true,
  mustChangePassword:false, enabled:true, siteScope:'all', permissions:[
    'monitor.view','devices.view','analysis.view','alarms.view','alarms.manage','alarms.configure',
    'workorders.view','workorders.manage','inspections.view','inspections.manage',
    'drawings.view','drawings.edit','drawings.publish','notifications.manage',
  ] }
const session = {mode:'authenticated',serviceTicketsDemo:false,user,canSetup:false}

function makeModels(points) {
  const models = new Map()
  for (const p of points) {
    const id=p.id.split('.')[0]
    if (!models.has(id)) models.set(id,{ deviceId:id, name:p.device, schema:'replay', points:[] })
    models.get(id).points.push({pointId:p.id,name:p.name,unit:p.unit,editable:false})
  }
  return [...models.values()]
}

async function start() {
  const [sample,activity] = await Promise.all([readAsset(site),readAsset(site+'-activity')])
  const {telemetry,frames}=sample
  window.hnReplayNow = () => {
    const elapsed = Math.max(0,Date.now()-access.started)
    return telemetry.timestamp+Math.floor(elapsed/telemetry.delivery.intervalMs)%(frames.length+1)*telemetry.delivery.intervalMs
  }
  const models = makeModels(sample.telemetry.points)
  const devices = models.map(m=>m.name)
  const work = workDesk(activity,devices)
  const draft = () => JSON.parse(sessionStorage.getItem('drawing')||'null')
  const operations = async elapsed => {
    const all = await Promise.all(paths.map(readAsset))
    const incidents=await readAsset('incidents')
    return all.map((s,i)=>({...siteSummary(paths[i],s,elapsed),alarms:incidents[paths[i]]}))
  }

  window.fetch = async (input,init) => {
    const req = new Request(input,init)
    req.signal.throwIfAborted()
    const url = new URL(req.url)
    if (url.origin !== location.origin) throw new TypeError('体验环境仅开放站内资源')
    if (!url.pathname.startsWith('/api/')) {
      if (req.method !== 'GET' || url.pathname === '/api') throw new TypeError('仅允许读取静态资源')
      return network(req,{credentials:'omit',redirect:'error'})
    }
    const path=url.pathname.slice(5)
    const elapsed=Date.now()-access.started
    const frame=frameAt(sample,elapsed)
    const reply=(body,status=200)=>Response.json(body,{status,headers:{'X-Huineng-Server-Time':String(frame.timestamp)}})
    if (!access.loggedIn()) return reply({error:'体验已结束'},401)
    const query = url.searchParams
    const handled = await account(path,req,query,frame,reply) ||
      await settings(path,req,frame,site,access,readAsset,reply) ||
      await work(path,req,query,frame,reply)
    if (handled) return handled
    if (path.startsWith('analysis/')) return analysis(path.slice(9),req,query,reply,()=>readAsset(site+'-history'))
    if (req.method==='POST' && path==='session/logout') {
      access.logout()
      return reply({mode:'login',user:null,canSetup:false})
    }
    if ((path==='draft' && req.method==='PUT') || (path==='publish' && req.method==='POST')) {
      const data=await req.json()
      const saved=draft()
      if (data.revision!==(saved?.revision??1)) return reply({error:'请刷新图纸后再操作'},409)
      const doc=path==='draft'?data.doc:saved?.doc
      if (!Array.isArray(doc?.items)||!Array.isArray(doc?.wires)) return reply({error:'图纸内容不完整'},400)
      const result=path==='draft' ? {doc,revision:data.revision+1,version:saved?.version??1,publishedRevision:saved?.publishedRevision??1}
        : {...saved,publishedRevision:saved.revision,version:saved.version+1}
      if (path==='publish') sessionStorage.setItem('live',JSON.stringify(result))
      sessionStorage.setItem('drawing',JSON.stringify(result))
      return reply(result)
    }
    if (req.method!=='GET') return reply({error:'当前体验版本未开放此项操作，未提交任何更改。'},405)
    const result=historyRequest(path,query,sample,elapsed,reply,readAsset) ||
      administration(path,query,frame,user,reply) || monitoring(path,query,frame,readAsset,reply)
    const response = await result
    if (response) return response
    switch (path) {
      case 'session': return reply(session)
      case 'telemetry': return reply(frame)
      case 'energy-history': return reply({samples:energySeries(sample,elapsed,Number(query.get('hours')||24))})
      case 'project-directory':
      case 'enterprise-operations':
        if (site==='enterprise') return reply({timestamp:frame.timestamp, sites:await operations(elapsed)})
        break
      case 'devices': return reply({devices})
      case 'point-table': return reply({gatewayId:frame.delivery.gatewayId, version:1, history:[], entries:[], models})
      case 'live': return reply(JSON.parse(sessionStorage.getItem('live')||'null')||{version:1,doc:await readAsset('drawing')})
      case 'example': return reply(await readAsset('drawing'))
      case 'draft': return reply(draft()||{revision:1,version:1,publishedRevision:1,doc:await readAsset('drawing')})
      case 'assets': return reply({assets:[],areas:[],devices:[],positions:[]})
      case 'station-rules': return reply({rules:[],events:[],canManage:false})
      case 'site-weather': return reply({status:'unconfigured'})
    }
    return reply({error:'当前体验版本暂未提供此项数据。'},404)
  }
  await import('../projects/enterprise-demo/src/main.ts')
}

if (access.loggedIn()) start().catch(()=>{
  const hint = document.querySelector('#loading span')
  if (hint) hint.textContent='站点资源加载失败，请刷新重试。'
})
