'use strict'

window.monitorCompare = (() => {
  let active
  const colors = ['#69bbff','#57e0c6','#ffbf75']
  const dashes = [[],[7,4],[2,4]]
  const periods = [1,6,24]
  const label = p => [p.device,p.name || p.id].filter(Boolean).join(' · ')
  const stamp = t => date(t,true).slice(5).replace('-','/')
  const number = n => Math.abs(n) >= 1e7 || (n && Math.abs(n) < 0.001) ? n.toExponential(2) : String(+n.toFixed(3))

  function normalize(data,point,hours) {
    if (!data || data.point !== point.id || (data.unit || '') !== point.unit || !Array.isArray(data.samples))
      return {error:'历史数据异常'}
    const samples = new Map()
    for (const row of data.samples) {
      if (Number.isSafeInteger(row?.time) && row.time > 0 && row.time <= 8640000000000000)
        samples.set(row.time,Number.isFinite(row.value) ? row.value : null)
    }
    const rows = Array.from(samples,([time,value]) => ({time,value})).sort((a,b) => a.time-b.time)
    const valid = rows.filter(s => s.value !== null)
    if (!valid.length) return {error:rows.length ? '全部缺测' : '暂无历史'}
    const step = Number.isFinite(data.stepMs) && data.stepMs > 0 ? data.stepMs : {1:10000,6:60000,24:240000}[hours]
    return {rows,last:valid[valid.length-1],gap:step*(data.transport === 'push' || !data.stepMs ? 2 : 1.5)}
  }

  async function request(view,point,hours) {
    const {sample,origin} = view.options
    if (sample != null) {
      const data = sample[point.id]?.[hours]
      return data ? normalize(data,point,hours) : {error:'无离线样例'}
    }
    if (!origin || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(point.id) || point.id.length > 64)
      return {error:'暂无历史'}
    const response = await station.request(origin,'history?point='+encodeURIComponent(point.id)+'&hours='+hours)
    if (response.status === 401) {
      view.options.onUnauthorized()
      return {error:'登录已过期'}
    }
    if (response.status === 403) return {error:'无查看权限'}
    if ([400,404,409].includes(response.status)) return {error:'暂无历史'}
    if (response.status !== 200) return {error:'读取失败'}
    return normalize(response.data,point,hours)
  }

  function bounds(series) {
    const times = new Set()
    let min = Infinity, max = -Infinity, first = Infinity, last = 0
    for (const line of series) {
      for (const {time,value} of line.rows || []) {
        times.add(time)
        if (value === null) continue
        first = Math.min(first,time)
        last = Math.max(last,time)
        min = Math.min(min,value)
        max = Math.max(max,value)
      }
    }
    if (!times.size) return null
    let ticks = Array.from(times).sort((a,b) => a-b)
    // Some stations have only just begun sampling. Keep internal outages on the shared time axis.
    const cropped = last > first && last-first < (ticks[ticks.length-1]-ticks[0])*.5
    if (cropped) ticks = ticks.filter(t => t >= first && t <= last)
    const margin = (max-min)*.1 || Math.abs(max)*.05 || 1
    return {ticks,cropped,low:min-margin,high:max+margin,start:ticks[0],end:ticks[ticks.length-1]}
  }

  function nearest(rows,time) {
    let a = 0, b = rows.length-1
    while (a < b) {
      const mid = (a+b)>>1
      if (rows[mid].time < time) a = mid+1
      else b = mid
    }
    return a && time-rows[a-1].time < rows[a].time-time ? rows[a-1] : rows[a]
  }

  function draw(view) {
    const {canvas,scale,series,time} = view
    const w = canvas.clientWidth, h = canvas.clientHeight
    if (!scale || !w || !h) return
    const {start,end,low,high,ticks,cropped} = scale
    const ctx = canvas.getContext('2d')
    const ratio = Math.min(3,window.devicePixelRatio || 1)
    if (canvas.width !== Math.round(w*ratio)) canvas.width = Math.round(w*ratio)
    if (canvas.height !== Math.round(h*ratio)) canvas.height = Math.round(h*ratio)
    ctx.setTransform(ratio,0,0,ratio,0,0)
    ctx.clearRect(0,0,w,h)
    ctx.font = '11px system-ui,sans-serif'
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'right'
    const labels = Array.from({length:5},(_,i) => number(high-i*(high-low)/4))
    const left = Math.min(w*.31,Math.max(...labels.map(n => ctx.measureText(n).width))+9)
    const right = w-5, top = 10, bottom = h-24
    const x = t => left+(end === start ? .5 : (t-start)/(end-start))*(right-left)
    const y = n => top+(high-n)/(high-low)*(bottom-top)
    view.axis = {left,right}
    ctx.fillStyle = '#a4bbd4'
    ctx.strokeStyle = '#2b4865'
    ctx.lineWidth = 1
    ctx.setLineDash([3,4])
    labels.forEach((text,i) => {
      const row = top+i*(bottom-top)/4
      ctx.fillText(text,left-8,row,left-8)
      ctx.beginPath()
      ctx.moveTo(left,row)
      ctx.lineTo(right,row)
      ctx.stroke()
    })
    const day = new Date(start).toDateString() !== new Date(end).toDateString()
    const count = end === start ? 0 : Math.max(1,Math.min(6,Math.floor((right-left)/(day ? 92 : 65))))
    for (let i=0; i<=count; i++) {
      const t = start+(end-start)*i/(count || 1)
      ctx.textAlign = !count ? 'center' : i === 0 ? 'left' : i === count ? 'right' : 'center'
      const prefix = day && (!i || i === count) ? new Date(t).getDate()+'日 ' : ''
      ctx.fillText(prefix+date(t).slice(0,end-start < 360000 ? 8 : 5),x(t),h-8)
    }
    ctx.setLineDash([])
    if (time != null) {
      ctx.strokeStyle = '#b2cbe4'
      ctx.beginPath()
      ctx.moveTo(x(time),top)
      ctx.lineTo(x(time),bottom)
      ctx.stroke()
    }
    const description = []
    series.forEach((line,i) => {
      if (line.error) return
      ctx.strokeStyle = ctx.fillStyle = colors[i]
      ctx.lineWidth = 2
      ctx.lineJoin = 'round'
      ctx.lineCap = 'round'
      ctx.setLineDash(dashes[i])
      const dot = (row,r) => {
        ctx.beginPath()
        ctx.arc(x(row.time),y(row.value),r,0,2*Math.PI)
        ctx.fill()
      }
      for (let j=0; j<line.rows.length; j++) {
        if (line.rows[j].value === null) continue
        const first = j
        ctx.beginPath()
        ctx.moveTo(x(line.rows[j].time),y(line.rows[j].value))
        while (line.rows[j+1] && line.rows[j+1].value !== null && line.rows[j+1].time-line.rows[j].time <= line.gap) {
          j++
          ctx.lineTo(x(line.rows[j].time),y(line.rows[j].value))
        }
        if (j === first) dot(line.rows[j],2)
        else ctx.stroke()
      }
      const row = time == null ? line.last : nearest(line.rows,time)
      const missing = row.value === null || (time != null && Math.abs(time-row.time) > line.gap/2)
      const text = missing ? '缺测' : number(row.value)
      const reading = view.readings[i]
      reading.value.textContent = text
      reading.value.classList.toggle('warn',missing)
      reading.when.textContent = missing ? '' : date(row.time)
      description.push(label(view.points.get(view.ids[i]))+' '+text+(missing ? '' : ' '+view.unit.value+' '+date(row.time)))
      if (!missing && time != null) {
        dot(row,4.5)
        ctx.fillStyle = '#0c2035'
        dot(row,2)
      }
    })
    view.summary.textContent = time != null ? stamp(time) : '末次有效值'
    view.hint.textContent = cropped ? '有效时段 · 滑动查看' : '滑动查看读数'
    view.hint.hidden = time != null
    view.restore.hidden = time == null
    canvas.setAttribute('aria-valuenow',time ?? end)
    canvas.setAttribute('aria-valuetext',view.summary.textContent+' '+description.join('，'))
  }

  function installCursor(view) {
    const {canvas} = view
    function select(time) {
      if (time === view.time) return
      view.time = time
      draw(view)
    }
    function inspect(e) {
      if (!view.scale || !view.axis) return
      const {left,right} = view.axis
      const {start,end} = view.scale
      const fraction = (e.clientX-canvas.getBoundingClientRect().left-left)/(right-left)
      select(Math.round(start+Math.min(1,Math.max(0,fraction))*(end-start)))
    }
    canvas.onpointerdown = e => {
      if (!e.isPrimary || e.button !== 0) return
      view.before = view.time
      canvas.setPointerCapture(e.pointerId)
      inspect(e)
    }
    canvas.onpointermove = e => { if (canvas.hasPointerCapture(e.pointerId)) inspect(e) }
    canvas.onpointercancel = e => { if (e.isPrimary) select(view.before) }
    view.restore.onclick = () => {
      select(null)
      canvas.focus({preventScroll:true})
    }
    canvas.onkeydown = e => {
      if (!view.scale) return
      const {ticks,start,end} = view.scale
      const t = view.time ?? end
      let next
      if (e.key === 'Home') next = start
      else if (e.key === 'End') next = end
      else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = ticks.find(n => n > t) ?? end
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
        next = start
        for (const n of ticks) { if (n >= t) break; next = n }
      } else if (e.key === 'Escape' && view.time != null) next = null
      else return
      e.preventDefault()
      e.stopPropagation()
      select(next)
    }
  }

  function legend(view) {
    const options = view.groups.get(view.unit.value)
    view.legend.textContent = ''
    view.readings = []
    for (let i=0; i<Math.min(3,options.length); i++) {
      const id = view.ids[i]
      const row = el('div',id ? 'hc-line' : 'hc-line hc-add')
      const picker = el('div','hc-picker')
      const select = el('select')
      select.setAttribute('aria-label','对比测点 '+(i+1))
      if (i === 2) select.add(new Option(id ? '移除第三条曲线' : '添加第三条曲线',''))
      for (const p of options) {
        if (p.id === id || !view.ids.includes(p.id)) select.add(new Option(label(p)+' · '+p.id,p.id))
      }
      select.value = id || ''
      select.onchange = () => {
        if (select.value) view.ids[i] = select.value
        else view.ids.splice(i,1)
        legend(view)
        load(view)
      }
      const p = view.points.get(id)
      picker.append(el('strong','',p ? p.device || p.id : '添加第三条曲线'),select)
      if (p) {
        picker.append(el('small','',p.name+' · '+p.id))
        const reading = el('div','hc-reading')
        const value = el('strong','hc-value','—'), when = el('small')
        reading.append(value,when)
        view.readings.push({value,when})
        row.append(el('span','hc-key'),picker,reading)
      } else row.append(el('span','hc-plus','＋'),picker)
      view.legend.append(row)
    }
  }

  async function load(view,refresh = false) {
    const version = ++view.version
    view.requested = Date.now()
    if (!refresh) {
      view.time = view.before = view.scale = null
      view.canvas.hidden = view.info.hidden = true
      view.readings.forEach(r => { r.value.textContent = '—'; r.when.textContent = '' })
    }
    view.message.hidden = !!view.scale
    view.message.textContent = '正在读取历史数据…'
    view.ranges.forEach((b,i) => b.setAttribute('aria-pressed',view.hours === periods[i]))
    const series = await Promise.all(view.ids.map(id => {
      const point = view.points.get(id)
      const key = JSON.stringify([id,point.unit,view.hours])
      if (!view.cache.has(key)) {
        view.cache.set(key,request(view,point,view.hours).catch(() => ({error:'读取失败'})))
        if (view.cache.size > 18) view.cache.delete(view.cache.keys().next().value)
      }
      return view.cache.get(key)
    }))
    if (view !== active || version !== view.version) return
    view.series = series
    view.scale = bounds(series)
    series.forEach((line,i) => {
      if (!line.error) return
      const r = view.readings[i]
      r.value.textContent = '—'
      r.when.textContent = line.error
    })
    view.canvas.hidden = view.info.hidden = !view.scale
    view.message.hidden = !!view.scale
    if (!view.scale) {
      view.message.textContent = '没有可显示的曲线'
      return
    }
    const {start,end} = view.scale
    if (view.time < start || view.time > end) view.time = null
    view.canvas.setAttribute('aria-valuemin',start)
    view.canvas.setAttribute('aria-valuemax',end)
    view.canvas.setAttribute('aria-label','近'+view.hours+'小时曲线对比，滑动或用方向键查询')
    draw(view)
    if (!refresh) revealChart(view.canvas)
  }

  function choose(view,primary) {
    const candidates = view.groups.get(view.unit.value)
    const first = candidates.find(p => p.id === primary) || candidates[0]
    const measure = first.id.split('.').pop()
    const other = candidates.filter(p => p.id !== first.id)
    const second = other.find(p => p.id.endsWith('.'+measure)) || other.find(p => p.device === first.device) || other[0]
    view.ids = [first.id,second.id]
  }

  function create(host,options) {
    const root = el('section','hc-compare')
    const head = el('div','hc-head')
    const unit = el('select','hc-unit')
    unit.setAttribute('aria-label','测点单位')
    const controls = el('div','hc-periods')
    const plot = el('div','hc-plot')
    const canvas = el('canvas')
    canvas.tabIndex = 0
    canvas.setAttribute('role','slider')
    const message = el('div','hc-message')
    message.setAttribute('role','status')
    const info = el('div','hc-info')
    const summary = el('span'), hint = el('small')
    const restore = button('hc-return','返回末次值')
    const legend = el('div','hc-legend')
    const view = {root,options,unit,canvas,message,info,summary,hint,restore,legend,hours:1,version:0,cache:new Map()}
    view.ranges = periods.map(hours => {
      const b = button('',hours+'小时',() => {
        if (view.hours === hours) return
        view.hours = hours
        load(view)
      })
      controls.append(b)
      return b
    })
    head.append(unit,controls)
    plot.append(canvas,message)
    info.append(summary,hint,restore)
    root.append(head,plot,info,legend)
    host.append(root)
    installCursor(view)
    view.resize = () => draw(view)
    if (window.ResizeObserver) {
      view.observer = new ResizeObserver(view.resize)
      view.observer.observe(plot)
    } else window.addEventListener('resize',view.resize)
    return view
  }

  function reset() {
    if (!active) return
    active.observer?.disconnect()
    window.removeEventListener('resize',active.resize)
    active.cache.clear()
    active.root.remove()
    active = null
  }

  function mount(host,options) {
    const {origin,epoch,points,primary,sample,refresh} = options
    const prev = active?.options
    if (active && (prev.origin !== origin || prev.epoch !== epoch || (prev.sample == null) !== (sample == null))) reset()
    const view = active || (active = create(host,options))
    if (view.root.parentNode !== host) host.append(view.root)
    view.options = options
    const key = JSON.stringify([primary?.id,points.map(p => [p.id,p.unit,p.device,p.name])])
    const force = prev && sample == null && (refresh !== prev.refresh ||
      (!options.manual && Date.now()-view.requested >= 60000))
    if (force) view.cache.clear()
    if (key === view.key) {
      if (force && view.ids?.length) load(view,true)
      return
    }
    view.key = key
    const groups = new Map()
    view.points = new Map()
    for (const p of points) {
      if (p.id.endsWith('.s') || view.points.has(p.id)) continue
      const point = {...p,unit:p.unit || ''}
      view.points.set(p.id,point)
      if (!groups.has(point.unit)) groups.set(point.unit,[])
      groups.get(point.unit).push(point)
    }
    for (const [unit,group] of groups) {
      if (group.length < 2) groups.delete(unit)
      else if (sample) group.sort((a,b) => Number(!!sample[b.id])-Number(!!sample[a.id]))
    }
    view.groups = groups
    view.root.classList.toggle('hc-empty',!groups.size)
    if (!groups.size) {
      view.version++
      view.ids = []
      view.scale = null
      view.canvas.hidden = true
      view.message.hidden = false
      view.message.textContent = '暂无可对比的同单位测点'
      return
    }
    const same = prev?.primary?.id === primary?.id && view.ids?.length && groups.has(view.unit.value)
    const preferred = same ? view.unit.value : view.points.get(primary?.id)?.unit
    view.unit.textContent = ''
    for (const unit of groups.keys()) view.unit.add(new Option(unit || '无量纲',unit))
    view.unit.value = groups.has(preferred) ? preferred : groups.has('kW') ? 'kW' : groups.keys().next().value
    if (!same || !view.ids.every(id => view.points.get(id)?.unit === view.unit.value)) choose(view,primary?.id)
    view.unit.onchange = () => {
      choose(view,primary?.id)
      legend(view)
      load(view)
    }
    legend(view)
    load(view)
  }
  return {mount,reset}
})()
