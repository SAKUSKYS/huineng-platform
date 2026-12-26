'use strict'

window.monitorTrend = (() => {
  const charts = new Map()
  const cache = new Map()
  const pending = new Map()
  let session
  const node = (tag, cls, text) => {
    const item = document.createElement(tag)
    if (cls) item.className = cls
    if (text != null) item.textContent = text
    return item
  }
  const pad = n => String(n).padStart(2,'0')
  function clock(ms, full = false) {
    const d = new Date(ms)
    const hhmm = pad(d.getHours()) + ':' + pad(d.getMinutes())
    return full ? pad(d.getMonth()+1) + '/' + pad(d.getDate()) + ' ' + hhmm + ':' + pad(d.getSeconds()) : hhmm
  }
  function number(value, digits = 2) {
    if (!Number.isFinite(value)) return '—'
    const abs = Math.abs(value)
    if (abs >= 1e7 || (abs > 0 && abs < 0.001)) return value.toExponential(2)
    return String(+value.toFixed(Math.max(digits, abs < 1 ? 3 : 0)))
  }
  function history(data, point) {
    if (!data || data.point !== point.id || !Array.isArray(data.samples) ||
        (point.unit && data.unit && data.unit !== point.unit)) return null
    const byTime = new Map()
    for (const s of data.samples) {
      if (s && Number.isFinite(s.time) && s.time > 0 && s.time <= 8640000000000000)
        byTime.set(s.time, Number.isFinite(s.value) ? s.value : null)
    }
    const rows = Array.from(byTime, ([time,value]) => ({time,value})).sort((a,b) => a.time - b.time)
    const valid = rows.filter(s => s.value !== null)
    if (!valid.length) return null
    let peak = -Infinity, valley = Infinity, mean = 0
    for (const s of valid) {
      peak = Math.max(peak, s.value)
      valley = Math.min(valley, s.value)
      mean += s.value / valid.length
    }
    const intervals = rows.slice(1).map((s,i) => s.time-rows[i].time).sort((a,b) => a-b)
    const interval = Number.isFinite(data.stepMs) && data.stepMs > 0 ? data.stepMs :
      intervals.length >= 5 ? intervals[Math.floor(intervals.length/2)] : Infinity
    const margin = (peak-valley) * .12 || Math.abs(peak) * .05 || 1
    return {rows, first:valid[0].time, stats:[peak,valley,mean], low:valley-margin, high:peak+margin,
      unit:point.unit || data.unit || '', maxGap:interval*2.5}
  }

  function draw(view) {
    const {canvas, model, cursor} = view
    const w = canvas.clientWidth, h = canvas.clientHeight
    if (!model || !w || !h || canvas.hidden) return
    const ratio = Math.min(3,window.devicePixelRatio || 1)
    const ctx = canvas.getContext('2d')
    if (canvas.width !== Math.round(w*ratio)) canvas.width = Math.round(w*ratio)
    if (canvas.height !== Math.round(h*ratio)) canvas.height = Math.round(h*ratio)
    ctx.setTransform(ratio,0,0,ratio,0,0)
    ctx.clearRect(0,0,w,h)
    ctx.font = '11px system-ui,sans-serif'
    const {rows, high, low, unit, maxGap} = model
    const bottom = h-24, top = 10
    const step = (high-low)/3
    const ticks = Array.from({length:4}, (_,i) => number(high-i*step, Math.max(0,Math.min(6,1-Math.floor(Math.log10(step))))))
    const left = Math.min(w*.32,Math.max(...ticks.map(t => ctx.measureText(t).width))+9), right = w-5
    const start = rows[0].time, span = rows[rows.length-1].time-start
    const x = time => left + (span ? (time-start)/span : .5)*(right-left)
    const y = value => top + (high-value)/(high-low)*(bottom-top)
    view.axis = {left, right, start, span}
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'right'
    ctx.fillStyle = '#9bb3ce'
    ctx.lineWidth = 1
    ctx.strokeStyle = '#28435d'
    ticks.forEach((label,i) => {
      const row = Math.round(top+i*(bottom-top)/3)+.5
      ctx.fillText(label,left-8,row,left-8)
      ctx.setLineDash(i===3 ? [] : [3,4])
      ctx.beginPath()
      ctx.moveTo(left,row)
      ctx.lineTo(right,row)
      ctx.stroke()
    })
    ctx.setLineDash([])
    const acrossDays = span && new Date(start).toDateString() !== new Date(start+span).toDateString()
    const count = span ? Math.min(6,Math.max(2,Math.floor((right-left)/(acrossDays ? 86 : 62)))) : 0
    for (let i=0; i<=count; i++) {
      const time = start + (count ? span*i/count : 0)
      ctx.textAlign = !count ? 'center' : !i ? 'left' : i===count ? 'right' : 'center'
      const day = acrossDays && (!i || i===count) ? new Date(time).getDate()+'日 ' : ''
      ctx.fillText(day+clock(time),x(time),h-8)
    }
    const emptyWidth = x(model.first)-left
    if (cursor == null && span && emptyWidth > Math.max(110,(right-left)*.45)) {
      ctx.textAlign = 'center'
      ctx.fillText('此段暂无采样',left+emptyWidth/2,(top+bottom)/2)
    }

    const fill = ctx.createLinearGradient(0,top,0,bottom)
    fill.addColorStop(0,'rgba(53,163,255,.42)')
    fill.addColorStop(1,'rgba(40,133,248,.025)')
    const blue = '#62baff'
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    ctx.lineWidth = 2.1
    ctx.strokeStyle = blue
    function dot(cx,cy,r,color) {
      ctx.beginPath()
      ctx.arc(cx,cy,r,0,Math.PI*2)
      ctx.fillStyle = color
      ctx.fill()
    }
    // Each uninterrupted run gets its own fill. Empty buckets never become zeroes.
    for (let i=0; i<rows.length; i++) {
      if (rows[i].value === null) continue
      const first = i
      const path = new Path2D()
      path.moveTo(x(rows[i].time),y(rows[i].value))
      while (rows[i+1] && rows[i+1].value !== null && rows[i+1].time-rows[i].time <= maxGap) {
        i++
        path.lineTo(x(rows[i].time),y(rows[i].value))
      }
      if (i === first) dot(x(rows[i].time),y(rows[i].value),2.6,blue)
      else {
        ctx.stroke(path)
        path.lineTo(x(rows[i].time),bottom)
        path.lineTo(x(rows[first].time),bottom)
        ctx.fillStyle = fill
        ctx.fill(path)
      }
    }
    const last = rows[rows.length-1]
    if (last.value !== null && cursor == null) {
      dot(x(last.time),y(last.value),5,'rgba(98,186,255,.26)')
      dot(x(last.time),y(last.value),2.6,'#a3deff')
    }
    const s = rows[cursor == null ? rows.length-1 : cursor]
    const text = clock(s.time,true) + '   ' + (s.value === null ? '缺测' : number(s.value,3)+' '+unit)
    canvas.setAttribute('aria-valuetext',text)
    canvas.setAttribute('aria-valuenow',cursor == null ? rows.length-1 : cursor)
    if (cursor == null) return
    const cx = x(s.time)
    ctx.lineWidth = 1
    ctx.strokeStyle = '#95cfff'
    ctx.beginPath()
    ctx.moveTo(cx,top)
    ctx.lineTo(cx,bottom)
    ctx.stroke()
    if (s.value !== null) {
      dot(cx,y(s.value),5,'#effaff')
      dot(cx,y(s.value),3,'#168df2')
    }
    ctx.font = '600 12px system-ui,sans-serif'
    const width = Math.min(w,ctx.measureText(text).width+18)
    const bx = Math.max(0,Math.min(w-width,cx-width/2))
    const by = s.value !== null && y(s.value) < (bottom+top)/2 ? bottom-26 : 0
    ctx.fillStyle = '#d5ecff'
    ctx.fillRect(bx,by,width,26)
    ctx.fillStyle = '#08233e'
    ctx.textAlign = 'center'
    ctx.fillText(text,bx+width/2,by+13,width-14)
  }

  function installCursor(view) {
    const canvas = view.canvas
    const select = index => {
      view.cursor = index
      draw(view)
    }
    const inspect = e => {
      if (!view.model || !view.axis) return
      const {left,right,start,span} = view.axis
      const time = start+(e.clientX-canvas.getBoundingClientRect().left-left)/(right-left)*span
      const rows = view.model.rows
      let a = 0, b = rows.length-1
      while (a < b) {
        const mid = (a+b)>>1
        if (rows[mid].time < time) a = mid+1
        else b = mid
      }
      select(a && time-rows[a-1].time < rows[a].time-time ? a-1 : a)
    }
    canvas.onpointerdown = e => {
      if (!e.isPrimary) return
      canvas.setPointerCapture(e.pointerId)
      inspect(e)
    }
    canvas.onpointermove = e => { if (canvas.hasPointerCapture(e.pointerId)) inspect(e) }
    canvas.onpointercancel = canvas.onblur = () => select(null)
    canvas.onkeydown = e => {
      if (!view.model) return
      const last = view.model.rows.length-1
      const current = view.cursor == null ? last : view.cursor
      const keys = {Home:0, End:last, ArrowLeft:Math.max(0,current-1), ArrowRight:Math.min(last,current+1), Escape:null}
      if (Object.prototype.hasOwnProperty.call(keys,e.key)) {
        e.preventDefault()
        select(keys[e.key])
      }
    }
  }

  function create(key) {
    const root = node('div','hn-trend')
    const header = node('div','ht-head')
    const title = node('div','ht-title')
    const name = node('span'), unit = node('small')
    title.append(name,unit)
    const controls = node('div','ht-periods')
    controls.setAttribute('role','group')
    controls.setAttribute('aria-label','历史时段')
    header.append(title,controls)
    const plot = node('div','ht-plot')
    const canvas = node('canvas')
    canvas.tabIndex = 0
    canvas.setAttribute('role','slider')
    canvas.setAttribute('aria-valuemin','0')
    const message = node('div','ht-message')
    message.setAttribute('role','status')
    plot.append(canvas,message)
    const stats = node('dl','ht-stats')
    const readings = ['峰值','谷值','均值'].map(label => {
      const pair = node('div'), value = node('dd')
      pair.append(node('dt','',label),value)
      stats.append(pair)
      return value
    })
    root.append(header,plot,stats)
    const view = {key,root,name,unit,canvas,message,readings,hours:1}
    view.buttons = [1,6,24].map(hours => {
      const button = node('button','',hours+'小时')
      button.type = 'button'
      button.onclick = () => {
        if (view.hours === hours) return
        view.hours = hours
        load(view)
      }
      controls.append(button)
      return button
    })
    installCursor(view)
    if (window.ResizeObserver) {
      view.observer = new ResizeObserver(() => draw(view))
      view.observer.observe(plot)
    }
    charts.set(key,view)
    return view
  }

  function present(view, result) {
    const {model,error,retry} = result
    if (view.result === result) return
    view.result = result
    view.model = model
    view.cursor = null
    view.unit.textContent = model ? model.unit : view.options.point.unit || ''
    view.readings.forEach((el,i) => { el.textContent = model ? number(model.stats[i]) : '—' })
    view.message.hidden = !!model
    view.canvas.hidden = !model
    view.message.textContent = error || ''
    if (retry) {
      const button = node('button','','重试')
      button.type = 'button'
      button.onclick = () => load(view,true)
      view.message.append(button)
    }
    if (model) {
      view.canvas.setAttribute('aria-valuemax',model.rows.length-1)
      draw(view)
    }
  }

  async function request(options,hours) {
    const {point, origin, sample} = options
    const offline = sample !== null
    let data
    if (offline) {
      data = sample && sample[point.id] && sample[point.id][hours]
    } else {
      if (!origin || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(point.id) || point.id.length > 64)
        return {error:'该测点暂无历史记录'}
      const response = await station.request(origin,'history?point='+encodeURIComponent(point.id)+'&hours='+hours)
      if (response.status === 401) return {expired:true,error:'登录已过期'}
      if (response.status === 403) return {error:'没有历史数据查看权限'}
      if ([400,404,409].includes(response.status)) return {error:'该测点暂无历史记录'}
      if (response.status !== 200) return {error:'历史数据读取失败',retry:true}
      data = response.data
    }
    const model = history(data,point)
    return model ? {model} : {error:offline ? '该时段暂无离线样例' : '该时段暂无有效读数'}
  }

  const loading = {error:'正在读取历史数据…'}
  function load(view, force = false) {
    const {options,hours} = view
    const {point} = options
    const id = JSON.stringify([point.id,point.unit,hours])
    view.name.textContent = point.name || point.id
    view.canvas.setAttribute('aria-label',(point.device || '')+' '+(point.name || point.id)+'近'+hours+'小时历史趋势，左右滑动查看读数')
    view.buttons.forEach((button,i) => button.setAttribute('aria-pressed',[1,6,24][i] === hours))
    const hit = cache.get(id)
    const manual = options.manual != null ? options.manual : document.getElementById('interval')?.value === '0'
    const old = view.id === id
    view.id = id
    if (!force && hit && !pending.has(id) && (session.offline || manual || Date.now()-hit.time < 60000)) {
      view.task = null
      present(view,hit.result)
      return
    }
    if (old && view.task && view.task === pending.get(id)) return
    if (!old || !view.model) present(view,loading)
    let task = pending.get(id)
    if (!task) {
      task = request(options,hours).catch(() => ({error:'历史数据读取失败',retry:true}))
      pending.set(id,task)
      task.then(result => {
        if (pending.get(id) !== task) return
        pending.delete(id)
        if (result.expired) { cache.clear(); return }
        cache.set(id,{time:Date.now(),result})
        if (cache.size > 12) cache.delete(cache.keys().next().value)
      })
    }
    view.task = task
    task.then(result => {
      if (view.task !== task || view.id !== id || charts.get(view.key) !== view) return
      view.task = null
      present(view,result)
      if (result.expired && view.root.isConnected && view.options.onUnauthorized) view.options.onUnauthorized()
    })
  }

  function reset() {
    for (const view of charts.values()) {
      if (view.observer) view.observer.disconnect()
      view.root.remove()
    }
    charts.clear()
    pending.clear()
    cache.clear()
    session = null
  }

  function mount(element, options) {
    if (!element || !options || !options.point) return
    const {origin,epoch,key} = options
    const offline = options.sample !== null
    if (!session || origin !== session.origin || epoch !== session.epoch || offline !== session.offline) {
      reset()
      session = {origin,epoch,offline}
    }
    const view = charts.get(key) || create(key)
    view.options = options
    if (view.root.parentNode !== element) {
      element.textContent = ''
      element.append(view.root)
      requestAnimationFrame(() => draw(view))
    }
    load(view)
  }

  function refresh() {
    if (!session || session.offline || document.hidden) return
    if (Date.now()-session.refreshed < 2000) return
    session.refreshed = Date.now()
    cache.clear()
    for (const view of charts.values()) {
      if (view.root.isConnected && view.root.clientWidth) load(view,true)
    }
  }
  if (!window.ResizeObserver) window.addEventListener('resize',() => charts.forEach(draw))
  return {mount,reset,refresh}
})()
