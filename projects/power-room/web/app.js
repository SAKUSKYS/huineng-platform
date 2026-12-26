import { alarmList, cabinets, catalog, date, get, points, snapshot } from './model.js'
import { historySeries, plot, ranges, stats } from './chart.js'
import {
  alarms, cabinetStats, cabinetTable, directory, drawing, drawingHead, enabled, icon,
  issues, names, pointTable, sampleTable, shell, totals, strip, switchSummary
} from './views.js'

const $ = selector => document.querySelector(selector)
const dialog = $('dialog')
dialog.addEventListener('close',()=>{ if (!dialog.open) dialog.replaceChildren() })
const main = $('main')
let home, page, filters, sessionKey, checking=false
const overview=()=>page==='overview'||page==='display'
const access = {overview:'monitor.view',display:'monitor.view',devices:'devices.view',
  points:'devices.view',history:'analysis.view',alarms:'alarms.view'}
let telemetry, events
let request = 0, busy = false, alarmBusy = false, lastAlarm = 0
let dispose = () => {}

function update(selector, html) {
  const node = $(selector)
  if (!node || node._html === html) return
  const focused = document.activeElement
  const href = node.contains(focused) ? focused.getAttribute('href') : null
  node.innerHTML = html
  node._html = html
  if (href) Array.from(node.querySelectorAll('a')).find(a=>a.getAttribute('href')===href)?.focus({ preventScroll:true })
}
function render() {
  if (!page) return
  const state = snapshot(telemetry)
  update('#connection',`<span class="${state.online?'good':'warn'}">${state.simulation?'网关生成 · ':''}${state.status}</span>`)
  update('#timestamp',page==='display'?'采集 '+date(state.time,'clock'):date(state.time))
  if (overview()) {
    update('#totals',totals(state))
    const svg = drawing(state)
    update('#diagram',svg)
    if (dialog.open) update('dialog .scroll',svg)
    update('#issues',issues(state,events))
    if (!enabled.has('history')) update('#switch-summary',switchSummary(state))
    if (page==='display') update('#cabinet-strip',strip(state))
    else update('#cabinet-table',cabinetTable(state,filters.voltage))
  } else if (page==='alarms') {
    const {counts,html} = alarms(events,filters)
    update('#alarm-counts',counts)
    update('#events',html)
  } else if (page==='devices'||page==='points') {
    if (page==='devices') {
      update('#directory',directory(state,filters.device))
      update('#cabinet-stats',cabinetStats(state,filters.device))
    }
    const { count, html } = pointTable(state,filters,$('#query').value)
    update('#match-count',count+' 个测点')
    update('#point-table',html)
  }
}

async function loadChart(background=false) {
  const box = $('.chart')
  if (!box || (background && (box.matches(':hover') || box.contains(document.activeElement)))) return
  const token = ++request
  const compact = overview()
  const point = catalog.get(compact?'in1.p':filters.point)
  if (!background) {
    dispose()
    box.textContent = '正在读取历史数据'
    update('#summary','')
    update('#series-count','')
    update('#samples','')
  }
  const series = await historySeries(point,$('#range').value).catch(()=>null)
  if (token!==request) return
  dispose()
  if (!series?.valid?.length) {
    box.textContent = series?'该时段无有效采样':'历史数据读取失败'
    update('#summary','')
    return
  }
  dispose = plot(box,series,compact)
  if (compact) {
    const vals = series.valid.map(s=>s.value)
    update('#summary',`<span>最低　<b>${Math.min(...vals).toFixed(1)}</b> kW</span>
      <span>最高　<b>${Math.max(...vals).toFixed(1)}</b> kW</span>`)
  } else {
    update('#summary',stats(series))
    update('#series-count',series.valid.length+' 个有效样本')
    update('#samples',sampleTable(series))
  }
}
function poll(force=false) {
  if (!page || (document.hidden && !force)) return
  if (enabled.has('alarms') && (overview()||page==='alarms')
      && !alarmBusy && (force || Date.now()-lastAlarm>=5000)) {
    alarmBusy=true
    lastAlarm=Date.now()
    get('alarms').then(alarmList).catch(()=>null).then(data=>{
      events=data
      alarmBusy=false
      render()
    })
  }
  if (busy) return render()
  busy=true
  $('#reload').classList.add('loading')
  get('telemetry').catch(()=>null).then(data=>{
    telemetry=data
    busy=false
    $('#reload').classList.remove('loading')
    render()
  })
}
function route() {
  const [key,query] = location.hash.slice(2).split('?')
  if (key==='accounts') return location.replace('/accounts.html')
  if (!enabled.size) {
    $('#connection').textContent='无访问权限'
    main.textContent='当前账号无权查看本站，请联系客户管理员。'
    return
  }
  const params = new URLSearchParams(query)
  const pick = (key,allowed,fallback='') => allowed.includes(params.get(key))?params.get(key):fallback
  page = enabled.has(key)?key:home
  if (key!==page) history.replaceState(null,'','#/'+page)
  const point = catalog.get(params.get('point'))
  const id = pick('device',cabinets.map(c=>c.id).concat(page==='alarms'?['station']:[]),
    page==='devices'||page==='history'?'in1':'')
  filters = {
    voltage:0, device:page==='history'&&point?point.cabinet.id:id,
    point:point?.id || (id==='hv-pt'?'hv-pt.uab':id+'.p'),
    range:pick('range',Object.keys(ranges),'1'), quality:pick('quality',['bad','good']),
    type:pick('type',['analog','digital']), level:pick('level',['1','2','3']),
    status:pick('status',['active','ended'])
  }
  dialog.close()
  $('#address').close()
  request++
  dispose()
  const display = page==='display'
  document.body.classList.toggle('display',display)
  $('#clock').hidden=$('#copy').hidden=$('#leave').hidden=!display
  $('#clock').textContent=date(Date.now())
  const exit=enabled.has('overview')?'overview':[...enabled].find(k=>k!=='display')
  $('#leave').href=exit?'#/'+exit:'/accounts.html'
  document.title = names[page]+' · '+$('h1').textContent+' · 汇能智能'
  $('#section').textContent=names[page]
  for (const a of document.querySelectorAll('nav a')) a.setAttribute('aria-current',String(a.hash==='#/'+page))
  main.innerHTML=shell(page,filters)
  const drawingBox = $('#diagram')
  if (drawingBox) drawingBox.onscroll = ()=>{
    $('#left').disabled = drawingBox.scrollLeft <= 1
    $('#right').disabled = drawingBox.scrollLeft + drawingBox.clientWidth >= drawingBox.scrollWidth - 1
  }
  render()
  poll(true)
  loadChart()
  window.scrollTo(0,0)
}

document.addEventListener('change',e=>{
  if (!(e.target instanceof HTMLSelectElement)) return
  const { id, value } = e.target
  filters[id]=value
  if (overview()) return loadChart()
  if (page==='history') {
    if (id==='device') {
      const key = catalog.get(filters.point).key
      const next = catalog.get(value+'.'+key) || catalog.get(value+'.p') || points.find(p=>p.cabinet.id===value)
      filters.point=next.id
    }
    location.hash='/history?point='+filters.point+'&range='+filters.range
  } else {
    const query = new URLSearchParams()
    for (const select of main.querySelectorAll('select')) if (select.value) query.set(select.id,select.value)
    history.replaceState(null,'','#/'+page+(query.size?'?'+query:''))
    render()
  }
})
main.addEventListener('input',e=>{ if(e.target.id==='query') render() })
document.addEventListener('click',e=>{
  const button = e.target.closest('button')
  if (!button) return
  if (button.dataset.voltage) {
    filters.voltage=Number(button.dataset.voltage)
    for (const b of main.querySelectorAll('[data-voltage]')) b.setAttribute('aria-pressed',String(b===button))
    render()
  }
  if (button.id==='expand') {
    dialog.innerHTML=drawingHead(true)+'<div class="scroll"></div>'
    dialog.showModal()
    render()
  }
  if (button.id==='close') dialog.close()
  if (button.id==='copy') copyAddress()
  if (button.id==='left'||button.id==='right') {
    $('#diagram').scrollBy({left:$('#diagram').clientWidth * (button.id==='left'?-0.9:0.9)})
  }
  if (button.id==='reload') {
    if (!page) return location.reload()
    poll(true)
    loadChart()
  }
  if (button.id==='fullscreen') {
    if (document.fullscreenElement) document.exitFullscreen()
    else document.documentElement.requestFullscreen().catch(()=>{})
  }
})

async function copyAddress() {
  const url=location.origin+'/#/display'
  try {
    await navigator.clipboard.writeText(url)
    $('#copy').textContent='已复制'
    setTimeout(()=>{ $('#copy').textContent='复制地址' },2000)
  } catch {
    const field=$('#address input')
    field.value=url
    $('#address').showModal()
    field.select()
    if (document.execCommand?.('copy')) {
      $('#address').close()
      $('#copy').textContent='已复制'
      setTimeout(()=>{ $('#copy').textContent='复制地址' },2000)
    }
  }
}
async function readSession() {
  const response=await fetch('/api/session',{cache:'no-store',signal:AbortSignal.timeout(7000)})
  if (!response.ok) throw Error()
  const session=await response.json()
  const {mode,user}=session
  if (mode==='login'||user?.mustChangePassword) {
    const key=location.hash.slice(2).split('?')[0]
    const target=Object.hasOwn(access,key)?'/#/'+key:'/'
    main.replaceChildren()
    dialog.close()
    location.replace('/accounts.html?return='+encodeURIComponent(target))
    return null
  }
  if (mode!=='demo'&&(mode!=='authenticated'||!Array.isArray(user?.permissions))) throw Error()
  return session
}
function signature({mode,user,canSetup}) {
  return JSON.stringify([mode,canSetup,user?.id,user?.administrator,user?.siteScope,user?.permissions])
}
async function checkSession(event) {
  if (checking) return
  checking=true
  try {
    const session=await readSession()
    if (session && signature(session)!==sessionKey) location.reload()
  } catch {
    if (event?.type==='session-check') location.reload()
  } finally {
    checking=false
  }
}
async function boot() {
  $('#reload').innerHTML=icon('reload')
  $('#fullscreen').innerHTML=icon('fullscreen')
  $('#fullscreen').hidden=!document.fullscreenEnabled
  const session=await readSession()
  if (!session) return
  sessionKey=signature(session)
  const { mode, user }=session
  const scope=user?.siteScope
  const current=scope==='all'||(Array.isArray(scope)&&scope.includes('@current-station'))
  $('#account').textContent=user?.administrator?'账号管理':user?'个人账号':'账号设置'
  $('#account').hidden=mode==='demo'&&!session.canSetup
  const response=await fetch('./project-modules.json',{cache:'no-store'})
  if (!response.ok) throw Error()
  const config=await response.json()
  const name = typeof config.name === 'string' ? config.name.trim() : ''
  $('h1').textContent = name || '1号配电房'
  $('h1').title = $('h1').textContent
  if (Array.isArray(config.modules)) for (const item of config.modules) {
    if (typeof item==='string' && Object.hasOwn(names,item) &&
      (mode==='demo'||(current&&user.permissions.includes(access[item])))) enabled.add(item)
  }
  home=enabled.has(config.home)?config.home:[...enabled][0]
  $('nav').innerHTML=[...enabled].map(k=>`<a href="#/${k}">${icon(k)}${names[k]}</a>`).join('')
    +`<span>${icon('lock')}只读</span>`
  route()
  window.addEventListener('hashchange',route)
  document.addEventListener('visibilitychange',()=>{ if (!document.hidden) { checkSession(); poll(true) } })
  window.addEventListener('pageshow',e=>{ if (e.persisted) checkSession() })
  window.addEventListener('session-check',checkSession)
  setInterval(()=>{ if (!document.hidden) checkSession() },15000)
  setInterval(()=>{ if (page==='display') $('#clock').textContent=date(Date.now()) },1000)
  setInterval(poll,2000)
  setInterval(()=>{ if (!document.hidden && overview()) loadChart(true) },10000)
}
boot().catch(error=>{
  console.error(error)
  $('#connection').textContent='站点未就绪'
  main.textContent='无法读取登录状态或站点配置，请刷新重试。'
  setTimeout(()=>location.reload(),15000)
})
