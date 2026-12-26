'use strict'

window.alarmStats = (() => {
  let root, current, signature
  let expanded = false
  let allDevices = false

  function reset() {
    if (root) root.textContent = ''
    root = current = signature = null
    expanded = allDevices = false
  }

  function counts(events, keyOf) {
    const totals = new Map()
    for (const event of events) {
      const key = keyOf(event)
      totals.set(key, (totals.get(key) || 0) + 1)
    }
    return totals
  }

  function choice(field, key, label, count) {
    const row = button('stat-choice','',() => {
      current.setFilter({ [field]:current[field] === key ? '' : key })
    })
    row.type = 'button'
    row.dataset[field] = key
    row.setAttribute('aria-pressed', String(current[field] === key))
    row.disabled = !count && current[field] !== key
    const bar = el('progress')
    bar.setAttribute('aria-hidden','true')
    bar.max = current.events.length || 1
    bar.value = count
    row.append(el('span','',label),el('b','',count),bar)
    return row
  }

  function mount(host, options) {
    if (host !== root) reset()
    root = host
    current = options
    const { events, stateOf, states, levels, status, level, device, stale } = options
    const byStatus = counts(events,stateOf)
    const byLevel = counts(events,event => String(event.level))
    const devices = Array.from(counts(events,event => event.device || '站点'))
      .sort(([a,x],[b,y]) => y-x || a.localeCompare(b,'zh-CN'))
    // Polling and typing into the search box must not replace unchanged touch targets.
    const next = JSON.stringify([Array.from(byStatus),Array.from(byLevel),devices,status,level,device,stale])
    if (next === signature && host.firstChild) return
    signature = next
    host.textContent = ''
    const details = el('div')
    details.id = 'alarmStatsDetail'
    const toggle = button('','',() => {
      expanded = !expanded
      details.hidden = !expanded
      if (expanded && details.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        details.animate([{opacity:.25,height:'0px',overflow:'hidden'},{opacity:1,height:details.scrollHeight+'px',overflow:'hidden'}],
          {duration:240,easing:'cubic-bezier(.2,.68,.25,1)'})
      }
      toggle.setAttribute('aria-expanded',String(expanded))
    })
    toggle.id = 'alarmStatsToggle'
    toggle.type = 'button'
    toggle.setAttribute('aria-controls',details.id)
    toggle.setAttribute('aria-expanded',String(expanded))
    details.hidden = !expanded
    const scope = el('small',stale ? 'warn' : '',(stale ? '缓存 ' : '已读 ')+events.length+' 条 · 筛选前')
    toggle.append(el('strong','','告警统计'),scope,icon('next'))
    const summary = el('div','stat-grid')
    for (const key of ['active','recovered','manual']) {
      summary.append(choice('status',key,states[key],byStatus.get(key) || 0))
    }
    const severity = el('div','stat-grid')
    for (const key of ['3','2','1']) {
      severity.append(choice('level',key,levels[key],byLevel.get(key) || 0))
    }
    details.append(el('h3','','告警级别'),severity)
    if (devices.length) {
      const rows = el('div','stat-devices')
      details.append(el('h3','','设备分布'),rows)
      for (const [name,count] of devices) rows.append(choice('device',name,name,count))
      if (devices.length > 4) {
        const more = button('stat-more','',() => { allDevices = !allDevices; showDevices() })
        more.type = 'button'
        function showDevices() {
          rows.classList.toggle('limited',!allDevices)
          more.setAttribute('aria-expanded',String(allDevices))
          more.textContent = allDevices ? '收起设备' : '查看全部 '+devices.length+' 项'
        }
        showDevices()
        details.append(more)
      }
    }
    host.append(toggle,summary,details)
    if (device) {
      const clear = button('','',() => current.setFilter({device:''}))
      clear.id = 'alarmStatsClearDevice'
      clear.type = 'button'
      clear.setAttribute('aria-label','取消设备筛选 · '+device)
      clear.append(el('span','','设备 · '+device),icon('close'))
      host.append(clear)
    }
  }
  return { mount, reset }
})()
