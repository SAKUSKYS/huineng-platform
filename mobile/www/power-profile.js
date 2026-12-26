'use strict'

// Time-weighted kW readings. As in src/energy.ts, do not bridge missing buckets.
window.powerProfile = (() => {
  const hour = 3600000
  const periods = [1,6,24]
  const step = {1:10000,6:60000,24:240000}
  const fmt = value => value == null ? '—' : String(+value.toFixed(2))
  const stamp = t => date(t,true).slice(5,16).replace('-','/')
  const percent = fraction => fraction > .999 && fraction < 1 ? '>99.9%' :
    fraction > 0 && fraction < .001 ? '<0.1%' : Math.floor(fraction * 1000)/10+'%'
  let active

  function calculate(data, hours) {
    const storage = /^ess\d+\.p$/.test(data.point)
    const byTime = new Map()
    for (const item of data.samples) {
      if (item && Number.isSafeInteger(item.time) && item.time > 0 && item.time <= 8640000000000000)
        byTime.set(item.time,Number.isFinite(item.value) ? item.value : null)
    }
    const times = Array.from(byTime.keys()).sort((a,b) => a-b)
    if (!times.length) return null
    const end = times[times.length-1]
    const start = end-hours*hour
    const maxGap = Number.isFinite(data.stepMs) && data.stepMs > 0 ? data.stepMs : step[hours]
    function summarize(from,to) {
      let covered = 0, energy = 0, high = null, low = null, charge = 0, discharge = 0
      function observe(time,value) {
        if (!high || value > high.value) high = {time,value}
        if (!low || value < low.value) low = {time,value}
      }
      for (let i = 1; i < times.length; i++) {
        const a = times[i-1], b = times[i]
        if (a >= to) break
        // Push buckets retain actual acquisition timestamps. Even 10.044 s
        // between consecutive 10 s buckets is continuous. Nulls still split runs.
        const gap = data.transport === 'push'
          ? Math.floor(b/maxGap)-Math.floor(a/maxGap) > 1
          : b-a > maxGap
        if (b <= from || gap) continue
        const x = byTime.get(a), y = byTime.get(b)
        if (x == null || y == null) continue
        const l = Math.max(a,from), r = Math.min(b,to)
        const v = x+(y-x)*((l-a)/(b-a)), w = x+(y-x)*((r-a)/(b-a))
        const duration = (r-l)/hour
        // The storage service assigns each interval its initial signed power.
        if (storage) {
          charge += Math.max(0,-x)*duration
          discharge += Math.max(0,x)*duration
          energy += x*duration
          observe(l,x)
        } else {
          energy += (v+w)/2 * duration
          observe(l,v)
          observe(r,w)
        }
        covered += r-l
      }
      return {from,to,high,low,storage,charge,discharge,coverage:covered/(to-from),energy:covered ? energy : null,
        mean:covered ? energy*hour/covered : null}
    }
    const total = summarize(start,end)
    const span = (end-start)/12
    total.buckets = Array.from({length:12},(_,i) => summarize(start+i*span,start+(i+1)*span))
    return total
  }

  function metric(label,value,unit,extra) {
    const item = el('div','lp-metric')
    item.append(el('small','',label),el('b','',value))
    if (unit && value !== '—') item.append(el('span','',unit))
    if (extra) item.append(el('small','',extra))
    return item
  }
  function renderData(view,summary,refresh) {
    const root = view.body
    root.textContent = ''
    const {energy,mean,high,low,buckets,coverage} = summary
    const head = el('div','lp-head')
    const net = summary.storage || low.value < 0
    const solar = /^pv\d+\.p$/.test(view.point.id)
    if (summary.storage) {
      head.append(metric('充入电量估算',fmt(summary.charge),'kWh'),metric('放出电量估算',fmt(summary.discharge),'kWh'))
    } else head.append(metric(net ? '净电量估算' : solar ? '发电量估算' : '电量估算',fmt(energy),'kWh'),
      metric('有效时段均值',fmt(mean),'kW'))
    const range = el('div','lp-range')
    range.append(el('span','',stamp(summary.from)+' – '+stamp(summary.to)),el('span',coverage<.95 ? 'warn':'ok','覆盖 '+percent(coverage)))
    const plot = el('div','lp-plot')
    const chart = el('div','lp-columns')
    const top = Math.max(0,...buckets.map(b=>b.mean || 0))
    const bottom = Math.min(0,...buckets.map(b=>b.mean || 0))
    const span = top-bottom || 1
    const zero = bottom === 0 ? 99 : top === 0 ? 1 : top/span*98+1
    const label = el('div','lp-caption')
    label.append(el('b','','时段平均功率'),el('small','',({1:'5 分钟',6:'30 分钟',24:'2 小时'})[view.hours]+' · kW'))
    const detail = el('div','lp-detail')
    detail.setAttribute('role','status')
    function inspect(i) {
      view.selected = i
      for (let j = 0; j < chart.children.length; j++) chart.children[j].setAttribute('aria-pressed',String(j === i))
      const b = buckets[i]
      detail.textContent = ''
      detail.append(el('span','',date(b.from).slice(0,5)+' – '+date(b.to).slice(0,5)),
        el('strong','',b.mean == null ? '缺测' : fmt(b.mean)+' kW'),el('small','','覆盖 '+percent(b.coverage)))
    }
    for (const [i,b] of buckets.entries()) {
      const mark = button('lp-mark','',() => inspect(i))
      mark.setAttribute('aria-label',stamp(b.from)+' 至 '+stamp(b.to)+'，'+(b.mean == null?'缺测':fmt(b.mean)+' 千瓦'))
      const svg = document.createElementNS('http://www.w3.org/2000/svg','svg')
      svg.setAttribute('viewBox','0 0 16 100')
      svg.setAttribute('preserveAspectRatio','none')
      svg.setAttribute('aria-hidden','true')
      const bar = document.createElementNS(svg.namespaceURI,'rect')
      const size = Math.max(1.8,Math.abs(b.mean)/span*98)
      const y = b.mean < 0 ? Math.min(zero,100-size) : Math.max(0,zero-size)
      for (const [key,value] of Object.entries({x:2,width:12,y,height:size,rx:1.6})) bar.setAttribute(key,value)
      bar.setAttribute('class',b.mean == null ? 'lp-missing' : b.mean < 0 ? 'lp-minus' : 'lp-plus')
      svg.append(bar)
      mark.append(svg)
      chart.append(mark)
      if (!refresh && b.mean && bar.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        bar.style.transformBox = 'fill-box'
        bar.style.transformOrigin = b.mean > 0 ? 'center bottom' : 'center top'
        bar.animate([{transform:'scaleY(.01)'},{transform:'scaleY(1)'}],
          {duration:380,delay:i*16,easing:'cubic-bezier(.2,.76,.22,1)',fill:'backwards'})
      }
    }
    const ticks = el('div','lp-axis')
    for (const i of [0,3,6,9,12]) ticks.append(el('span','',date(i === 12 ? summary.to : buckets[i].from).slice(0,5)))
    let last = 11
    while (last && buckets[last].mean == null) last--
    inspect(view.selected == null ? last : view.selected)
    plot.append(label,chart,ticks,detail)
    const stats = el('div','lp-summary')
    stats.append(metric('峰值',fmt(high.value),'kW',stamp(high.time)),
      metric('谷值',fmt(low.value),'kW',stamp(low.time)),
      metric('峰谷差',fmt(high.value-low.value),'kW'))
    if (summary.storage) stats.append(metric('净放出电量',fmt(energy),'kWh'))
    else if (!net && !solar && high.value > 0) stats.append(metric('负荷率',percent(Math.min(1,mean/high.value))))
    else stats.append(metric('覆盖时长',fmt(coverage*view.hours),'h'))
    root.append(head,range,plot,stats)
  }

  async function load(view,refresh = false) {
    const {options,point,hours} = view
    const version = ++view.version
    view.requested = Date.now()
    if (!refresh) {
      view.selected = null
      view.body.textContent = ''
      view.body.append(el('p','empty','正在读取历史数据…'))
    }
    view.buttons.forEach((b,i)=>b.setAttribute('aria-pressed',String(periods[i] === hours)))
    let data, error
    if (options.sample) {
      const records = options.sample[point.id]
      data = records && records[hours]
      if (!data) error = '该测点暂无离线历史'
    } else {
      const r = await station.request(options.origin,'history?point='+encodeURIComponent(point.id)+'&hours='+hours)
      if (r.status === 401) return options.onUnauthorized()
      if (r.status === 403) error = '没有历史数据查看权限'
      else if (r.status !== 200) error = '历史数据读取失败'
      else data = r.data
    }
    if (view !== active || view.version !== version) return
    if (!error && (!data || data.point !== point.id || data.unit !== 'kW' || !Array.isArray(data.samples))) error = '历史数据不匹配'
    const summary = error ? null : calculate(data,hours)
    if (!summary || !summary.coverage) {
      view.body.textContent = ''
      view.body.append(el('p','empty',error || '该时段缺少连续有效采样'))
      return
    }
    renderData(view,summary,refresh)
  }

  function reset() {
    if (active) active.host.textContent = ''
    active = null
  }
  function mount(host,options) {
    const points = options.points.filter(p=>p.unit === 'kW' && p.id.length <= 64 && /^[\w-]+\.[\w-]+$/.test(p.id))
    if (!points.length) { reset(); host.textContent = '当前站点暂无可分析的功率测点'; return }
    if (!active) {
      host.textContent = ''
      const select = el('select','lp-select')
      select.setAttribute('aria-label','功率测点')
      const picker = el('div','lp-picker')
      const periodsBox = el('div','lp-periods')
      const view = active = {host,select,body:el('div','lp-body'),hours:1,version:0}
      view.buttons = periods.map(hours => {
        const b = button('',hours+'小时',()=>{
          if (view.hours !== hours) { view.hours = hours; load(view) }
        })
        periodsBox.append(b)
        return b
      })
      select.onchange = () => {
        view.point = view.options.points.find(p=>p.id === select.value)
        if (view.point) load(view)
      }
      picker.append(select,periodsBox)
      host.append(picker,view.body)
    }
    const view = active
    const force = view.options && view.options.refresh !== options.refresh
    view.options = options
    const key = JSON.stringify(points.map(p=>[p.id,p.name,p.device]))
    if (key !== view.key) {
      view.key = key
      view.select.textContent = ''
      for (const p of points) view.select.add(new Option((p.device || p.id)+' · '+p.name,p.id))
      view.point = points.find(p=>view.point && p.id === view.point.id) || primaryPoint(points)
      view.select.value = view.point.id
      load(view)
    } else if (!options.sample && (force || (!options.manual && Date.now()-view.requested >= 60000))) load(view,true)
  }
  return {mount,reset,calculate}
})()
