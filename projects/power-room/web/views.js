import { cabinets, catalog, date, esc, levels, points } from './model.js'
import { ranges } from './chart.js'
import { diagram } from './diagram.js'

const icons = {
  overview:'M3 3h7v8H3z M14 3h7v5h-7z M3 15h7v6H3z M14 12h7v9h-7z',
  devices:'M4 3h16v18H4z M4 10h16 M8 6.5h1 M12 6.5h4 M8 14v3 M8 21v1 M16 21v1',
  points:'M3 5h2 M9 5h12 M3 12h2 M9 12h12 M3 19h2 M9 19h12',
  history:'M3 3v17h18 M6 15l5-6 4 3 6-8',
  alarms:'M10 20a2 2 0 0 0 4 0 M4 17h16l-2-4V9a6 6 0 0 0-12 0v4z M12 2v1',
  display:'M2 4h20v13H2z M12 17v4 M7 21h10 M5 12h3l2-4 3 6 2-4h4',
  fullscreen:'M3 9V3h6 M15 3h6v6 M3 15v6h6 M21 15v6h-6',
  reload:'M20 10a8 8 0 1 0-1 7 M20 4v6h-6',
  close:'M5 5l14 14 M19 5L5 19',
  expand:'M9 3H3v6 M3 3l7 7 M15 21h6v-6 M21 21l-7-7',
  next:'M9 5l7 7-7 7',
  ok:'M5 12l5 5 9-10 M22 12a10 10 0 1 1-10-10',
  lock:'M5 10h14v11H5z M8 10V7a4 4 0 1 1 8 0v3 M12 14v3',
  search:'M16 16l5 5 M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0'
}
export const icon = key => `<svg aria-hidden="true" class="icon" viewBox="0 0 24 24"><path d="${icons[key]}"/></svg>`
export const names = { overview:'运行总览', devices:'柜体回路', points:'实时测点', history:'历史趋势', alarms:'告警记录', display:'值守看板' }
export const enabled = new Set()
const link = (page, args, content, cls='', fallback='') => enabled.has(page)
  ? `<a href="#/${page}${args?'?'+args:''}" class="${cls}">${content}</a>` : fallback
const device = (c, content) => link('devices','device='+c.id,content,'cab-link',content)
const trend = (p, title='趋势') => link('history','point='+p.id,icon('history') + title,'link')
const option = (val,text,picked) => `<option value="${val}" ${picked === val?'selected':''}>${text}</option>`
const allCabinets = picked => cabinets.map(c => option(c.id,c.code+' '+c.name,picked)).join('')
const empty = text => `<div class="empty">${text}</div>`
const title = c => c.code + '　' + c.name

export function shell(page, filters) {
  if (page === 'overview' || page === 'display') return `
    <div id="totals" class="panel metrics"></div>
    <div class="overview">
      <section class="panel schematic">${drawingHead(false)}<div id="diagram" class="scroll"></div>
        <div class="diagram-scroll"><button id="left" disabled>← 左侧回路</button>横向滑动查看<button id="right">右侧回路 →</button></div>
      </section>
      <aside>
        ${enabled.has('history') ? `<section class="panel compact">
          <div class="heading"><h2>${link('history','point=in1.p&range=recent','进线有功功率 ' + icon('next'))}</h2>
          <select id="range" aria-label="功率时段">${rangeOptions('recent')}</select></div>
          <div class="chart"></div><div id="summary"></div>
        </section>` : '<section class="panel" id="switch-summary"></section>'}
        <section class="panel" id="issues"></section>
      </aside>
    </div>
    ${page==='display'?'<section class="panel" id="cabinet-strip" aria-label="柜体状态"></section>':cabinetPanel()}`
  return innerPage(page,filters)
}
function cabinetPanel() {
  return `<section class="panel"><div class="heading"><h2>柜级电参</h2>
      <div class="tabs">${['全部','10 kV','0.4 kV'].map((name,i) => `<button data-voltage="${i}" aria-pressed="${i===0}">${name}</button>`).join('')}</div>
    </div><div class="scroll" id="cabinet-table"></div></section>`
}
function innerPage(page, filters) {
  if (page === 'history') return `
    <section class="panel">
      <div class="toolbar">
        <label>柜体<select id="device">${allCabinets(filters.device)}</select></label>
        <label>测点<select id="point">${points.filter(p=>p.cabinet.id===filters.device).map(p=>option(p.id,p.name,filters.point)).join('')}</select></label>
        <label>时段<select id="range">${rangeOptions(filters.range)}</select></label>
      </div>
      <div id="summary" class="metrics"></div>
      <div class="heading"><h2>${catalog.get(filters.point).name} <small>${catalog.get(filters.point).unit}</small></h2>
      <small id="series-count"></small></div>
      <div class="chart"></div>
    </section>
    <section class="panel" id="samples"></section>`
  if (page === 'alarms') return `
    <div class="metrics panel" id="alarm-counts"></div>
    <section class="panel">
      <div class="toolbar">
        <label>对象<select id="device"><option value="">全部对象</option>${option('station','站级通信',filters.device)}${allCabinets(filters.device)}</select></label>
        <label>级别<select id="level"><option value="">全部级别</option>${[3,2,1].map(i=>option(String(i),levels[i],filters.level)).join('')}</select></label>
        <label>状态<select id="status"><option value="">全部状态</option>${option('active','未恢复',filters.status)}${option('ended','已恢复',filters.status)}</select></label>
      </div>
      <div id="events" class="scroll"></div>
    </section>`
  const detail = page === 'devices'
  const c = cabinets.find(c => c.id===filters.device)
  return `<div class="${detail?'detail':''}">
    ${detail?`<section class="panel"><div class="heading"><h2>柜体目录</h2><small>${cabinets.length} 面</small></div>
      <div id="directory"></div></section>`:''}
    <section class="panel">
      ${detail?`<div class="heading"><h2>${title(c)}</h2><small>${c.hv?'10':'0.4'} kV　/　${c.tag}</small></div>
      <div id="cabinet-stats" class="metrics"></div>`:''}
      <div class="toolbar">
        ${detail?'':`<label>柜体<select id="device"><option value="">全部柜体</option>${allCabinets(filters.device)}</select></label>`}
        <label>类型<select id="type"><option value="">全部类型</option>${option('analog','遥测',filters.type)}${option('digital','遥信',filters.type)}</select></label>
        <label>质量<select id="quality"><option value="">全部质量</option>${option('good','正常',filters.quality)}${option('bad','异常',filters.quality)}</select></label>
        <label class="search">${icon('search')}<input type="search" id="query" placeholder="名称或测点编号" aria-label="搜索测点"></label>
        <small id="match-count"></small>
      </div>
      <div class="scroll" id="point-table"></div>
    </section>
  </div>`
}
const rangeOptions = chosen => ['recent','1','6','24','168'].map(r=>option(r,ranges[r],chosen)).join('')
export const drawingHead = expanded => `
  <div class="heading">
    <h2>一次接线图</h2>
    <div class="legend"><span class="closed">合闸</span><span class="open">分闸</span><span class="unknown">未知</span>
      <button id="${expanded?'close':'expand'}" aria-label="${expanded?'关闭':'放大接线图'}">${icon(expanded?'close':'expand')}</button>
    </div>
  </div>`
export function drawing(state) {
  const svg = diagram(state)
  return enabled.has('devices') ? svg : svg.replace(/<a [^>]*>/g,'<g>').replaceAll('</a>','</g>')
}

const metric = (name,value,unit='',style='') => `<div class="${style}"><span>${name}</span><strong>${value}<small>${unit}</small></strong></div>`
function metrics(state, ids) {
  return ids.map(([id,label]) => {
    const p = state.point(id)
    const block = metric(label || p.name,p.text,p.unit,p.quality==='告警'?'danger':p.key === 'p'?'accent':'')
    return link('history','point='+id,block,'metric',block)
  }).join('')
}
export function totals(state) {
  const kva = state.point('hv-t1.kva').value
  return metrics(state,[['in1.p','进线有功功率'],['in1.u','低压线电压'],['in1.i','进线电流'],['in1.pf'],['in1.f','系统频率']])
    + `<div title="T1 视在功率 ÷ 额定容量 630 kVA">${metric('主变负载率',kva===null?'—':(kva/630*100).toFixed(1),'%')}</div>`
}
const switchState = (state,c) => {
  if (c.id==='hv-pt') return '<small>PT</small>'
  const p = state.point(c.id+'.s')
  return `<span class="flag ${p.value === null?'unknown':p.value?'closed':'open'}">${p.value === null?'未知':p.text}</span>`
}
export function directory(state, id) {
  return cabinets.map(c => `<a href="#/devices?device=${c.id}" aria-current="${c.id===id}">
    <span>${title(c)}</span>${switchState(state,c)}</a>`).join('')
}
export function strip(state) {
  return cabinets.map(c=>{
    const temp=state.point(c.id+'.temp')
    return `<div>${device(c,c.code+' '+c.name)}<div>${switchState(state,c)}<span>${temp.text} ℃</span></div></div>`
  }).join('')
}
export function switchSummary(state) {
  const switches=state.rows.filter(row=>row.key==='s')
  const count=v=>switches.filter(s=>s.value===v).length
  const valid=state.rows.filter(row=>row.value!==null).length
  return `<div class="heading"><h2>开关状态</h2><small>${switches.length} 台断路器</small></div>
    <div class="counts">${metric('合闸',count(1))}${metric('分闸',count(0))}${metric('未知',count(null))}</div>
    <div class="heading"><h2>实时采集</h2><small>${valid} / ${state.rows.length} 个有效测点</small></div>
    <div class="clear">最近采集　${date(state.time)}</div>`
}
export function cabinetStats(state, id) {
  const keys = id==='hv-pt'?['uab','ubc','uca','f']:['p','i','pf','temp']
  return metrics(state,keys.map(k=>[id+'.'+k]))
}
function table(headers,rows) {
  return `<table><thead><tr>${headers.map(h=>`<th>${h}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(cells=>`<tr>${cells.map(cell=>`<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table>`
}
export function cabinetTable(state, voltage) {
  const rows = cabinets.filter(c=>!voltage || c.hv===(voltage===1)).map(c => {
    const values = ['ia','ib','ic','p','q','pf','temp'].map(key=>state.point(c.id+'.'+key)?.text ?? '—')
    return [device(c,title(c)),c.hv?'10 kV':'0.4 kV',switchState(state,c),...values,
      ...(enabled.has('devices')?[device(c,'详情 ' + icon('next'))]:[])]
  })
  return table(['柜号 / 名称','电压等级','开关','Ia (A)','Ib (A)','Ic (A)','有功 (kW)','无功 (kvar)','功率因数','温度 (℃)',...(enabled.has('devices')?['']:[])], rows)
}
export function pointTable(state, filters, query) {
  const rows = state.rows.filter(p =>
    (!filters.device || filters.device === p.cabinet.id) &&
    (!filters.type || (p.key==='s') === (filters.type==='digital')) &&
    (!filters.quality || (p.quality!=='正常') === (filters.quality==='bad')) &&
    [p.name,p.id,title(p.cabinet)].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  const history = enabled.has('history')
  return { count:rows.length, html:rows.length?table(
    ['测点名称','当前值','质量','测点编号','所属柜体','采集时间',...(history?['']:[])],
    rows.map(p=>[p.name,`<b>${p.text}</b> <small>${p.unit}</small>`,
      `<span class="${p.value===null?'warn':p.quality==='告警'?'danger':'good'}">${p.quality}</span>`,p.id,
      device(p.cabinet,title(p.cabinet)),date(p.time),...(history?[trend(p)]:[])])) : empty('没有符合条件的测点') }
}
export function issues(state,events) {
  const active = events?.filter(e=>e.end===null)
  const invalid = state.online ? state.bad.length : '—'
  const rows = active?.slice(0,3).map(e=>{
    const p = catalog.get(e.pointId)
    const source = p ? device(p.cabinet,p.cabinet.code)+' ' : ''
    return `<li><b class="level${e.level}">${levels[e.level]}</b><span>${source}${esc(e.message)}</span><small>${date(e.start,'clock')}</small></li>`
  }) || []
  return `<div class="heading"><h2>实时异常</h2>${link('alarms','','告警记录 '+icon('next'),'link')}</div>
    <div class="counts">
      ${enabled.has('alarms')?link('alarms','status=active',metric('未恢复告警',active?.length??'—','',active?.length?'danger':''))+
        link('alarms','status=active&level=3',metric('紧急告警',active?.filter(e=>e.level===3).length??'—')):''}
      ${link('points','quality=bad',metric('异常测点',invalid,'',invalid>0?'warn':''),'',metric('异常测点',invalid))}
    </div>
    <ul>${enabled.has('alarms')&&events===null?'<li class="warn">告警记录读取失败</li>':''}
    ${!state.online?`<li class="warn">${state.status}，实时值不可用</li>`:''}
    ${rows.join('')}
    ${state.online?state.bad.slice(0,Math.max(1,3-rows.length)).map(p=>`<li>${device(p.cabinet,p.cabinet.code+' '+p.name)}<small class="warn">${p.quality}</small></li>`).join(''):''}</ul>
    ${state.online&&!state.bad.length&&!active?.length&&(!enabled.has('alarms')||events)?`<div class="clear">${icon('ok')} ${enabled.has('alarms')?'暂无实时异常':'测点质量正常'}</div>`:''}`
}
export function alarms(events, filters) {
  const active = events?.filter(e=>e.end===null)
  const counts = metric('告警总数',events?.length??'—')
    + metric('未恢复告警',active?.length??'—','',active?.length?'danger':'')
    + metric('紧急 · 未恢复',active?.filter(e=>e.level===3).length??'—')
    + metric('已恢复告警',events?.filter(e=>e.end!==null).length??'—')
  if (events===undefined) return { counts, html:empty('正在读取告警记录') }
  if (!events) return { counts, html:empty('无法读取告警记录') }
  const rows = events.filter(e =>
    (!filters.status || (filters.status==='active')===(e.end===null)) &&
    (!filters.level || e.level===Number(filters.level)) &&
    (!filters.device || filters.device===(catalog.get(e.pointId)?.cabinet.id??'station')))
    .map(e=>{
      const p = catalog.get(e.pointId)
      return [`<b class="level${e.level}">${levels[e.level] || '未知'}</b>`,p?device(p.cabinet,title(p.cabinet)):'站级通信',
        esc(e.message),date(e.start),e.end===null?'<b class="warn">未恢复</b>':date(e.end),
        e.acknowledgedAt?'已确认':'未确认',p?trend(p):'']
    })
  return { counts, html:rows.length?table(['级别','对象','告警内容','发生时间','恢复时间','确认状态',''],rows):empty('没有符合条件的告警') }
}
export function sampleTable(series) {
  const {point, rows} = series
  return `<div class="heading"><h2>采样明细</h2><small>按时间倒序</small></div>
    <div class="scroll">${table(['采集时间','测点编号','测点名称','数值','单位'],
      rows.slice().reverse().map(s=>[date(s.time),point.id,point.name,s.value===null?'—':
        point.key==='s'?(s.value?'合闸':'分闸'):s.value,point.unit]))}</div>`
}
