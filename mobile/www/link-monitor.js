'use strict'

// Rolling observations of the two foreground requests, scoped to the signed-in session.
window.linkMonitor = (() => {
  const checks = {points:[],events:[]}
  const endpoints = {points:'实时测点',events:'告警记录'}
  const channels = () => {
    const source = gateway()
    return source.channels?.length ? source.channels : source.gatewayId ? [source] : []
  }
  function record(key,ok,status,start) {
    const log = checks[key]
    log.push({at:Date.now(), ok, status, ms:Math.max(0,Math.round(performance.now()-start))})
    if (log.length > 24) log.shift()
  }
  function reset() {
    for (const log of Object.values(checks)) log.length = 0
  }
  function open(id,control) {
    openSheet('connection',id || '',control)
  }
  function summary() {
    const entry = button('row lm-status','',()=>open('',entry))
    const failed = feed.error || alarmFeed.error
    const recent = Object.values(checks).map(log=>log.at(-1)).filter(Boolean)
    const lines = el('div','grow')
    lines.append(el('strong','','连接诊断'),el('small','',recent.length ? recent.map((row,i)=>
      (i===0 && checks.points.length ? '测点 ' : '告警 ')+(row.ok ? row.ms+' ms' : '请求失败')).join('  ·  ') : '等待响应'))
    entry.append(icon('pulse'),lines,el('span',failed ? 'warn':'ok',failed ? '异常':recent.length===2 ? '正常':'同步中'),icon('next'))
    return entry
  }
  function navRow(c) {
    const row = button('row gateway-entry','',()=>open(c.gatewayId,row))
    const name = el('div','grow')
    const status = connectionStatus(c)
    name.append(el('strong','',c.gatewayId || '网关'),el('small','','最后接收 '+date(c.lastReceivedAt,true)))
    row.append(icon('network'),name,el('span',status === '已连接' ? 'ok' : 'warn',status),icon('next'))
    return row
  }
  function requests(panel,key) {
    const log = checks[key]
    const last = log.at(-1)
    const section = el('div','lm-log')
    const header = el('div','line')
    header.append(el('h3','',endpoints[key]),el('span',last?.ok ? 'ok' : 'warn',
      !last ? '等待响应' : last.ok ? last.ms+' ms' : last.status ? 'HTTP '+last.status : '请求失败'))
    section.append(header)
    if (last) {
      const meter = el('div','lm-strip')
      const passed = log.filter(r=>r.ok).length
      meter.setAttribute('aria-label',endpoints[key]+'最近 '+log.length+' 次请求，成功 '+passed+' 次')
      for (const row of log) {
        const cell = el('i',row.ok ? 'lm-pass':'lm-fault')
        cell.title = date(row.at)+' · '+(row.ok ? row.ms+' ms':'失败')
        meter.append(cell)
      }
      for (let i=log.length;i<24;i++) meter.append(el('i'))
      const foot = el('div','line')
      foot.append(el('small','','成功 '+passed+' / '+log.length),el('small','','最近请求 '+date(last.at)))
      section.append(meter,foot)
      const lastFault = log.slice().reverse().find(r=>!r.ok)
      if (lastFault) section.append(el('small','lm-failure','最近失败 '+date(lastFault.at)+' · '+
        (lastFault.status===200 ? '响应格式异常' : lastFault.status ? 'HTTP '+lastFault.status : '连接失败')))
    }
    panel.append(section)
  }
  const seconds = value => Number.isFinite(value) && value>0 ? value/1000+' 秒':'—'
  function gatewayDetail(root,c) {
    const status = connectionStatus(c)
    const header = el('div','lm-node')
    header.append(icon('network'),el('strong','',c.gatewayId),el('span',status==='已连接'?'ok':'warn',status))
    root.append(header)
    const only = channels().length===1
    const points = allPoints().filter(p=>p.gatewayId ? p.gatewayId===c.gatewayId :
      only || c.devices?.includes(p.id.split('.')[0]))
    const good = points.filter(p=>!reason(p)).length
    const times = el('div','lm-clock')
    for (const [label,time] of [['网关发送',c.sentAt],['站点接收',c.lastReceivedAt]]) {
      const item = el('div')
      item.append(el('small','',label),el('strong','',date(time)),el('small','',date(time,true).split(' ')[0]))
      times.append(item)
    }
    root.append(times)
    if (feed.error) root.append(el('small','lm-failure','缓存于 '+date(feed.at,true)))
    root.append(fields([
      ['上报周期',seconds(c.intervalMs)],['超时判定',seconds(c.staleMs)],
      ['有效期',seconds(c.freshMs || gateway().freshMs)],
      ['已收帧数',Number.isInteger(c.frames)?c.frames.toLocaleString('zh-CN'):'—'],
      ['首次采样',date(c.firstSampleAt,true)],
    ]))
    const devices = new Map()
    for (const p of points) {
      if (!p.device) continue
      if (!devices.has(p.device)) devices.set(p.device,[])
      devices.get(p.device).push(p)
    }
    const head = el('div','section-title')
    head.append(el('h3','','关联设备 · '+devices.size),el('small','',good+' / '+points.length+' 有效测点'))
    root.append(head)
    for (const [name,rows] of devices) {
      const state = statusFor(rows)
      const action = button('row lm-device','',()=>openSheet('device',name,action))
      action.append(el('strong','grow',name),el('span',state.cls,state.count+' / '+rows.length),icon('next'))
      root.append(action)
    }
  }
  function render(panel) {
    const links = channels()
    const ids = new Set(links.map(c=>c.gatewayId))
    if (selected.id && !ids.has(selected.id)) selected.id=''
    const frag = document.createDocumentFragment()
    if (links.length) {
      const chooser = el('select','lm-select')
      chooser.setAttribute('aria-label','诊断对象')
      if (!sample) chooser.add(new Option('客户端 · 站点接口',''))
      for (const c of links) chooser.add(new Option('网关 · '+c.gatewayId,c.gatewayId))
      chooser.value = selected.id || (sample ? links[0].gatewayId : '')
      chooser.onchange = () => { selected.id=chooser.value; $('sheet').scrollTop=0; details() }
      if (chooser.length>1) frag.append(chooser)
    }
    const current = links.find(c=>c.gatewayId===selected.id) || (sample && links[0])
    if (current) gatewayDetail(frag,current)
    else if (!sample) {
      const head = el('div','lm-node')
      head.append(icon('servers'),el('strong','',frame().site?.name || '站点接口'),
        el('small','',origin.startsWith('https:')?'HTTPS':'HTTP'))
      frag.append(head)
      requests(frag,'points')
      requests(frag,'events')
      frag.append(fields([['客户端刷新',$('interval').value==='0' ? '手动' : $('interval').value+' 秒'],
        ['测点更新',date(feed.at,true)],['告警更新',date(alarmFeed.at,true)],['站点版本',frame().site?.release]]))
      const refreshButton = button('lm-refresh','',()=>$('refresh').click())
      refreshButton.append(icon('refresh'),'立即刷新')
      frag.append(refreshButton)
    }
    panel.replaceChildren(frag)
  }
  return {record,reset,summary,navRow,render,open}
})()
