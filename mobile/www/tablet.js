'use strict'

// One canvas follows the user between overview and the full instrument view.
window.tablet = (() => {
  let wide, large, chosenId = null, scene, deck, importer, generation = 0, groups = new Map()
  const docked = () => !!(wide && ['points','alarms','devices'].includes(tab) && selected && selected.kind !== 'switch')
  const isModel = id => /^(in1|out[1-4]|hv-(in|spare|t1|pt)|pv\d+|ess\d+)$/.test(id)
  function layoutSheet() {
    const split = docked()
    const modal = !!selected && !split
    document.body.classList.toggle('docked',split)
    $('sheet').setAttribute('aria-modal',String(modal))
    $('monitor').inert = modal
    if (modal) $('monitor').setAttribute('aria-hidden','true')
    else $('monitor').removeAttribute('aria-hidden')
    highlightSelection()
  }
  function highlightSelection() {
    const found = docked() && (sheetHistory[0] || selected)
    document.querySelectorAll('#content .row.current').forEach(r=>r.classList.remove('current'))
    if (found) {
      const match = Array.from($(tab).querySelectorAll('.row')).find(r=>r.dataset[found.kind] === found.id)
      if (match) match.classList.add('current')
    }
  }
  function resize() {
    const was = large
    // Width and the smaller physical screen axis distinguish a phone on its side from a tablet.
    large = innerWidth >= 600 && Math.min(screen.width,screen.height) >= 600
    wide = large && innerWidth >= 960
    document.body.classList.toggle('tablet',large)
    document.body.classList.toggle('wide',wide)
    document.querySelector('[data-tab="spatial"]').hidden = !large
    if (!large && tab === 'spatial' && feed) switchTab('overview')
    layoutSheet()
    if (was !== large && feed) render()
  }
  function start() {
    resize()
    window.addEventListener('resize',resize)
    window.addEventListener('orientationchange',resize)
  }
  function reset() {
    generation++
    scene?.dispose()
    scene = null
    deck?.remove()
    deck = null
    chosenId = null
    groups.clear()
    $('modelInspector').textContent = ''
  }
  function load() {
    if (window.HuinengTwin) return Promise.resolve(window.HuinengTwin)
    if (!importer) importer = new Promise((resolve,reject) => {
      const entry = el('script')
      entry.src = 'tablet-twin.js'
      entry.onload = () => window.HuinengTwin ? resolve(window.HuinengTwin) : reject()
      entry.onerror = () => { importer = null; entry.remove(); reject() }
      document.head.append(entry)
    })
    return importer
  }
  function tool(label,symbol,fn) {
    const b = button('tw-tool','',fn)
    b.setAttribute('aria-label',label)
    b.title = label
    b.append(icon(symbol))
    return b
  }
  function choose(id,animate = true) {
    chosenId = groups.has(id) ? id : null
    if (animate) scene?.select(chosenId)
    if (deck) paintData()
  }
  function deviceLink(panel,rows) {
    if (!large) return
    const id = rows[0]?.id.split('.')[0]
    if (id && isModel(id)) panel.append(relation('viewInTwin','三维定位',() => {
      chosenId = id
      switchTab('spatial')
      choose(id)
    }))
  }
  function createDeck() {
    deck = block('twinDeck')
    const top = el('div','tw-top')
    const home = button('tw-home','',()=>choose(null))
    home.append(icon('cube'),el('strong','','三维看板'))
    const focus = block('twFocus')
    top.append(home,focus,tool('回到全景','refresh',()=>choose(null)),
      tool('缩小','minus',()=>scene?.zoom(.8)),tool('放大','plus',()=>scene?.zoom(1.25)),
      tool('展开三维看板','expand',()=>switchTab('spatial')))
    const stage = block('twinStage')
    const wait = block('twWait')
    wait.textContent = '正在载入设备模型…'
    stage.append(wait)
    const strip = block('twDevices')
    deck.append(top,stage,strip)
    const token = ++generation
    load().then(engine => {
      if (generation !== token || !stage.isConnected) return
      scene = engine.create(stage,id=>choose(id,false))
      scene.update(modelPoints())
      if (chosenId) scene.select(chosenId)
      wait.hidden = true
    }).catch(() => {
      if (generation !== token) return
      scene?.dispose()
      scene = null
      wait.textContent = '三维视图未能加载'
      wait.append(button('link','重新载入',()=>{ reset(); render() }))
    })
  }
  const modelPoints = () => allPoints().map(p=>reason(p) ?
    {...p,quality:'stale',value:null} : p)
  function paintData() {
    const rows = groups.get(chosenId) || []
    const strip = $('twDevices')
    const title = $('twFocus')
    title.textContent = rows[0]?.device || (groups.size+' 台设备')
    const keys = Array.from(groups.keys())
    const signature = keys.join(',')
    if (strip.dataset.ids !== signature) {
      strip.textContent = ''
      strip.dataset.ids = signature
      for (const id of keys) {
        const chip = button('tw-device','',()=>choose(id === chosenId ? null : id))
        chip.dataset.id = id
        strip.append(chip)
      }
    }
    for (const chip of strip.children) {
      const id = chip.dataset.id
      const points = groups.get(id)
      const p = primaryPoint(points)
      if (chip.getAttribute('aria-pressed') !== String(chosenId === id)) {
        chip.setAttribute('aria-pressed',String(chosenId === id))
        if (chosenId === id) strip.scrollLeft = chip.offsetLeft - (strip.clientWidth-chip.offsetWidth)/2
      }
      chip.replaceChildren(el('small','',p.device || id),pointValue(p,'tw-value'))
    }
    if (tab !== 'spatial') return
    const aside = $('modelInspector')
    const scroll = aside.dataset.focus === chosenId ? aside.scrollTop : 0
    aside.dataset.focus = chosenId || ''
    const points = rows.length ? rows : allPoints()
    const primary = primaryPoint(points)
    const alarms = rows.length ? relatedAlarms(rows[0].device,rows) : events()
    const state = statusFor(points)
    const head = el('div','tw-caption')
    head.append(el('h3','',rows[0]?.device || '全站监测'),el('small',state.cls,state.label))
    const info = el('div','tw-details')
    if (primary) {
      const action = pointAction(primary,'tw-primary')
      action.append(el('span','',primary.name),pointValue(primary,'meter-value'),icon('next'))
      info.append(action)
    }
    if (rows.length) {
      if (rows[0].device) info.append(deviceLinkButton(rows[0].device))
      window.switchPanel.link(info,rows)
    }
    const recent = el('div','tw-recent')
    const active = alarms.filter(a=>a.end == null)
    recent.append(el('h3','','未恢复告警 · '+active.length))
    for (const alarm of active.slice(0,4)) recent.append(alarmRow(alarm))
    const readings = el('div','tw-readings')
    readings.append(el('h3','','实时测点 · '+points.length))
    const visible = rows.length ? rows : Array.from(groups.values()).map(primaryPoint)
    for (const p of visible) readings.append(pointRow(p,''))
    aside.replaceChildren(head,info,recent,readings)
    aside.scrollTop = scroll
  }
  function deviceLinkButton(device) {
    return relation('twDeviceInfo','设备详情',()=>openSheet('device',device))
  }
  function spatial() {
    if (!allPoints().length) $('modelInspector').textContent = feed.error || '等待站点数据'
  }
  function update() {
    highlightSelection()
    if (!large || !['overview','spatial'].includes(tab)) {
      if (deck) reset()
      return
    }
    groups.clear()
    for (const point of allPoints()) {
      const id = point.id.split('.')[0]
      if (!isModel(id)) continue
      if (!groups.has(id)) groups.set(id,[])
      groups.get(id).push(point)
    }
    if (!groups.size) {
      if (deck) reset()
      if (tab === 'spatial') $('modelInspector').textContent = feed.error || '暂无匹配的设备模型'
      return
    }
    if (!groups.has(chosenId)) chosenId = null
    if (!deck) createDeck()
    const parent = tab === 'overview' ? $('overview') : $('modelDock')
    if (deck.parentNode !== parent) parent.append(deck)
    try { scene?.update(modelPoints()) }
    catch (_) {
      scene?.dispose()
      scene = null
      $('twWait').hidden = false
      $('twWait').textContent = '当前模型规模超出设备限制'
    }
    paintData()
  }
  return {start,reset,update,layoutSheet,docked,deviceLink,spatial}
})()
