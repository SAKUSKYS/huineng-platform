'use strict'

// Keep each chart host connected across polls so a selected range and touch inspection survive.
function mountTrend(host, point, key) {
  if (!point || !window.monitorTrend) {
    host.hidden = true
    host.textContent = ''
    return
  }
  host.hidden = false
  const version = epoch
  window.monitorTrend.mount(host, {
    point, sample:sample ? sampleHistory || {} : null, origin, epoch, key,
    manual:$('interval').value === '0',
    onUnauthorized() {
      if (version !== epoch || sample) return
      clear()
      entry('credentials','会话已过期，请重新登录。')
    },
  })
}

function block(id, cls) {
  const node = el('div',cls)
  node.id = id
  return node
}
function pointValue(p, className) {
  const value = el('span',className)
  const stale = reason(p)
  if (stale || p.quality === 'alarm') value.classList.add('warn')
  value.append(el('b','',valueOf(p)),el('small','',p.unit))
  if (stale) value.append(el('em','',reading(p).time ? '上次值 '+date(reading(p).time) : stale))
  else if (p.quality === 'alarm') value.append(el('em','','告警'))
  return value
}
function pointAction(p, cls) {
  const item = button(cls,'',() => openSheet('point',p.id,item))
  item.dataset.point = p.id
  return item
}
function primaryPoint(rows) {
  for (const id of ['in1.p','pv1.p','ess1.p']) {
    const point = rows.find(p => p.id === id)
    if (point) return point
  }
  return rows.find(p => p.name === '有功功率') ||
    rows.find(p => p.unit === 'kW') || rows.find(p => p.unit) || rows[0]
}
function pointById(id) {
  return allPoints().find(p => p.id === id)
}
function pointKey(p) {
  return p.id.slice(p.id.lastIndexOf('.')+1)
}
function deviceRows() {
  const groups = new Map()
  for (const p of allPoints()) {
    if (!p.device) continue
    if (!groups.has(p.device)) groups.set(p.device,[])
    groups.get(p.device).push(p)
  }
  return groups
}
function relatedAlarms(device, points) {
  const ids = new Set(points.map(p=>p.id))
  return events().filter(a => a.pointId ? ids.has(a.pointId) : a.device === device)
}
function keyReadings(point) {
  const rows = allPoints().filter(p => p.device === point.device && p.id !== point.id)
  const byKey = new Map(rows.map(p=>[pointKey(p),p]))
  const keys = byKey.has('soc') ? ['soc','soh','udc','tmax'] :
    byKey.has('irr') ? ['irr','pdc','eff','panel'] : ['u','i','pf','f']
  const chosen = keys.map(key=>byKey.get(key)).filter(Boolean)
  for (const row of rows) {
    if (chosen.length === 4) break
    if (row.unit && !chosen.includes(row)) chosen.push(row)
  }
  return chosen
}
function populatePower(point) {
  const hero = $('powerHero')
  if (!point) {
    hero.hidden = true
    hero.textContent = ''
    return
  }
  hero.hidden = false
  if (!$('overviewTrend')) {
    hero.append(block('stationArt'),block('meter'),block('overviewTrend'),block('keyReadings'))
  }
  const meter = $('meter')
  const main = pointAction(point,'main-reading')
  main.id = 'mainReading'
  const label = el('span','meter-name')
  label.append(el('span','',point.device || point.name),icon('next'))
  window.stationHome.illustrate(point,label)
  main.append(label,pointValue(point,'meter-value'))
  main.setAttribute('aria-label',(point.device || '')+' '+point.name+' '+main.lastChild.textContent)
  meter.textContent = ''
  meter.append(main)
  const values = $('keyReadings')
  values.textContent = ''
  const labels = { soc:'荷电状态', soh:'健康度', tmax:'最高温度',irr:'辐照度',panel:'组件温度' }
  for (const p of keyReadings(point)) {
    const item = pointAction(p,'key-reading')
    item.append(el('span','',labels[pointKey(p)] || p.name),pointValue(p,'key-value'))
    values.append(item)
  }
  mountTrend($('overviewTrend'),point,'overview')
}
function bars(titleText, rows, phase) {
  const root = $('ranking')
  if (!$('flowToggle')) root.append(title(titleText, phase ? 'points' : 'devices'))
  const group = el('div',phase ? 'group bar-list phases' : 'group bar-list')
  const max = rows.reduce((v,p)=>reason(p) ? v : Math.max(v,Math.abs(p.value)),0)
  for (const p of rows) {
    const row = phase || !p.device ? pointAction(p,'rank-row') :
      button('rank-row','',() => openSheet('device',p.device,row))
    row.dataset.point = p.id
    const name = phase ? pointKey(p).slice(-1).toUpperCase()+' 相' : p.device || p.name
    const meter = el('progress','amplitude')
    meter.max = max || 1
    meter.value = reason(p) ? 0 : Math.abs(p.value)
    meter.setAttribute('aria-hidden','true')
    row.append(el('span','rank-name',name),meter,pointValue(p,'rank-value'),icon('next'))
    group.append(row)
  }
  root.append(group)
}
function populateRank(points, main) {
  const root = $('ranking')
  root.textContent = ''
  if (!main) return
  // Never mix incoming or transformer readings with downstream circuits.
  const circuits = points.filter(p => /^out\d+\.p$/.test(p.id) && p.unit === 'kW' && p.device)
  const solar = points.filter(p => /^pv\d+\.p$/.test(p.id) && p.unit === 'kW' && p.device)
  const group = circuits.length > 1 ? circuits : solar
  if ($('flowToggle')) {
    const solarMode = /^pv\d+\./.test(main.id)
    const list = solarMode ? solar : circuits
    list.sort((a,b)=>Number(!!reason(a))-Number(!!reason(b)) || b.value-a.value)
    bars('',list,false)
    return
  }
  if (group.length > 1) {
    group.sort((a,b) => Number(!!reason(a))-Number(!!reason(b)) || b.value-a.value)
    bars(group === solar ? '逆变器功率' : '支路功率排行',group.slice(0,5),false)
    return
  }
  const phases = ['ia','ib','ic'].map(k => points.find(p=>p.device===main.device && pointKey(p)===k && p.unit === 'A'))
  if (phases.every(Boolean)) bars('三相电流',phases,true)
}
function populateFavorites() {
  const root = $('favoriteList')
  const rows = favorites.map(pointById).filter(Boolean)
  root.hidden = !rows.length
  root.textContent = ''
  if (!rows.length) return
  const head = el('div','section-title')
  const more = button('link','全部',() => {
    $('device').value = $('search').value = $('quality').value = ''
    $('onlyFavorites').setAttribute('aria-pressed','true')
    switchTab('points')
  })
  more.append(icon('next'))
  head.append(el('h3','','常用测点'),more)
  const grid = el('div','pinned-grid')
  for (const p of rows.slice(0,4)) {
    const cell = pointAction(p,'pinned-reading')
    cell.append(el('small','',p.device),el('strong','',p.name || p.id),pointValue(p,'key-value'))
    grid.append(cell)
  }
  root.append(head,grid)
}
function overview() {
  const root = $('overview')
  if (!$('powerHero')) root.append(block('shortcuts'),block('powerHero','group'),block('flowPanel'),block('ranking'),block('favoriteList'),block('alarmPreview'),block('gatewayHealth'))
  const points = allPoints()
  const devices = deviceRows()
  const main = primaryPoint(points)
  const active = events().filter(a=>a.end==null)
  populatePower(main)
  window.stationHome.health(points,devices,active)
  window.stationHome.update(points,main)
  populateFavorites()
  populateRank(points,main)
  window.stationHome.gatewayHealth()
  const recent = $('alarmPreview')
  recent.textContent = ''
  recent.append(title(active.length ? '未恢复告警' : '近期告警','alarms'),
    list((active.length ? active : events()).slice(0,3),alarmRow,alarmFeed.data ? '暂无告警记录' : '暂无告警数据'))
  root.classList.toggle('has-alerts',!!active.length)
}

function statusFor(rows) {
  const valid = rows.filter(p=>!reason(p))
  const issue = valid.some(p=>p.quality === 'alarm')
  return {
    count:valid.length,
    label:!valid.length ? '无有效读数' : valid.length<rows.length ? '部分失效' : issue ? '测点告警' : '采集正常',
    cls:valid.length<rows.length ? 'warn' : issue ? 'urgent' : 'ok',
  }
}
function deviceIcon(rows) {
  const symbol = rows.some(p=>pointKey(p)==='soc') ? 'battery' : rows.some(p=>pointKey(p)==='irr') ? 'sun' :
    rows.some(p=>/^out\d+\./.test(p.id)) ? 'circuit' : 'cabinet'
  const mark = el('span','device-icon')
  mark.append(icon(symbol))
  return mark
}
function groupRow([name,rows]) {
  const row = button('row device-row','',() => openSheet('device',name,row))
  row.dataset.device = name
  const state = statusFor(rows)
  const head = el('div','grow')
  const label = el('strong')
  highlight(label,name,$('deviceSearch').value.trim().toLowerCase())
  const subtitle = el('small')
  subtitle.append(el('span',state.cls,state.label),' · '+state.count+'/'+rows.length+' 有效')
  head.append(label,subtitle)
  const point = primaryPoint(rows)
  row.append(deviceIcon(rows),head)
  if (point) row.append(pointValue(point,'device-value'))
  row.append(icon('next'))
  return row
}
function devicesView() {
  const devices = deviceRows()
  const term = $('deviceSearch').value.toLowerCase().trim()
  const rows = Array.from(devices.entries()).filter(([name,items]) =>
    name.toLowerCase().includes(term) || items.some(p=>String(p.gatewayId || gateway().gatewayId || '').toLowerCase().includes(term)))
  const root = $('deviceList')
  root.textContent = ''
  const complete = rows.filter(([,items])=>items.every(p=>!reason(p))).length
  root.append(el('p','count',rows.length+' 台设备 · '+complete+' 台读数完整'),list(rows,groupRow,feed.data ? '未找到匹配的设备' : '暂无设备数据',true))
}

let sheetHistory = []
function openSheet(kind,id,row) {
  window.switchPanel.detach()
  if (selected && window.tablet.docked() && row && $('monitor').contains(row)) {
    sheetHistory = []
    selected = null
  }
  if (selected) {
    selected.scroll = $('sheet').scrollTop
    sheetHistory.push(selected)
    if (sheetHistory.length > 10) sheetHistory.shift()
  } else returnFocus = row
  selected = { kind, id, scroll:0 }
  $('overlay').hidden = false
  $('detail').textContent = ''
  details()
  $('close').focus()
  $('sheet').scrollTop = 0
  window.tablet.layoutSheet()
}
function closeSheet() {
  window.switchPanel.detach()
  selected = null
  sheetHistory = []
  $('overlay').hidden = true
  window.tablet.layoutSheet()
  $('detail').textContent = ''
  $('monitor').removeAttribute('aria-hidden')
  $('monitor').inert = false
  if (returnFocus && returnFocus.isConnected) returnFocus.focus({preventScroll:true})
  returnFocus = null
}
function detailBack() {
  window.switchPanel.detach()
  if (!sheetHistory.length) return closeSheet()
  selected = sheetHistory.pop()
  $('detail').textContent = ''
  details()
  if (selected) $('sheet').scrollTop = selected.scroll
}
function relation(id,label,action) {
  const link = button('relation','',action)
  link.id = id
  link.append(el('span','',label),icon('next'))
  return link
}
function deviceLink(name) {
  return relation('relatedDevice','查看设备 · '+name,() => openSheet('device',name))
}
function detailDevice(panel,name) {
  const rows = deviceRows().get(name)
  if (!rows) return detailBack()
  const state = statusFor(rows)
  const related = relatedAlarms(name,rows)
  const head = el('div','device-head')
  const headline = el('div')
  headline.append(el('h3','',name),el('span',state.cls,state.label+' · '+state.count+'/'+rows.length+' 有效'))
  head.append(deviceIcon(rows),headline)
  const point = primaryPoint(rows)
  panel.textContent = ''
  panel.append(head)
  const gateways = new Set(rows.map(p=>p.gatewayId || gateway().gatewayId).filter(Boolean))
  const info = []
  if (gateways.size) info.push(['网关',Array.from(gateways).join('、')])
  const times = rows.map(p=>reading(p).time).filter(t=>Number.isFinite(t))
  if (times.length) info.push(['最近采样',date(times.reduce((a,b)=>Math.max(a,b)),true)])
  panel.append(fields(info))
  window.tablet.deviceLink(panel,rows)
  window.switchPanel.link(panel,rows)
  const tabs = el('div','device-tabs')
  const showAlarms = selected.mode === 'alarms'
  for (const [label,mode] of [['测点 '+rows.length,'points'],['告警 '+(alarmFeed.data ? related.length : '—'),'alarms']]) {
    const b = button('',label,() => { selected.mode=mode; details() })
    b.setAttribute('aria-pressed', String(showAlarms === (mode === 'alarms')))
    tabs.append(b)
  }
  panel.append(tabs)
  if (showAlarms) {
    if (alarmFeed.error) panel.append(el('p','warn',alarmFeed.at ? '缓存记录 · '+date(alarmFeed.at,true) : alarmFeed.error))
    panel.append(list(related,alarmRow,alarmFeed.data ? '该设备暂无告警记录' : '暂无告警数据'))
  } else {
    const ordered = [point].concat(rows.filter(p=>p!==point))
    const subset = ordered.slice(0,30)
    panel.append(list(subset,p=>pointRow(p,''),'暂无测点'))
    if (rows.length > subset.length) {
      const more = button('plain','查看更多测点',() => {
        closeSheet()
        switchTab('points',true)
        $('device').value = name
        filter()
      })
      panel.append(more)
    }
  }
}
function detailPoint(panel,p) {
  if (!$('detailTrend')) panel.append(block('pointHeading'),block('detailTrend'),block('pointFields'))
  const summary = $('pointHeading')
  const info = $('pointFields')
  summary.textContent = info.textContent = ''
  const state = reason(p) || (p.quality==='alarm' ? '告警' : '有效')
  summary.append(el('h3','',p.device || p.name),pointValue(p,'meter-value'))
  info.append(fields([
    ['测点名称',p.name],['测点编号',p.id],['采集状态',state],
    ['采样时间',date(reading(p).time,true)],['网关',p.gatewayId || gateway().gatewayId],
  ]))
  if (!p.id.endsWith('.s') && allPoints().some(other => other.id !== p.id && !other.id.endsWith('.s') && other.unit === p.unit)) {
    info.append(relation('comparePoint','曲线对比',() => {
      closeSheet()
      changeAnalysis('compare',p.id)
    }))
  }
  window.switchPanel.link(info,[p])
  if (p.device) info.append(deviceLink(p.device))
  const alarms = events().filter(a=>a.pointId===p.id)
  if (alarms.length) info.append(el('h3','related-title','相关告警'),list(alarms,alarmRow,''))
  mountTrend($('detailTrend'),p,'detail')
}
function detailAlarm(panel,a) {
  // Keep the editor mounted while telemetry and status rows are refreshed.
  if (!$('alarmFacts')) panel.append(block('alarmFacts'),block('alarmLog'))
  window.alarmLog.mount($('alarmLog'),a)
  panel = $('alarmFacts')
  panel.textContent = ''
  if (alarmFeed.error) panel.append(el('p','warn','缓存记录 · '+date(alarmFeed.at,true)))
  panel.append(el('strong','',a.message),fields([
    ['设备',a.device],['告警级别',levels[a.level]],['状态',states[stateOf(a)]],
    ['开始时间',date(a.start,true)],['结束时间',date(a.end,true)],
    ['确认时间',date(a.acknowledgedAt,true)],['关联测点',a.pointId],['告警编号',a.id],
  ]))
  const point = a.pointId && pointById(a.pointId)
  const device = point && point.device || a.device
  if (point) panel.append(relation('relatedPoint','查看测点 · '+point.name,() => openSheet('point',point.id)))
  if (device && deviceRows().has(device)) panel.append(deviceLink(device))
  else if (allPoints().length && !point) {
    panel.append(relation('allDevices','查看全站设备',() => { closeSheet(); switchTab('devices',true) }))
  }
}
function toggleFavorite() {
  if (!selected || selected.kind !== 'point' || !pointById(selected.id)) return
  const id = selected.id
  const next = favorites.includes(id) ? favorites.filter(item=>item!==id) : [id,...favorites]
  if (next.length > 8) return showText('favoriteError','已达 8 个常用测点，请先移除一项。')
  if (!sample && !station.setFavorites(next)) return showText('favoriteError','保存失败，请刷新本站后重试。')
  favorites = next
  showText('favoriteError','')
  render()
}
function details() {
  const root = $('detail')
  if (selected.kind === 'switch') return window.switchPanel.mount(root,selected.id)
  const y = $('sheet').scrollTop
  $('detailBack').hidden = sheetHistory.length === 0
  $('favorite').hidden = selected.kind !== 'point'
  if (!$('detailInfo')) showText('favoriteError','')
  if (selected.kind === 'point') {
    const pinned = favorites.includes(selected.id)
    $('favorite').setAttribute('aria-pressed',String(pinned))
    $('favoriteLabel').textContent = pinned ? '已加常用' : '加为常用'
  }
  $('detailTitle').textContent = {point:'测点详情',alarm:'告警详情',device:'设备详情'}[selected.kind]
  if (!$('detailInfo')) {
    if (sample) root.append(el('p','sample-note','离线样例 · '+date(frame().timestamp,true)))
    root.append(block('detailInfo'))
  }
  const panel = $('detailInfo')
  if (selected.kind === 'device') {
    detailDevice(panel,selected.id)
    if (selected && selected.kind === 'device') $('sheet').scrollTop = y
    return
  }
  const point = selected.kind === 'point'
  const item = (point ? allPoints() : events()).find(row=>row.id === selected.id)
  if (!item) return detailBack()
  if (point) detailPoint(panel,item)
  else detailAlarm(panel,item)
  $('sheet').scrollTop = y
}
function connectionStatus(channel) {
  if (feed.error) return '连接中断'
  const now = (frame().timestamp || feed.at) + (sample ? 0 : Date.now()-feed.at)
  const expired = channel.sentAt && channel.staleMs && now >= channel.sentAt+channel.staleMs
  if (channel.connected === false || expired) return '已断开'
  return channel.connected ? '已连接' : '状态未知'
}
function profile() {
  const root = $('account')
  root.textContent = ''
  const user = session.user
  const head = el('div','device-head')
  const name = el('div')
  name.append(el('h3','',sample ? '离线样例' : user ? user.name || user.username : '访客'),
    el('small','',sample ? '本机快照' : user ? user.username : localOperator() ? '本站运维' : '只读访问'))
  head.append(icon('user'),name)
  const group = el('div','group account')
  group.append(head,fields([
    ['当前连接',sample ? '未连接站点' : origin],['站点编号',(frame().site || {}).id],['数据来源',source()],
    ['采样时间',date(frame().timestamp,true)],['上次刷新',sample ? '固定快照' : date(feed.at,true)],
  ]))
  root.append(group)
  const link = gateway()
  if (link.gatewayId || (link.channels && link.channels.length)) {
    const channels = link.channels && link.channels.length ? link.channels : [link]
    const header = el('div','section-title')
    header.append(el('h3','',sample ? '采样时网关状态' : '网关状态'),el('small','',channels.length+' 个通道'))
    root.append(header)
    const block = el('div','group connections')
    for (const c of channels) {
      const row = el('div','row')
      const left = el('div','grow')
      const status = connectionStatus(c)
      left.append(el('strong','',c.gatewayId || '网关'),el('small','','最后接收 '+date(c.lastReceivedAt,true)))
      row.append(left,el('span',status==='已连接' ? 'ok' : 'warn',status))
      block.append(row)
    }
    root.append(block)
  }
  $('interval').parentElement.parentElement.hidden = sample
  $('logout').hidden = sample
  $('logout').textContent = user ? '退出登录' : '断开连接'
}
