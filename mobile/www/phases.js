'use strict'

window.phasePanel = (() => {
  const groups = [
    {kind:'current', name:'相电流', keys:['ia','ib','ic']},
    {kind:'voltage', name:'相电压', keys:['ua','ub','uc']},
    {kind:'line', name:'线电压', keys:['vab','vbc','vca'], alternate:['uab','ubc','uca']},
  ]
  const keys = new Set(['uab','ubc','uca'])
  groups.forEach(group => group.keys.forEach(key => keys.add(key)))
  const quality = [
    ['unbi','电流不平衡度'],['unbu','电压不平衡度'],
    ['thdi','电流总谐波畸变率'],['thdu','电压总谐波畸变率'],
  ]
  let root, picker, body, current, choices, layout
  const deviceId = p => p.id.slice(0,p.id.lastIndexOf('.'))
  const isPhase = p => p.id.indexOf('.') > 0 && keys.has(pointKey(p))
  const available = points => points.some(isPhase)
  const number = v => Number.isFinite(v) ? String(+v.toFixed(3)) : '—'

  // Match the web power quality report. A comparison needs simultaneous RMS magnitudes.
  function summarize(rows) {
    const first = rows[0]
    if (rows.some(p => !p || reason(p) || p.value < 0)) return {issue:'有效读数不足三相'}
    if (!first.unit || rows.some(p => p.unit !== first.unit)) return {issue:'单位不一致'}
    if (!(first.time > 0) || rows.some(p => p.time !== first.time || p.gatewayId !== first.gatewayId))
      return {issue:'非同源同步采样'}
    const mean = rows.reduce((sum,p) => sum+p.value,0)/3
    const delta = Math.max(...rows.map(p => Math.abs(p.value-mean)))
    return {mean,delta,rate:mean > 0 ? (100*delta/mean).toFixed(2)+'%' : '—'}
  }

  function rowFor(point, label, chart = false) {
    const item = button('hp-row','',() => { if (point) current.openPoint(point.id,item) })
    item.type = 'button'
    if (point) item.dataset.point = point.id
    else item.disabled = true
    item.append(el('span','hp-label',label))
    if (chart) {
      const track = el('span','hp-track')
      track.setAttribute('aria-hidden','true')
      track.append(el('span','hp-fill'),el('span','hp-mean'))
      item.append(track)
    }
    item.append(el('span','hp-value'),icon('next'))
    return item
  }

  function updateRow(item, point, max, mean) {
    const status = point ? reason(point) : '未配置'
    const unit = point && point.unit ? ' '+point.unit : ''
    item.classList.toggle('hp-stale',!!status)
    item.classList.toggle('hp-alarm',!!point && !status && point.quality === 'alarm')
    const value = item.querySelector('.hp-value')
    value.textContent = status || valueOf(point)+unit
    const fill = item.querySelector('.hp-fill')
    if (!fill) return
    fill.style.transform = 'scaleX('+(status || !max ? 0 : Math.max(0,point.value)/max)+')'
    const marker = item.querySelector('.hp-mean')
    marker.hidden = !max || mean == null
    if (!marker.hidden) marker.style.left = (mean/max*100)+'%'
  }

  function buildGroup(group, rows) {
    const card = el('section','hp-group')
    card.dataset.kind = group.kind
    const head = el('div','hp-head')
    head.append(el('h3','',group.name),el('small'))
    card.append(head)
    rows.forEach((point,i) => card.append(rowFor(point,group.keys[i].slice(1).toUpperCase(),true)))
    const stats = el('div','hp-stats')
    for (const label of ['三相均值','最大偏差','最大偏差率']) {
      const cell = el('div')
      cell.append(el('small','',label),el('b'))
      stats.append(cell)
    }
    stats.lastChild.lastChild.className = 'hp-rate'
    card.append(stats)
    body.append(card)
    return card
  }

  function updateGroup(card, rows) {
    const {mean,delta,rate,issue} = summarize(rows)
    const max = issue ? 0 : Math.max(...rows.map(p => p.value))
    card.querySelector('.hp-head small').textContent = issue || date(rows[0].time)
    card.querySelectorAll('.hp-row').forEach((item,i) => updateRow(item,rows[i],max,mean))
    const stats = card.querySelector('.hp-stats')
    stats.hidden = !!issue
    card.classList.toggle('hp-incomplete',!!issue)
    if (issue) return
    const cells = stats.querySelectorAll('b')
    const unit = ' '+rows[0].unit
    cells[0].textContent = number(mean)+unit
    cells[1].textContent = number(delta)+unit
    cells[2].textContent = rate
  }

  function render() {
    const points = current.points.filter(p => deviceId(p) === picker.value)
    const byKey = new Map(points.map(p => [pointKey(p),p]))
    const next = JSON.stringify(points.map(p => p.id))
    const rebuild = layout !== next
    if (rebuild) body.textContent = ''
    layout = next
    for (const group of groups) {
      // Do not combine the two line-voltage families into a synthetic triplet.
      const family = group.alternate && !group.keys.some(k => byKey.has(k)) ? group.alternate : group.keys
      const rows = family.map(key => byKey.get(key))
      if (!rows.some(Boolean)) continue
      const card = rebuild ? buildGroup(group,rows) : body.querySelector('[data-kind="'+group.kind+'"]')
      updateGroup(card,rows)
    }
    const measured = quality.filter(([key]) => byKey.has(key))
    if (!measured.length) return
    let card = body.querySelector('.hp-quality')
    if (rebuild) {
      card = el('section','hp-quality')
      card.append(el('h3','','电能质量'))
      measured.forEach(([key,label]) => card.append(rowFor(byKey.get(key),label)))
      body.append(card)
    }
    card.querySelectorAll('.hp-row').forEach((item,i) => updateRow(item,byKey.get(measured[i][0])))
  }

  function reset() {
    if (root) root.textContent = ''
    root = picker = body = current = choices = layout = null
  }
  function mount(host, options) {
    if (host !== root || !picker || !host.contains(picker)) {
      reset()
      root = host
      picker = el('select','hp-device')
      picker.setAttribute('aria-label','三相参数设备')
      picker.onchange = render
      body = el('div','hp-grid')
      root.append(picker,body)
    }
    current = options
    const devices = new Map(options.points.filter(isPhase).map(p => [deviceId(p),p.device || deviceId(p)]))
    const signature = JSON.stringify(Array.from(devices))
    if (choices !== signature) {
      choices = signature
      const last = picker.value
      picker.textContent = ''
      devices.forEach((name,id) => picker.add(new Option(name,id)))
      if (devices.has(last)) picker.value = last
      else if (devices.has('in1')) picker.value = 'in1'
    }
    render()
  }
  return {available,mount,reset}
})()
