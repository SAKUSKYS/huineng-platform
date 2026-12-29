import { frameAt } from '/replay.mjs'

// This module is a dependency of each entry point. A missing module stops the
// app before it can call fetch. Only these seven static resources go on the wire.
const readAsset = window.fetch.bind(window)
const prefix = 'hn.demo.ops.'
export const demoSites = Object.freeze([
  { port: 1, id: 'customer', tenantId: 'LOCAL-PARK', name: '综合能源管理站', profile: 'enterprise' },
  { port: 2, id: 'room', tenantId: 'HN-ROOM', name: '配电房精细管理站', profile: 'power' },
  { port: 3, id: 'solar', tenantId: 'HN-PV', name: '东区屋顶光伏电站', profile: 'solar' },
  { port: 4, id: 'storage', tenantId: 'HN-ESS', name: '园区储能电站', profile: 'storage' },
].map(Object.freeze))
const pages = [
  { port: 5, id: 'provider', role: 'provider', name: '服务方主平台', path: '/manage/' },
  { port: 6, id: 'control', role: 'control', name: '控制中心', path: '/control/' },
  { port: 7, id: 'monitor', role: 'monitor', name: '独立监测', path: '/status/' },
]
// Numeric identifiers preserve the original UI's matching rules, without a host or port.
const destinations = new Map([
  ...demoSites.map(s => [s.port, '/' + s.profile]),
  ...pages.map(s => [s.port, s.path.slice(0, -1)]),
])
export function demoBase(number) {
  const path = destinations.get(number)
  if (!path) throw new Error('未知体验入口')
  return path
}

function recall(key, fallback) {
  try { return JSON.parse(sessionStorage.getItem(prefix + key)) ?? fallback }
  catch { return fallback }
}

function remember(key, data) {
  if (!window.HNExperience?.loggedIn()) return false
  try {
    sessionStorage.setItem(prefix + key, JSON.stringify(data))
    return true
  } catch { return false }
}

const json = (value, status = 200) => Response.json(value, { status })
const denied = () => json({ error: '体验环境未开放此操作。' }, 403)
const iso = ms => new Date(ms).toISOString()
const intervalSeconds = 15
const readOptions = { credentials: 'omit', mode: 'same-origin', redirect: 'error', cache: 'no-cache' }
const replays = new Map()

// Share the initial download across views. Later checks still detect missing
// assets, but only an updated ETag requires parsing the recording again.
async function replayFor(url, signal) {
  const cached = replays.get(url)
  if (cached) {
    const check = await readAsset(url, { ...readOptions, method: 'HEAD', signal })
    if (!check.ok) throw new Error('样本不可用')
    const { tag, replay } = await cached
    if (tag === check.headers.get('etag')) return replay
  }
  const pending = readAsset(url, { ...readOptions, signal: AbortSignal.timeout(15000) }).then(async response => {
    if (!response.ok) throw new Error('样本不可用')
    // The service desk does not need the multi-day history and archive.
    const { telemetry, frames } = await response.json()
    if (telemetry?.source !== 'simulation' || !Array.isArray(telemetry.points) || !telemetry.points.length ||
        !Number.isSafeInteger(telemetry.timestamp) || telemetry.delivery?.mode !== 'simulation') throw new Error('无效样本')
    return { tag: response.headers.get('etag'), replay: { telemetry, frames } }
  })
  replays.set(url, pending)
  try { return (await pending).replay }
  catch (error) {
    if (replays.get(url) === pending) replays.delete(url)
    throw error
  }
}

async function inspect(entry, signal, elapsed) {
  const started = performance.now()
  let sample, healthy = false
  try {
    if (entry.path) {
      const response = await readAsset(entry.path, { ...readOptions, signal })
      healthy = response.ok && (await response.text()).includes('name="demo-ops" content="' + entry.id + '"')
    } else {
      const replay = await replayFor('/data/' + entry.profile + '.json', signal)
      sample = Array.isArray(replay.frames) ? frameAt(replay, elapsed) : replay.telemetry
      healthy = true
    }
  } catch {
    signal?.throwIfAborted()
  }
  const latencyMs = Math.round(performance.now() - started)
  const checkedAt = Date.now()
  return { sample, status: healthy ? 'healthy' : 'down', checkedAt, latencyMs }
}

// Keep the simulation clock on samples and receipts. Wall time describes
// static file reads only. Never produce replacement measurements on failure.
const previous = new Map()
function station(entry, probe) {
  const { sample, checkedAt, latencyMs } = probe
  if (sample) previous.set(entry.id, sample)
  const frame = sample || previous.get(entry.id)
  const { site, delivery } = frame ?? {}
  const channels = delivery?.channels ?? (delivery ? [delivery] : [])
  const gateways = channels.map((g, index) => {
    const connected = Boolean(sample && g.connected)
    return {
      id: g.gatewayId, customerId: entry.id, tenantId: entry.tenantId, role: 'gateway',
      name: entry.name + (channels.length > 1 ? ' · ' + g.gatewayId : '采集网关'),
      mode: 'simulation', port: 10 * entry.port + index, lastDeliveredAt: g.lastReceivedAt,
      checkedAt, status: connected ? 'healthy' : 'down',
      message: connected ? '仿真网关采样记录可读' : '网关样本不可用，已停止显示采集值',
      delivery: {
        connected, intervalMs: g.intervalMs, lastDeliveredAt: g.lastReceivedAt,
        delivered: g.frames,
      },
    }
  })
  const devicesById = new Map()
  for (const p of frame?.points ?? []) {
    const id = p.id.split('.')[0]
    let device = devicesById.get(id)
    if (!device) {
      device = { id, name: p.device, gatewayId: p.gatewayId || delivery.gatewayId, online: false, points: [] }
      devicesById.set(id, device)
    }
    const active = sample && gateways.some(g => g.id === device.gatewayId && g.delivery.connected)
    const quality = !active ? 'unknown' : p.quality === 'good' ? 'good' : 'bad'
    if (active && p.quality !== 'stale') device.online = true
    device.points.push({ id: p.id, name: p.name, unit: p.unit, sampledAt: p.time, quality,
      value: quality === 'good' ? p.value : null })
  }
  const devices = Array.from(devicesById.values())
  const status = !sample ? 'down' : gateways.every(g => g.delivery.connected) ? 'healthy' : 'degraded'
  const asset = { id: site?.id || entry.id, name: site?.name || entry.name, devices }
  const info = {
    ...entry, role: 'customer', connection: 'local', tenantName: entry.name,
    status, checkedAt, latencyMs, linkStatus: sample ? 'online' : 'offline',
    message: sample ? '网关仿真快照可读' : '无法读取网关快照，采集值已失效',
    projectId: site?.projectId, release: site?.release, intervalSeconds,
    lastContactAt: delivery?.lastReceivedAt, lastSampleAt: frame?.timestamp,
    devices: frame ? devices.length : null, onlineDevices: sample ? devices.filter(d => d.online).length : null,
    mobile: { apiVersion: 1, configured: false },
  }
  const customer = {
    ...info, inventory: { access: sample ? 'demo' : 'unavailable', sites: [asset], generatedAt: frame?.timestamp },
    manifest: site ? { status: 'available', projectId: site.projectId, release: site.release,
      mode: 'release', managementApi: '静态体验', routes: { device: 'devices', point: 'history', display: 'display' } } : null,
    summary: { sites: 1, devices: info.devices, onlineDevices: info.onlineDevices,
      simulated: true, lastSampleAt: frame ? iso(frame.timestamp) : null },
  }
  return { topology: { ...info, gateways }, services: [customer, ...gateways] }
}

async function snapshot(signal) {
  const elapsed = Date.now() - (window.HNExperience?.started || Date.now())
  const results = await Promise.all([...pages, ...demoSites].map(entry => inspect(entry, signal, elapsed)))
  signal?.throwIfAborted()
  const infrastructure = pages.map((page, i) => ({
    ...page, ...results[i], message: results[i].status === 'healthy' ? '体验页面可读' : '体验页面不可用',
  }))
  const stations = demoSites.map((site, i) => station(site, results[i + pages.length]))
  return {
    generatedAt: Date.now(), intervalSeconds, monitorAvailable: infrastructure[2].status === 'healthy',
    infrastructure, sites: stations.map(s => s.topology),
    services: [...infrastructure, ...stations.flatMap(s => s.services)],
  }
}

function statusReport({ generatedAt, services }) {
  const records = recall('checks', {})
  const events = recall('events', [])
  const rows = services.map(s => {
    const checkedAt = iso(s.checkedAt)
    const history = (records[s.id] ?? []).slice(-59)
    const last = history.at(-1)
    if (last && last.status !== s.status) {
      events.unshift({ id: s.id + checkedAt, at: checkedAt, serviceId: s.id, serviceName: s.name,
        fromStatus: last.status, toStatus: s.status, message: s.message })
    }
    history.push({ checkedAt, status: s.status, latencyMs: s.latencyMs })
    records[s.id] = history
    const ok = history.filter(h => h.status === 'healthy')
    const times = ok.map(h => h.latencyMs).filter(Number.isFinite)
    return {
      id: s.id, name: s.name, role: s.role, mode: s.mode, port: s.port, status: s.status, message: s.message,
      tenantId: s.tenantId, tenantName: s.tenantName, customerId: s.customerId,
      history, checkedAt, latencyMs: s.latencyMs, summary: s.summary,
      lastSuccessAt: ok.at(-1)?.checkedAt, samples24h: history.length, uptime24h: 100 * ok.length / history.length,
      avgLatency24h: times.length ? Math.round(times.reduce((a, b) => a + b) / times.length) : null,
      consecutiveFailures: history.length - 1 - history.findLastIndex(h => h.status === 'healthy'),
    }
  })
  remember('checks', records)
  remember('events', events.slice(0, 100))
  return { generatedAt: iso(generatedAt), intervalSeconds, staleAfterSeconds: 45, services: rows, events: events.slice(0, 100) }
}

export function control() {
  const user = { id: 'demo', displayName: '体验管理员 · 只读', administrator: true, enabled: true,
    tenantIds: demoSites.map(s => s.tenantId) }
  const modules = { monitor: '基础监测', history: '历史趋势', workorders: '告警运维', reports: '报表分析', diagram: '一次图' }
  const tenants = demoSites.map(s => ({ id: s.tenantId, name: s.name, enabled: true }))
  const instances = demoSites.map(s => ({ ...s, instanceId: s.id, version: 1,
    managed: true, enabled: true, available: true, modules: Object.keys(modules) }))
  return { user, users: [user], modules, tenants, instances, audit: recall('audit', []) }
}

export function logView(action, detail) {
  remember('audit', [{ stamp: Math.floor(Date.now() / 1000), actor: '体验管理员', action, detail },
    ...recall('audit', [])].slice(0, 100))
}

function templates() {
  const sms = body => ({ signature: '演示', templateId: '', body })
  const body = '{time} · {site} {device} · {level} · {message}'
  const defaults = {
    controlSms: sms('{site} {device} {action}，验证码 {code}，{minutes} 分钟内有效。'),
    alarmSms: sms('告警 ' + body), recoverySms: sms('恢复 ' + body),
    alarmEmail: { subject: '{site} 设备告警', body }, recoveryEmail: { subject: '{site} 告警恢复', body },
  }
  return { version: 0, revision: 0, defaults, published: defaults, templates: defaults, ...recall('draft', {}) }
}

function catalogue() {
  const model = (id, name, category, extra) => ({
    id, name, category, description: '演示用测点目录', protocols: ['Modbus TCP'], interfaces: ['以太网'],
    points: [['u', '线电压', 'V'], ['i', '电流', 'A'], ['p', '有功功率', 'kW'], ...extra].map(([key, name, unit]) =>
      ({ key, name, unit, kind: 'number', source: '体验模型' })),
  })
  return { version: 1, models: [
    model('demo-meter', '进线测控装置', '配电', [['pf', '功率因数', '']]),
    model('demo-feeder', '馈线测控装置', '配电', [['hz', '频率', 'Hz']]),
    model('solar-inverter', '光伏逆变器', '光伏', [['e', '累计发电量', 'kWh']]),
    model('demo-battery', '储能变流器', '储能', [['soc', '荷电状态', '%']]),
  ] }
}

const routes = {
  '/api/health': ['后端服务', '体验资源状态', ['generatedAt', 'infrastructure']],
  '/api/topology': ['平台业务', '四站拓扑', ['generatedAt', 'sites', 'infrastructure']],
  '/api/architecture': ['采集数据', '网关与采集目录', ['generatedAt', 'services']],
  '/api/service-status': ['后端服务', '读取记录', ['generatedAt', 'services', 'events']],
}

export async function requestOps(input, options = {}) {
  if (!window.HNExperience?.loggedIn()) return denied()
  const request = input instanceof Request ? input : null
  const url = new URL(request?.url ?? input, location.href)
  if (url.origin !== location.origin || url.search || url.hash || url.username || url.password) return denied()
  const path = url.pathname
  const method = (options.method ?? request?.method ?? 'GET').toUpperCase()
  const signal = options.signal ?? request?.signal
  signal?.throwIfAborted()
  if (method === 'POST') {
    if (path === '/api/notification-templates/history') return json({ items: [], nextBefore: null })
    if (path === '/api/notification-templates/draft') {
      const data = JSON.parse(options.body)
      const current = templates()
      if (data.version !== current.version) return json({ error: '请刷新草稿' }, 409)
      const draft = { templates: data.templates, updatedAt: Date.now(), version: data.version + 1 }
      if (!remember('draft', draft)) return json({ error: '此浏览器无法保存会话草稿。' }, 507)
      return json(templates())
    }
    if (path === '/api/service-status/check') return json(statusReport(await snapshot(signal)))
    return denied()
  }
  if (method !== 'GET') return denied()
  if (path === '/api/control/state') return json(control())
  if (path === '/api/notification-templates') return json(templates())
  if (path === '/manage/demo-catalog.json') return json(catalogue())
  if (path === '/api/api-catalog') return json({
    scope: 'provider', name: '静态体验', version: '只读',
    items: Object.entries(routes).map(([path, [group, name, fields]]) =>
      ({ path, group, name, fields, method: 'GET', access: '体验会话', callable: true, params: [] })),
  })
  if (!Object.hasOwn(routes, path)) return denied()
  const report = await snapshot(signal)
  if (path === '/api/service-status') return json(statusReport(report))
  return json(Object.fromEntries(routes[path][2].map(name => [name, report[name]])
    .concat([['intervalSeconds', intervalSeconds], ['monitorAvailable', report.monitorAvailable]])))
}

window.fetch = requestOps
// The original UI needs only the adapted fetch above. Explicitly reject
// alternate network transports even if an upstream module starts using one.
for (const name of ['XMLHttpRequest', 'WebSocket', 'EventSource']) {
  window[name] = class {
    constructor() { throw new DOMException('体验环境未开放此连接。', 'NotSupportedError') }
  }
}
navigator.sendBeacon = () => false
document.addEventListener('click', event => {
  const link = event.target.closest('a[href]')
  if (!link || (link.download && link.protocol === 'blob:')) return
  if (link.origin !== location.origin || !/^\/(?:$|(?:manage|control|status|enterprise|power|solar|storage)\/)/.test(link.pathname)) {
    event.preventDefault()
  }
}, true)
