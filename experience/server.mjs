// Optional Android API for the static public demo. Keep this file outside
// the web root. No upstream, customer account, writable store or static route.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = fileURLToPath(import.meta.url)
const origin = 'https://demo.huinengkj.com'
const cookieName = 'huineng_session_api'
const lifetime = 3600
const maxBody = 4096
const user = {
  id:'demo', username:'演示账号', name:'演示账号', enabled:true, administrator:false,
  mustChangePassword:false, permissions:['monitor.view','devices.view','alarms.view','analysis.view'],
}
const routes = new Map([
  ['/api/session','GET'], ['/api/session/login','POST'], ['/api/session/logout','POST'],
  ['/api/telemetry','GET'], ['/api/alarms','GET'],
])
const historyPath = /^\/api\/history\?point=([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)&hours=(1|6|24|168)(?:&resolution=5m|&end=(\d{13}))?$/
const token = () => randomBytes(32).toString('base64url')
const cookie = (id, age) => cookieName+'='+id+'; Path=/api; Max-Age='+age+'; Secure; HttpOnly; SameSite=Strict'

function sessionId(header = '') {
  const parts = header.split(';').map(s=>s.trim()).filter(s=>s.startsWith(cookieName+'='))
  const id = parts.length === 1 && parts[0].slice(cookieName.length+1)
  return id && /^[A-Za-z0-9_-]{43}$/.test(id) ? id : null
}

function reply(res, status, data) {
  res.writeHead(status, {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff'})
  res.end(JSON.stringify(data))
}

async function readBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  try {
    const body = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))
    if (body && typeof body === 'object' && !Array.isArray(body)) return body
  } catch {
    // Never echo request contents, including credentials, into diagnostics.
  }
  return null
}

export async function createApi({dist=join(dirname(here),'dist'), now=()=>performance.now(), maxSessions=256}={}) {
  const read = async name => JSON.parse(await readFile(join(dist,'data',name+'.json'),'utf8'))
  const [access,sample,{frameAt,pointHistory},activity] = await Promise.all([
    read('access'), read('enterprise'), import(pathToFileURL(join(dist,'replay.mjs')).href),read('enterprise-activity'),
  ])
  const events=activity.events.map(({records,...event})=>event)
  if (access.user !== user.username || typeof access.digest !== 'string' || !/^[a-f0-9]{64}$/.test(access.digest))
    throw Error('需要公开体验账号配置')
  const base = sample.telemetry
  if (base?.source !== 'simulation' || base.delivery?.mode !== 'simulation' ||
      base.site?.projectId !== 'enterprise-demo' || !base.points?.length ||
      !sample.frames?.length || !sample.history?.length)
    throw Error('需要综合示例项目的仿真网关回放')
  const digest = Buffer.from(access.digest,'hex')
  const sessions = new Map()

  async function handle(req,res) {
    const fail = (status,error) => reply(res,status,{error})
    const url = req.url
    const history = url.length <= 128 && historyPath.exec(url)
    const method = history ? 'GET' : routes.get(url)
    if (!method || (history && (history[1].length > 64 || (url.endsWith('&resolution=5m') && history[2] !== '168'))))
      return fail(404,'体验版未开放此接口')
    if (req.method !== method) return fail(405,'请求方法不支持')
    const headers = req.headers
    if ((method === 'POST' || headers.origin !== undefined) && headers.origin !== origin)
      return fail(403,'站点来源不符')

    // StationBridge sends a fixed-length JSON object. Check the byte count
    // before reading any body and reject other encodings or streamed data.
    const length = Number(headers['content-length'] || 0)
    if (headers['transfer-encoding'] || headers['content-encoding'] || length > maxBody || (length && method === 'GET')) {
      res.setHeader('Connection','close')
      return fail(413,'不支持该请求体')
    }
    // The app checks this mode even when an older cookie is present.
    if (url === '/api/session') return reply(res,200,{mode:'login',canSetup:false,user:null})
    let body
    if (method === 'POST') {
      if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(headers['content-type'] || ''))
        return fail(415,'仅接受 UTF-8 JSON')
      body = await readBody(req)
      if (!body) return fail(400,'请求格式无效')
    }

    const id = sessionId(headers.cookie)
    const time = now()
    if (url === '/api/session/login') {
      if (Object.keys(body).length !== 2 || body.username !== user.username || typeof body.password !== 'string' ||
          !timingSafeEqual(createHash('sha256').update(body.password).digest(),digest))
        return fail(401,'演示账号或口令不正确')
      for (const [key,session] of sessions) if (session.expires <= time) sessions.delete(key)
      sessions.delete(id)
      if (sessions.size >= maxSessions) return fail(429,'体验人数已满，请稍后重试')
      const key = token()
      const csrfToken = token()
      sessions.set(key,{csrfToken, start:time, expires:time+lifetime*1000})
      res.setHeader('Set-Cookie',cookie(key,lifetime))
      return reply(res,200,{mode:'authenticated',user,csrfToken})
    }
    const session = sessions.get(id)
    if (!session || session.expires <= time) {
      sessions.delete(id)
      return fail(401,'请登录体验账号')
    }
    if (url === '/api/session/logout') {
      if (headers['x-csrf-token'] !== session.csrfToken) return fail(403,'退出凭据无效')
      if (Object.keys(body).length) return fail(400,'退出请求无需参数')
      sessions.delete(id)
      res.setHeader('Set-Cookie',cookie('',0))
      return reply(res,200,{ok:true})
    }

    const elapsed = time-session.start
    const frame = frameAt(sample,elapsed)
    res.setHeader('X-Huineng-Server-Time',String(frame.timestamp))
    if (url === '/api/telemetry') {
      return reply(res,200,{...frame,site:{...frame.site,id:frame.site.id || 'enterprise-demo'}})
    }
    if (url === '/api/alarms') return reply(res,200,{source:'simulation',events})
    const hours = Number(history[2])
    const end = history[3]?Number(history[3]):frame.timestamp
    const start = end-hours*3600000
    if ((history[3] && hours>6) || end>frame.timestamp || start<frame.timestamp-7*86400000)
      return fail(400,'请选择近七天的有效回放时段')
    const feed = pointHistory(sample,elapsed,history[1],(frame.timestamp-start)/3600000)
    if (feed && history[3]) {
      feed.samples=feed.samples.filter(row=>row.time>=start && row.time<=end)
      feed.recent=feed.samples.filter(row=>row.time>=end-300000)
    }
    return feed ? reply(res,200,feed) : fail(404,'该测点不在体验范围内')
  }

  return createServer({maxHeaderSize:8192, requestTimeout:10000, headersTimeout:5000},(req,res)=>{
    handle(req,res).catch(()=>{
      if (!res.headersSent && !res.destroyed) reply(res,500,{error:'体验数据暂不可用'})
    })
  })
}

if (process.argv[1] && resolve(process.argv[1]) === here) {
  const port = Number(process.env.PORT || 18769)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('无效端口')
  const server = await createApi()
  server.listen(port,'127.0.0.1',()=>console.log('体验 API http://127.0.0.1:'+port+'/api/'))
}
