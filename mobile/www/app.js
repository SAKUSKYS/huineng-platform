'use strict'

const $ = id => document.getElementById(id)
const paths = {
  cube:'M12 2l9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10',
  plus:'M5 12h14M12 5v14', minus:'M5 12h14',
  fit:'M3 9V3h6M15 3h6v6M21 15v6h-6M9 21H3v-6',
  expand:'M14 3h7v7M21 3l-8 8M10 21H3v-7M3 21l8-8',
  analysis:'M3 3v18h18M7 16v-2m5 2v-6m5 6v-4M6 9l5-4 5 2 5-5',
  star:'M12 2.75l2.9 5.92 6.55.94-4.74 4.62 1.12 6.52L12 17.67l-5.83 3.08 1.12-6.52L2.55 9.61l6.55-.94z',
  cabinet:'M4 21V3h16v18H4zM8 7h8M8 10h8M8 17h.1M12 17h.1M16 17h.1',
  room:'M3 21V9l6 3V9l6 3 1-9h3l2 18H3zM7 16h2M12 16h2M17 16h.1',
  sun:'M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1 1M18 18l1 1M5 19l1-1M18 6l1-1',
  battery:'M2 6h17v12H2zM22 10v4M12 9l-3 3h3l-3 3',
  globe:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2C6 7 6 17 12 22 18 17 18 7 12 2',
  back:'M15 5l-7 7 7 7',
  bolt:'M14 2 4 14h7l-1 8 10-12h-7z',
  circuit:'M5 5h14M5 19h14M12 5v4M12 15v4M9 9h6v6H9zM3 2v6M21 16v6',
  network:'M9 3h6v6H9zM12 9v3M5 16v-4h14v4M2 16h6v5H2zM16 16h6v5h-6z',
  servers: 'M3 4h18v6H3zM3 14h18v6H3zM6 7h2M6 17h2',
  scan: 'M3 9V4h5M16 4h5v5M21 15v5h-5M8 20H3v-5M3 12h18',
  image: 'M3 4h18v16H3zM3 17l5-5 4 4 4-6 5 6M9 8h.1',
  next: 'M9 5l7 7-7 7', close: 'M6 6l12 12M6 18L18 6',
  home: 'M3 3h7v8H3zM14 3h7v5h-7zM3 15h7v6H3zM14 12h7v9h-7z',
  pulse: 'M2 12h5l3-9 4 18 3-9h5',
  alarm: 'M5 9a7 7 0 0 1 14 0v4l2 4H3l2-4zM10 20a2.5 2.5 0 0 0 4 0',
  user: 'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21v-2a6 6 0 0 1 6-5h4a6 6 0 0 1 6 5v2',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
  refresh: 'M21 4v6h-6M3 20v-6h6M4 9a8.5 8.5 0 0 1 14-3l3 4M20 15a8.5 8.5 0 0 1-14 3l-3-4',
}
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  const line = document.createElementNS(ns, 'path')
  svg.setAttribute('viewBox','0 0 24 24')
  svg.setAttribute('aria-hidden','true')
  line.setAttribute('fill','none')
  line.setAttribute('stroke','currentColor')
  line.setAttribute('stroke-width','1.7')
  line.setAttribute('stroke-linecap','round')
  line.setAttribute('stroke-linejoin','round')
  line.setAttribute('d', paths[name])
  svg.append(line)
  return svg
}
document.querySelectorAll('[data-icon]').forEach(el => el.append(icon(el.dataset.icon)))
function el(tag, cls, text) {
  const element = document.createElement(tag)
  if (cls) element.className = cls
  if (text != null) element.textContent = text
  return element
}
function button(cls, text, action) {
  const b = el('button', cls, text)
  b.onclick = action
  return b
}
// Scope chart reveals to the first successful paint or an explicit selection.
function revealChart(canvas) {
  if (!canvas.animate || !canvas.clientWidth || matchMedia('(prefers-reduced-motion: reduce)').matches) return
  if (canvas.reveal) canvas.reveal.cancel()
  const effect = canvas.animate([
    {clipPath:'inset(0 94% 0 0)',opacity:.55},
    {clipPath:'inset(0 0% 0 0)',opacity:1},
  ],{duration:420,easing:'cubic-bezier(.21,.64,.28,1)'})
  canvas.reveal = effect
  const finish = () => {
    canvas.removeEventListener('pointerdown',cancel)
    if (canvas.reveal === effect) canvas.reveal = null
  }
  const cancel = () => effect.cancel()
  effect.onfinish = effect.oncancel = finish
  canvas.addEventListener('pointerdown',cancel)
}
function showText(id, text) {
  $(id).hidden = !text
  $(id).textContent = text || ''
}
function fields(pairs) {
  const frag = document.createDocumentFragment()
  for (const [name, value] of pairs) {
    const line = el('div','fields')
    line.append(el('span','',name), el('span','',value == null || value === '' ? '—' : value))
    frag.append(line)
  }
  return frag
}
function date(ms, full = false) {
  if (!Number.isFinite(ms) || ms <= 0) return '—'
  const d = new Date(ms)
  const two = n => String(n).padStart(2,'0')
  const day = full ? d.getFullYear() + '-' + two(d.getMonth()+1) + '-' + two(d.getDate()) + ' ' : ''
  return day + two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds())
}
let epoch = 0
let origin = ''
let binding = station.saved()
let candidate = null
let chosen = null
let saveFailed = false
let session, feed, alarmFeed, selected, returnFocus
let tab = 'overview'
let timer, expiry
let loading = false
let busy = false
let sample = false
let sampleHistory = null
let limit = 60
let currentDevices = ''
let favorites = []
let alarmDevice = ''
const nav = document.querySelector('nav')
const debug = station.debug
$('example').hidden = !debug

function directory(visible) {
  $('activation').hidden = visible
  $('directory').hidden = !visible
  if (!visible) {
    $('stationList').textContent = $('stationModes').textContent = ''
    $('stationModes').hidden = true
  }
  $('prompt').textContent = visible ? '选择服务器' : binding ? '切换站点' : '绑定站点'
  $('confirmBox').hidden = true
  showText('error','')
}
function preview(item) {
  candidate = item
  const panel = $('candidate')
  panel.textContent = ''
  panel.hidden = !item
  $('guide').hidden = !!item
  if (!item) return
  panel.append(el('strong','',item.name), el('span','',item.origin))
  panel.append(el('small','', item.origin.startsWith('http:') ? '调试站点使用明文 HTTP，请勿输入正式账号。' : '请核对站点地址，连接成功后会保存在本机。'))
}
function selectStation(item) {
  directory(false)
  $('origin').value = item.origin
  preview(item)
  $('connect').scrollIntoView({block:'nearest'})
}
function resetSelection() {
  directory(false)
  $('guide').textContent = binding ? '连接新站点后，将替换本机当前绑定。' : '连接成功后记住本站，下次打开直接进入。'
  $('origin').value = ''
  preview(null)
  $('saved').hidden = !binding
  const recent = $('recent')
  recent.textContent = ''
  if (binding) recent.append(el('small','','已绑定 · '+binding.name),el('span','',binding.origin))
}
function remember(item) {
  if (!item || item.origin !== origin || sample) return
  if (binding && binding.origin === item.origin && binding.name === item.name) return
  if (station.save(item)) {
    binding = item
    saveFailed = false
  } else saveFailed = true
}
$('origin').oninput = () => {
  showText('error','')
  try { preview(station.parse($('origin').value)) }
  catch (_) { preview(null) }
}
$('recent').onclick = () => selectStation(binding)
$('forget').onclick = () => { $('confirmBox').hidden = false }
$('keep').onclick = () => { $('confirmBox').hidden = true }
$('confirmForget').onclick = () => {
  if (!station.forget()) return showText('error','未能移除绑定，请重试。')
  binding = null
  resetSelection()
}
$('dismiss').onclick = () => directory(false)
$('choose').onclick = async () => {
  directory(true)
  const list = $('stationList')
  list.textContent = ''
  const origins = new Set()
  function add(item, internal) {
    let info
    try { info = station.named(item.origin,item.name) } catch (_) { return }
    if (origins.has(info.origin)) return
    origins.add(info.origin)
    const row = button('row station-row','',() => selectStation(info))
    row.type = 'button'
    if (internal && ['usb','emulator'].includes(item.id)) row.id = item.id
    const name = el('div','grow')
    name.append(el('strong','',info.name),el('small','',info.origin))
    const symbol = info.name.includes('光伏') ? 'sun' : info.name.includes('储能') ? 'battery' :
      info.name.includes('配电') ? 'cabinet' : 'servers'
    const mark = el('span','station-symbol '+(symbol==='sun'?'solar':symbol))
    mark.append(icon(symbol))
    row.append(mark,name,icon('next'))
    list.append(row)
  }
  try {
    const response = await fetch('./stations.json')
    if (!response.ok) throw new Error()
    const config = await response.json()
    if ($('directory').hidden) return
    const groups = new Map()
    const standard = [...config.stations]
    const local = debug ? config.debugStations || [] : []
    if (binding && !local.some(item=>item.origin === binding.origin)) standard.unshift(binding)
    if (standard.length) groups.set('站点',standard)
    for (const item of local) {
      const label = item.origin.startsWith('http://10.0.2.2:') ? '模拟器' : 'USB'
      if (!groups.has(label)) groups.set(label,[])
      groups.get(label).push(item)
    }
    const modes = $('stationModes')
    modes.textContent = ''
    function show(label) {
      list.textContent = ''
      origins.clear()
      for (const item of groups.get(label) || []) add(item,label !== '站点')
      if (!origins.size) list.append(el('p','empty','尚未配置服务器，请输入站点地址或扫码。'))
      for (const b of modes.children) b.setAttribute('aria-pressed',String(b.textContent === label))
    }
    modes.hidden = groups.size < 2
    for (const label of ['站点','模拟器','USB']) {
      if (!groups.has(label)) continue
      const b = button('',label,() => show(label))
      b.type = 'button'
      modes.append(b)
    }
    const current = Array.from(groups).find(([,items])=>binding && items.some(item=>item.origin===binding.origin))
    show(current ? current[0] : modes.firstChild && modes.firstChild.textContent)
  } catch (_) {
    list.append(el('p','empty','服务器清单无法读取，请手动输入地址。'))
  }
}
$('scan').onclick = $('scanImage').onclick = e => {
  showText('error','')
  try { station.scan(e.currentTarget.id === 'scanImage') }
  catch (error) { showText('error',error.message) }
}
window.onHuinengScan = (text, error) => {
  if (busy || $('entry').hidden || $('connection').hidden || $('activation').hidden) return
  if (!text && !error) return
  $('origin').value = ''
  preview(null)
  if (error) return showText('error',error)
  try { selectStation(station.parse(text)) }
  catch (invalid) { showText('error',invalid.message) }
}

function task(value) {
  busy = value
  document.querySelectorAll('#entry button:not(#cancel), #entry input').forEach(item => { item.disabled = value })
  $('entry').setAttribute('aria-busy',String(value))
}
function clear(resetNative = true) {
  window.linkMonitor.reset()
  window.tablet.reset()
  window.switchPanel.reset()
  epoch++
  clearTimeout(timer)
  clearTimeout(expiry)
  if (resetNative) station.reset()
  sample = false
  sampleHistory = null
  if (window.monitorTrend) window.monitorTrend.reset()
  closeSheet()
  loading = false
  task(false)
  session = feed = alarmFeed = null
  currentDevices = ''
  favorites = []
  alarmDevice = ''
  window.alarmStats.reset()
  resetAnalysis(true)
  $('onlyFavorites').setAttribute('aria-pressed','false')
  $('alarmSearch').value = ''
  $('search').value = $('status').value = $('level').value = $('quality').value = ''
  $('device').options.length = 1
  $('device').value = ''
  $('deviceSearch').value = ''
  for (const id of ['account','site','fresh','overview','pointList','deviceList','alarmList','notice']) $(id).textContent = ''
  $('credentials').reset()
  $('passwords').reset()
}
function entry(form = 'connection', message = '') {
  $('monitor').hidden = true
  $('entry').hidden = false
  for (const id of ['connection','credentials','passwords','enroll','reconnect']) $(id).hidden = id !== form
  $('prompt').textContent = { credentials:'账号登录', passwords:'修改初始密码', enroll:'首次启用', reconnect:'连接站点' }[form] || '绑定站点'
  if (form === 'connection') resetSelection()
  const name = chosen && chosen.name !== origin.split('//')[1] ? chosen.name+'\n' : ''
  showText('address', form === 'connection' ? '' : name+origin+(saveFailed ? '\n未能保存绑定，下次需重新连接。' : ''))
  showText('error', message)
  $('cancel').hidden = form === 'connection'
  window.scrollTo(0,0)
}
async function leave(logout = false) {
  const signed = session && session.mode === 'authenticated'
  const request = signed && logout ? station.request(origin, 'session/logout', {}) : null
  clear(!request && !sample)
  if (signed && logout) entry('credentials')
  else {
    origin = ''
    chosen = null
    saveFailed = false
    entry()
  }
  if (request) {
    const id = epoch
    const result = await request
    if (id === epoch && !busy && !session && (result.status < 200 || result.status >= 300)) showText('error', '本机已退出，服务器未确认退出。')
  }
}

async function authenticate(path, body) {
  if (busy) return
  const version = ++epoch
  task(true)
  showText('error','')
  const submit = document.querySelector('#entry form:not([hidden]) .primary')
  const label = submit.textContent
  submit.textContent = '请稍候…'
  const { status, data } = await station.request(origin,path,body)
  submit.textContent = label
  if (epoch !== version) return
  task(false)
  const valid = path === 'session' ? ['authenticated','demo','login'].includes(data.mode) : data.mode === 'authenticated'
  if (status !== 200 || !valid || (data.mode === 'authenticated' && (!data.user || typeof data.user.username !== 'string'))) {
    const message = data.error || '无法获取站点会话，请检查站点地址。'
    if (path === 'session/password' && status === 401) {
      clear()
      entry('credentials',message)
    } else showText('error',message)
    return
  }
  $('credentials').reset()
  $('passwords').reset()
  session = data
  remember(chosen)
  if (data.mode === 'login') return entry(data.canSetup ? 'enroll' : 'credentials')
  if (data.user && data.user.mustChangePassword) {
    $('changeUser').value = data.user.username || ''
    return entry('passwords')
  }
  $('entry').hidden = true
  $('monitor').hidden = false
  feed = { at:0, data:null, error:'' }
  alarmFeed = { at:0, data:null, error:'' }
  switchTab('overview')
  refresh()
}
$('connection').onsubmit = event => {
  event.preventDefault()
  try {
    const item = station.parse($('origin').value)
    chosen = candidate && candidate.origin === item.origin ? candidate : item
    origin = chosen.origin
    preview(chosen)
  }
  catch (error) { return showText('error',error.message) }
  authenticate('session')
}
$('reconnect').onsubmit = event => {
  event.preventDefault()
  authenticate('session')
}
$('example').onclick = async () => {
  if (!debug || busy) return
  const version = ++epoch
  task(true)
  try {
    const response = await fetch('./example.json')
    if (!response.ok) throw new Error()
    const data = await response.json()
    if (version !== epoch) return
    if (!Array.isArray(data.telemetry.points) || !Array.isArray(data.alarms.events)) throw new Error()
    sample = true
    sampleHistory = data.history || {}
    session = { mode:'sample' }
    origin = ''
    feed = { data:data.telemetry, at:data.telemetry.timestamp, error:'' }
    alarmFeed = { data:data.alarms, at:feed.at, error:'' }
    $('entry').hidden = true
    $('monitor').hidden = false
    $('refresh').hidden = true
    switchTab('overview')
  } catch (_) {
    showText('error','离线样例无法读取。')
  } finally {
    task(false)
  }
}
$('credentials').onsubmit = event => {
  event.preventDefault()
  const username = $('username').value.trim()
  if (!username) return showText('error','请输入账号。')
  authenticate('session/login', { username, password:$('password').value })
}
$('passwords').onsubmit = event => {
  event.preventDefault()
  const newPassword = $('newPassword').value
  if (newPassword !== $('confirmPassword').value) return showText('error','两次输入的新密码不一致。')
  authenticate('session/password', { currentPassword:$('currentPassword').value, newPassword })
}
$('cancel').onclick = $('switch').onclick = () => leave()
$('logout').onclick = () => leave(true)

function schedule() {
  clearTimeout(timer)
  const delay = Number($('interval').value)
  if (feed && !sample && !document.hidden && delay) timer = setTimeout(refresh, delay*1000)
}
async function read(target, path, key) {
  const version = epoch
  const start = performance.now()
  const { status, data } = await station.request(origin,path)
  if (version !== epoch) return
  window.linkMonitor.record(key,status === 200 && Array.isArray(data[key]),status,start)
  if (status === 401) {
    clear()
    entry('credentials','会话已过期，请重新登录。')
    return
  }
  if (status === 200 && Array.isArray(data[key])) {
    data[key] = data[key].filter(row => row && typeof row.id === 'string')
    target.at = Date.now()
    target.error = ''
    target.data = data
    if (key === 'points') favorites = station.favorites()
    if (key === 'events') data.events.sort((a,b) => b.start - a.start)
  } else {
    if (status >= 400 && status < 500) {
      target.data = null
      if (key === 'points') favorites = []
      target.at = 0
    }
    target.error = data.error || (status === 403 ? '无查看权限' : '暂时无法获取数据')
  }
  render()
}
async function refresh() {
  if (!feed || sample || loading || document.hidden) return
  const version = epoch
  loading = true
  $('refresh').disabled = true
  clearTimeout(timer)
  try {
    await Promise.all([read(feed,'telemetry','points'),read(alarmFeed,'alarms','events')])
  } finally {
    if (version === epoch) {
      loading = false
      $('refresh').disabled = false
      schedule()
    }
  }
}
$('interval').onchange = () => { schedule(); render() }
$('refresh').onanimationend = () => $('refresh').removeAttribute('data-manual')
$('refresh').onclick = () => {
  if (!loading && !matchMedia('(prefers-reduced-motion: reduce)').matches) $('refresh').setAttribute('data-manual','')
  if (tab === 'analysis' && !loading) analysisRefresh++
  refresh()
  if (window.monitorTrend && tab === 'overview' && !sample) window.monitorTrend.refresh()
}
$('stationInfo').onclick = () => switchTab('profile')
document.addEventListener('visibilitychange', () => {
  clearTimeout(timer)
  clearTimeout(expiry)
  if (!document.hidden && feed) { render(); refresh() }
})
window.addEventListener('online',refresh)

const levels = ['未知','普通','严重','紧急']
const states = { active:'未恢复', recovered:'已恢复', manual:'人工结束' }
const stateOf = a => a.end == null ? 'active' : a.closedManually ? 'manual' : 'recovered'
const reasons = {
  waiting:'等待采集', gatewayTimeout:'网关超时', clockSkew:'时钟偏差', deviceOffline:'设备离线',
  neverReported:'尚未上报', sampleExpired:'采样过期', missing:'缺少读数', requestFailed:'连接中断', unknown:'状态未知',
}
const allPoints = () => feed.data ? feed.data.points : []
const events = () => alarmFeed.data ? alarmFeed.data.events : []
const frame = () => feed.data || {}
const gateway = () => frame().delivery || {}
function channelFor(point,root) {
  const channels = root.channels || []
  return channels.find(c => c.gatewayId === point.gatewayId) ||
    (!point.gatewayId && channels.find(c => c.devices?.includes(point.id.split('.')[0]))) || root
}
function reason(point) {
  if (feed.error) return '连接中断'
  if (point.quality === 'stale' || !Number.isFinite(point.value)) return reasons[point.staleReason] || '暂无读数'
  const root = gateway()
  const link = channelFor(point,root)
  if (sample) return ''
  const now = (frame().timestamp || feed.at) + Math.max(0, Date.now() - feed.at)
  if (link.connected === false || (link.sentAt && link.staleMs && now >= link.sentAt + link.staleMs)) return '网关超时'
  if (point.time && now >= point.time + (link.freshMs || root.freshMs || 60000)) return '采样过期'
  return ''
}
function reading(point) {
  return Number.isFinite(point.value) ? point : point.lastValid || {}
}
function valueOf(point) {
  const v = reading(point).value
  return Number.isFinite(v) ? String(v) : '—'
}
function scheduleExpiry() {
  clearTimeout(expiry)
  if (!feed.data || feed.error || sample || document.hidden) return
  const link = gateway()
  const times = []
  for (const channel of [link].concat(link.channels || [])) {
    if (channel.sentAt && channel.staleMs) times.push(channel.sentAt + channel.staleMs)
  }
  for (const p of allPoints()) if (p.time) times.push(p.time + (channelFor(p,link).freshMs || link.freshMs || 60000))
  const now = (frame().timestamp || feed.at) + Date.now() - feed.at
  const next = times.reduce((min, ms) => ms > now ? Math.min(min, ms) : min, Infinity)
  if (next < Infinity) expiry = setTimeout(render, Math.min(next - now + 20, 2147483647))
}
function highlight(root, text, keyword) {
  const source = String(text || '')
  if (!keyword) { root.textContent = source; return }
  let start = 0
  const lower = source.toLowerCase()
  let index
  while ((index = lower.indexOf(keyword, start)) >= 0) {
    root.append(source.slice(start,index), el('mark','',source.slice(index,index+keyword.length)))
    start = index+keyword.length
  }
  root.append(source.slice(start))
}
function pointRow(p, keyword) {
  const row = button('point-row row','',() => openSheet('point',p.id,row))
  row.dataset.point = p.id
  const head = el('div','grow')
  const title = el('strong')
  const label = el('span')
  highlight(label, p.name || p.id, keyword)
  if (favorites.includes(p.id)) {
    const star = el('span','pinned')
    star.setAttribute('aria-label','常用')
    star.append(icon('star'))
    title.append(star)
  }
  title.append(label)
  const meta = el('small')
  highlight(meta, (p.device || '未分组') + (keyword ? ' · ' + p.id : ''),keyword)
  head.append(title,meta)
  const stale = reason(p)
  const value = el('div','value')
  value.append(el('b', stale ? 'small' : p.quality === 'alarm' ? 'warn' : '', valueOf(p)),el('span','',' '+(p.unit || '')))
  if (stale) value.append(el('small','sample',reading(p).time ? '上次值 ' + date(reading(p).time) : stale))
  else if (p.quality === 'alarm') value.append(el('small','sample','告警'))
  row.append(head,value,icon('next'))
  return row
}
function alarmRow(a, keyword) {
  const row = button('alarm-row row','',() => openSheet('alarm',a.id,row))
  row.dataset.alarm = a.id
  const head = el('div','grow')
  const message = el('strong')
  const meta = el('small')
  highlight(message, a.message, keyword)
  const ids = keyword ? [a.pointId,a.id].filter(id=>typeof id === 'string' && id.toLowerCase().includes(keyword)) : []
  highlight(meta, [a.device || '站点',...ids,date(a.start,true)].join(' · '),keyword)
  head.append(message,meta)
  const state = el('div','alarm-state')
  state.append(el('strong','level'+a.level,levels[a.level] || '未知'),el('small','',states[stateOf(a)]))
  if (!a.acknowledgedAt && !sample) meta.append(el('span','ack-pending','待确认'))
  row.append(head,state,icon('next'))
  return row
}
function list(rows, factory, empty, more = false) {
  const group = el('div','group')
  if (!rows.length) group.append(el('p','empty',empty))
  for (const row of rows.slice(0, limit)) group.append(factory(row))
  if (more && rows.length > limit) group.append(button('plain','加载更多', () => { limit+=60; render() }))
  return group
}
function title(text, target) {
  const line = el('div','section-title')
  const more = button('link','全部',() => switchTab(target,true))
  more.append(icon('next'))
  line.append(el('h3','',text),more)
  return line
}
$('onlyFavorites').onclick = () => {
  const control = $('onlyFavorites')
  control.setAttribute('aria-pressed',String(control.getAttribute('aria-pressed') !== 'true'))
  filter()
}
function pointsView() {
  const device = $('device')
  const devices = Array.from(new Set(allPoints().map(p=>p.device).filter(Boolean)))
  const key = JSON.stringify(devices)
  if (key !== currentDevices) {
    const previous = device.value
    currentDevices = key
    device.options.length = 1
    devices.forEach(name => device.add(new Option(name,name)))
    if (devices.includes(previous)) device.value = previous
  }
  const q = $('search').value.trim().toLowerCase()
  const quality = $('quality').value
  const pinned = $('onlyFavorites').getAttribute('aria-pressed') === 'true'
  const rows = allPoints().filter(p => (!device.value || p.device === device.value) &&
    (!pinned || favorites.includes(p.id)) &&
    (!quality || (quality === 'alarm' ? !reason(p) && p.quality === 'alarm' : quality === (reason(p) ? 'stale' : 'valid'))) &&
    [p.name,p.id,p.device].some(name => String(name || '').toLowerCase().includes(q)))
  const root = $('pointList')
  root.textContent = ''
  const empty = !feed.data ? '暂无测点数据' : pinned && !favorites.length ? '在测点详情中点星标，添加常用测点' : '未找到匹配的测点'
  root.append(el('p','count','共 '+rows.length+' 个测点'),list(rows,p => pointRow(p,q),empty,true))
}
function resetAlarmFilters() {
  alarmDevice = ''
  $('alarmSearch').value = $('level').value = $('status').value = ''
}
$('clearAlarmFilters').onclick = () => { resetAlarmFilters(); filter() }
function setAlarmFilters(patch) {
  if ('level' in patch) $('level').value = patch.level
  if ('status' in patch) $('status').value = patch.status
  if ('device' in patch) alarmDevice = patch.device
  limit = 60
  render()
}
function alarmsView() {
  const level = $('level').value
  const state = $('status').value
  const q = $('alarmSearch').value.trim().toLowerCase()
  $('clearAlarmFilters').hidden = !(level || state || q || alarmDevice)
  if (alarmFeed.data) {
    window.alarmStats.mount($('alarmStats'), {
      events:events(),stateOf,levels,states,level,status:state,device:alarmDevice,
      setFilter:setAlarmFilters,stale:!!alarmFeed.error,
    })
  } else window.alarmStats.reset()
  const rows = events().filter(a => (!alarmDevice || (a.device || '站点') === alarmDevice) && (!level || String(a.level) === level) && (!state || stateOf(a) === state) &&
    (!q || [a.message,a.device,a.id,a.pointId].some(value=>String(value || '').toLowerCase().includes(q))))
  const root = $('alarmList')
  root.textContent = ''
  root.append(el('p','count','共 '+rows.length+' 条记录'),list(rows,a=>alarmRow(a,q),alarmFeed.data ? '暂无符合条件的告警' : '暂无告警数据',true))
}
$('favorite').onclick = toggleFavorite
$('close').onclick = closeSheet
$('detailBack').onclick = detailBack
$('overlay').onclick = e => { if (e.target === $('overlay')) closeSheet() }
window.onHuinengAlerts = () => {
  const api = window.HuinengAlerts
  const box = $('alertOptions')
  box.hidden = !api || sample || !session || !feed
  if (box.hidden) return
  const state = JSON.parse(api.status())
  const level = $('alertLevel')
  level.value = String(state.level)
  level.disabled = !state.ready || state.pending
  $('alertSettings').hidden = !state.ready || !state.blocked
  $('previewAlert').hidden = !(state.ready && state.level && state.allowed)
  $('alertHint').textContent = !state.ready ? '等待取得告警记录' : state.pending ? '等待系统授权' :
    state.blocked ? '系统通知未开启' : !state.level ? '开启后提醒新增未恢复告警' :
    !state.scheduled ? '仅前台刷新提醒' : '后台定期检查 · 最近 '+date(state.lastCheck)
}
$('alertLevel').onchange = e => window.HuinengAlerts.configure(Number(e.target.value))
$('alertSettings').onclick = () => window.HuinengAlerts.settings()
$('previewAlert').onclick = () => window.HuinengAlerts.preview()
window.onHuinengOpenAlarms = () => {
  if (!feed || sample || !session) return
  if (selected) closeSheet()
  switchTab('alarms',true)
  refresh()
}
function localOperator() {
  return station.debug && !sample && session && session.mode === 'demo' &&
    /^http:\/\/(?:127\.0\.0\.1|localhost|10\.0\.2\.2):\d+$/.test(origin) && frame().source === 'simulation'
}
function source() {
  if (sample) return '离线样例'
  if (frame().source === 'simulation') return '网关上报'
  if (frame().source === 'ingest') return '现场采集'
  return '站点数据'
}
let analysisMode = 'power'
let analysisRefresh = 0
let comparePrimary = ''
function resetAnalysis(clearMode = false) {
  window.monitorCompare.reset()
  window.powerProfile.reset()
  window.phasePanel.reset()
  for (const id of ['powerPanel','comparePanel','phasePanel','analysisEmpty']) $(id).textContent = ''
  if (clearMode) {
    analysisMode = 'power'
    comparePrimary = ''
    analysisRefresh = 0
  }
}
function changeAnalysis(next,pointId = '') {
  if (analysisMode !== next || pointId) resetAnalysis()
  analysisMode = next
  comparePrimary = pointId
  switchTab('analysis')
}
for (const b of $('analysisModes').children) {
  b.onclick = () => { if (analysisMode !== b.dataset.mode) changeAnalysis(b.dataset.mode) }
}
function analysis() {
  const points = allPoints()
  const first = primaryPoint(points)
  const power = points.some(p => p.unit === 'kW')
  const modes = {power,compare:true,phase:window.phasePanel.available(points)}
  if (!modes[analysisMode]) {
    resetAnalysis()
    analysisMode = power ? 'power' : 'compare'
  }
  for (const b of $('analysisModes').children) {
    const key = b.dataset.mode
    if (key === 'power') b.textContent = first && /^pv\d+\./.test(first.id) ? '出力分析' :
      first && /^ess\d+\./.test(first.id) ? '充放电分析' : '负荷分析'
    b.hidden = !modes[key]
    b.setAttribute('aria-pressed',String(analysisMode === key))
    $(key+'Panel').hidden = !points.length || analysisMode !== key
  }
  $('analysisModes').hidden = !points.length
  showText('analysisEmpty',points.length ? '' : !feed.at && !feed.error ? '正在读取测点…' : '暂无可分析的测点')
  if (!points.length) {
    window.monitorCompare.reset()
    window.powerProfile.reset()
    window.phasePanel.reset()
    return
  }
  const version = epoch
  const opts = {points,origin,epoch,refresh:analysisRefresh,manual:$('interval').value === '0',
    sample:sample ? sampleHistory || {} : null,
    primary:pointById(comparePrimary) || first,
    onUnauthorized() {
      if (version !== epoch || sample) return
      clear()
      entry('credentials','会话已过期，请重新登录。')
    },
    openPoint:(id,item)=>openSheet('point',id,item),
  }
  if (analysisMode === 'phase') window.phasePanel.mount($('phasePanel'),opts)
  else if (analysisMode === 'compare') window.monitorCompare.mount($('comparePanel'),opts)
  else window.powerProfile.mount($('powerPanel'),opts)
}
function render() {
  if (!feed) return
  $('refresh').hidden = sample
  const site = frame().site || {}
  $('site').textContent = site.name || site.id || origin.replace(/^https?:\/\//,'') || '汇能智能'
  const visible = tab === 'alarms' ? alarmFeed : feed
  const issues = []
  if (saveFailed && !sample) issues.push('未能保存绑定，下次需重新连接。')
  for (const [target,label] of [[feed,'测点'],[alarmFeed,'告警']]) {
    if (target.error) issues.push(label+' · '+target.error+(target.at ? '\n缓存于 '+date(target.at,true) : ''))
  }
  const stale = allPoints().filter(p=>reason(p)).length
  if (stale && !feed.error && tab !== 'alarms') issues.push(stale+' 个测点暂无有效读数，保留上次值。')
  showText('notice',issues.join('\n'))
  const fresh = $('fresh')
  fresh.className = sample || issues.length ? 'warning' : visible.at ? 'online' : ''
  fresh.textContent = sample ? '离线样例 · 采样于 '+date(frame().timestamp,true) :
    (visible.error ? (visible.at ? '缓存数据' : '未获取数据') : source())+' · '+
    (visible.at ? date(visible.at)+' 更新' : visible.error ? '请重试' : '正在同步…')
  ;({overview,spatial:window.tablet.spatial,devices:devicesView,points:pointsView,analysis,alarms:alarmsView,profile})[tab]()
  window.tablet.update()
  if (tab === 'profile') window.onHuinengAlerts()
  if (selected) details()
  if (!sample) scheduleExpiry()
}
function switchTab(next, reset = false) {
  if (selected) closeSheet()
  if (tab === 'analysis' && next !== tab) resetAnalysis()
  tab = next
  limit = 60
  if (reset && tab === 'devices') $('deviceSearch').value = ''
  if (reset && tab === 'points') {
    $('device').value = $('search').value = $('quality').value = ''
    $('onlyFavorites').setAttribute('aria-pressed','false')
  }
  if (reset && tab === 'alarms') resetAlarmFilters()
  nav.querySelectorAll('button').forEach(b => {
    const active = b.dataset.tab === next
    $(b.dataset.tab).hidden = !active
    if (active) b.setAttribute('aria-current','page')
    else {
      b.removeAttribute('aria-current')
      $(b.dataset.tab).querySelectorAll('.point-row,.alarm-row').forEach(row=>row.remove())
    }
  })
  render()
  $('content').scrollTop = 0
}
nav.querySelectorAll('button').forEach(b => { b.onclick = () => switchTab(b.dataset.tab) })
function filter() { limit = 60; render(); $('content').scrollTop = 0 }
$('deviceSearch').oninput = $('alarmSearch').oninput = $('search').oninput = filter
$('device').onchange = $('quality').onchange = $('level').onchange = $('status').onchange = filter
window.onHuinengBack = () => {
  if (selected) detailBack()
  else if (feed && tab !== 'overview') switchTab('overview')
  else if (!feed && !$('directory').hidden) directory(false)
  else if (!feed && !$('confirmBox').hidden) $('confirmBox').hidden = true
  else if (!feed && !$('cancel').hidden) leave()
  else return false
  return true
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && window.onHuinengBack()) e.preventDefault()
})
window.tablet.start()
if (binding) {
  chosen = binding
  origin = binding.origin
  entry('reconnect')
  authenticate('session')
} else entry()
