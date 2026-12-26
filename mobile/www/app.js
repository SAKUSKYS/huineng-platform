'use strict'

const $ = id => document.getElementById(id)
const paths = {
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
let limit = 60
let currentDevices = ''
const nav = document.querySelector('nav')
const debug = station.debug
$('example').hidden = !debug

function directory(visible) {
  $('activation').hidden = visible
  $('directory').hidden = !visible
  if (!visible) $('stationList').textContent = ''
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
    row.append(name,icon('next'))
    list.append(row)
  }
  try {
    const response = await fetch('./stations.json')
    if (!response.ok) throw new Error()
    const config = await response.json()
    if ($('directory').hidden) return
    for (const item of config.stations) add(item,false)
    if (debug) for (const item of config.debugStations || []) add(item,true)
    if (binding) add(binding,false)
    if (!origins.size) list.append(el('p','empty','尚未配置服务器，请输入站点地址或扫码。'))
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
  epoch++
  clearTimeout(timer)
  clearTimeout(expiry)
  if (resetNative) station.reset()
  sample = false
  closeSheet()
  loading = false
  task(false)
  session = feed = alarmFeed = null
  currentDevices = ''
  $('search').value = $('status').value = $('level').value = $('quality').value = ''
  $('device').options.length = 1
  $('device').value = ''
  for (const id of ['account','site','fresh','overview','pointList','alarmList','notice']) $(id).textContent = ''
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
  const { status, data } = await station.request(origin,path)
  if (version !== epoch) return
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
    if (key === 'events') data.events.sort((a,b) => b.start - a.start)
  } else {
    if (status >= 400 && status < 500) {
      target.data = null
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
$('interval').onchange = schedule
$('refresh').onclick = refresh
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
function reason(point) {
  if (feed.error) return '连接中断'
  if (point.quality === 'stale' || !Number.isFinite(point.value)) return reasons[point.staleReason] || '暂无读数'
  const root = gateway()
  const link = (root.channels || []).find(c => c.gatewayId === point.gatewayId) || root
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
  if (!feed.data || feed.error || document.hidden) return
  const link = gateway()
  const times = []
  for (const channel of [link].concat(link.channels || [])) {
    if (channel.sentAt && channel.staleMs) times.push(channel.sentAt + channel.staleMs)
  }
  for (const p of allPoints()) if (p.time) times.push(p.time + (link.freshMs || 60000))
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
  const head = el('div','grow')
  const title = el('strong')
  highlight(title, p.name || p.id, keyword)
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
function alarmRow(a) {
  const row = button('alarm-row row','',() => openSheet('alarm',a.id,row))
  const head = el('div','grow')
  head.append(el('strong','',a.message),el('small','',(a.device || '站点')+' · '+date(a.start,true)))
  const state = el('div','alarm-state')
  state.append(el('strong','level'+a.level,levels[a.level] || '未知'),el('small','',states[stateOf(a)]))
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
function overview() {
  const root = $('overview')
  root.textContent = ''
  const points = allPoints()
  const active = events().filter(a => a.end == null)
  const count = points.filter(p => !reason(p)).length
  const summary = el('div','group summary')
  const head = el('div','line')
  head.append(el('strong','','站点概况'),el('span','',feed.data ? new Set(points.map(p=>p.device)).size+' 台设备' : ''))
  const metrics = el('div','metrics')
  function metric(label, number, cls, action) {
    const b = button('','',action)
    b.append(el('b',cls,number),label)
    metrics.append(b)
  }
  metric('全部测点',feed.data ? points.length : '—','',() => switchTab('points',true))
  metric('有效读数',feed.data ? count : '—',count < points.length ? 'warn' : '',() => {
    $('device').value = $('search').value = ''
    $('quality').value = 'valid'
    switchTab('points')
  })
  metric('未恢复告警',alarmFeed.data ? active.length : '—',active.length ? 'urgent' : '',() => {
    $('status').value = 'active'
    $('level').value = ''
    switchTab('alarms')
  })
  summary.append(head,metrics)
  if (points.length) {
    const track = el('div','track')
    const canvas = el('canvas')
    canvas.width = 640
    canvas.height = 10
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#83bbff'
    ctx.fillRect(0,0,640*count/points.length,10)
    track.append(canvas)
    summary.append(track)
  }
  root.append(summary)
  const keys = []
  for (const name of ['有功功率','线电压','电流','荷电状态','设备温度','频率']) {
    const p = points.find(item => item.name === name)
    if (p) keys.push(p)
  }
  const focus = keys.length ? keys.slice(0,4) : points.slice(0,4)
  const alarmSection = () => root.append(title('近期告警','alarms'),list(
    (active.length ? active : events()).slice(0,2),alarmRow,alarmFeed.data ? '暂无告警记录' : '暂无告警数据'))
  if (active.length) alarmSection()
  root.append(title('关键测点','points'),list(focus, p => pointRow(p,''),feed.data ? '暂无测点' : '暂无测点数据'))
  if (!active.length) alarmSection()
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
  const rows = allPoints().filter(p => (!device.value || p.device === device.value) &&
    (!quality || quality === (reason(p) ? 'stale' : 'valid')) &&
    [p.name,p.id,p.device].some(name => String(name || '').toLowerCase().includes(q)))
  const root = $('pointList')
  root.textContent = ''
  root.append(el('p','count','共 '+rows.length+' 个测点'),list(rows,p => pointRow(p,q),feed.data ? '未找到匹配的测点' : '暂无测点数据',true))
}
function alarmsView() {
  const level = $('level').value
  const state = $('status').value
  const rows = events().filter(a => (!level || String(a.level) === level) && (!state || stateOf(a) === state))
  const root = $('alarmList')
  root.textContent = ''
  root.append(el('p','count','共 '+rows.length+' 条记录'),list(rows,alarmRow,alarmFeed.data ? '暂无符合条件的告警' : '暂无告警数据',true))
}
function profile() {
  $('account').textContent = ''
  const user = session.user
  $('account').append(fields([
    ['当前账号',sample ? '离线样例' : user ? user.name || user.username : '演示访客'],
    ['当前连接',sample ? '本机样例，无网络请求' : origin],
    ['站点编号',(frame().site || {}).id],
    ['网关',gateway().gatewayId],
    ['数据来源',source()],
    ['采样时间',date(frame().timestamp,true)],
    ['上次刷新',sample ? '固定快照' : date(feed.at,true)],
  ]))
  $('interval').parentElement.hidden = sample
  $('logout').hidden = sample
  $('logout').textContent = user ? '退出登录' : '退出演示'
}
function openSheet(kind, id, row) {
  selected = { kind,id }
  returnFocus = row
  $('overlay').hidden = false
  $('sheet').scrollTop = 0
  details()
  $('close').focus()
  $('monitor').setAttribute('aria-hidden','true')
  $('monitor').inert = true
}
function closeSheet() {
  selected = null
  $('overlay').hidden = true
  $('detail').textContent = ''
  $('monitor').removeAttribute('aria-hidden')
  $('monitor').inert = false
  if (returnFocus && returnFocus.isConnected) returnFocus.focus()
  returnFocus = null
}
function details() {
  const point = selected.kind === 'point'
  const item = (point ? allPoints() : events()).find(r=>r.id === selected.id)
  if (!item) return closeSheet()
  const panel = $('detail')
  $('detailTitle').textContent = point ? '测点详情' : '告警详情'
  panel.textContent = ''
  if (sample) panel.append(el('p','warn','离线样例 · '+date(frame().timestamp,true)))
  if (point) {
    const stale = reason(item)
    const status = stale || (item.quality === 'alarm' ? '告警' : '有效')
    panel.append(el('strong','',item.name), fields([
      ['所属设备',item.device],['测点编号',item.id],['采集状态',status],
      [stale ? '上次值' : '采样值',valueOf(item)+' '+(item.unit || '')],
      ['采样时间',date(reading(item).time,true)],['网关',item.gatewayId || gateway().gatewayId],
    ]))
  } else {
    if (alarmFeed.error) panel.append(el('p','warn','缓存记录 · '+date(alarmFeed.at,true)))
    panel.append(el('strong','',item.message),fields([
      ['设备',item.device],['告警级别',levels[item.level]],['状态',states[stateOf(item)]],
      ['开始时间',date(item.start,true)],['结束时间',date(item.end,true)],
      ['确认时间',date(item.acknowledgedAt,true)],['关联测点',item.pointId],['告警编号',item.id],
    ]))
  }
}
$('close').onclick = closeSheet
$('overlay').onclick = e => { if (e.target === $('overlay')) closeSheet() }
function source() {
  if (sample) return '离线样例'
  if (frame().source === 'simulation') return '仿真数据'
  if (frame().source === 'ingest') return '现场采集'
  return session.mode === 'demo' ? '演示站' : '站点数据'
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
  ;({overview,points:pointsView,alarms:alarmsView,profile})[tab]()
  if (selected) details()
  if (!sample) scheduleExpiry()
}
function switchTab(next, reset = false) {
  tab = next
  limit = 60
  if (reset && tab === 'points') $('device').value = $('search').value = $('quality').value = ''
  if (reset && tab === 'alarms') $('level').value = $('status').value = ''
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
$('search').oninput = filter
$('device').onchange = $('quality').onchange = $('level').onchange = $('status').onchange = filter
window.onHuinengBack = () => {
  if (selected) closeSheet()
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
if (binding) {
  chosen = binding
  origin = binding.origin
  entry('reconnect')
  authenticate('session')
} else entry()
