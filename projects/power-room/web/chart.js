import { date, get, validValue, validTime, formatValue } from './model.js'

export const ranges = { recent:'5 分钟', 1:'1 小时', 6:'6 小时', 24:'24 小时', 168:'7 天' }

export async function historySeries(point, range) {
  const recent = range === 'recent'
  const result = await get('history', { point: point.id, ...(recent ? {hours:1,recent:1} : {hours:range}) })
  if (result.point !== point.id || result.unit !== point.unit || !Array.isArray(result.samples)) throw Error()
  const end = result.samples.at(-1)?.time
  if (!validTime(end)) return []
  const start = end - (recent ? 300000 : Number(range)*3600000)
  const samples = recent && Array.isArray(result.recent) ? result.recent : result.samples
  const rows = samples.filter(s => validTime(s?.time) && s.time >= start && s.time <= end)
    .map(s => ({ time:s.time, value: validValue(point,s.value) ? s.value : null }))
    .sort((a,b) => a.time - b.time)
  const valid = rows.filter(s => s.value !== null)
  return { rows, valid, start, end, point, range, recent }
}

export function stats(series) {
  const { valid, point } = series
  const values = valid.map(s => s.value)
  const label = v => formatValue(point,v) + ' ' + point.unit
  const metrics = point.key === 's' ? [
    ['合闸样本',values.filter(v => v===1).length], ['分闸样本',values.filter(v => v===0).length]
  ] : [
    ['最高值',label(Math.max(...values))], ['最低值',label(Math.min(...values))],
    ['平均值',label(values.reduce((a,b) => a+b,0) / values.length)]
  ]
  metrics.unshift(['最近有效值', label(values.at(-1))])
  return metrics.map(([k,v]) => `<div><span>${k}</span><strong>${v}</strong></div>`).join('')
}

// Scale against the requested time window. A failed sample always breaks the trace.
export function plot(box, series, compact) {
  const { point, valid, rows, start, end, recent, range } = series
  const discrete = point.key === 's'
  const values = valid.map(s => s.value)
  const max = Math.max(...values), min = Math.min(...values)
  const pad = Math.max((max - min)*0.14, Math.pow(10,-point.digits))
  const hi = discrete ? 1 : max + pad, lo = discrete ? 0 : min - pad
  const ticks = discrete ? 1 : 4
  const digits = Math.max(point.digits, Math.ceil(Math.log10(ticks/(hi-lo))))
  const canvas = document.createElement('canvas')
  canvas.tabIndex = 0
  canvas.setAttribute('aria-label', point.name + '历史趋势，方向键读取样本')
  const tip = document.createElement('output')
  tip.hidden = true
  box.replaceChildren(canvas, tip)
  let cursor = -1, left, width
  function draw() {
    const w = box.clientWidth, h = box.clientHeight
    const scale = window.devicePixelRatio || 1
    canvas.width = w*scale
    canvas.height = h*scale
    const ctx = canvas.getContext('2d')
    ctx.scale(scale,scale)
    ctx.font = '12px "Segoe UI","Microsoft YaHei",sans-serif'
    const labels = Array.from({length:ticks+1}, (_,i) => discrete ? formatValue(point, i)
      : (lo + (hi-lo)*i/ticks).toFixed(digits))
    left = Math.max(...labels.map(s => ctx.measureText(s).width)) + 10
    width = w - left - 6
    const height = h - 42
    const X = t => left + width*(t-start)/(end-start)
    const Y = v => 12 + height*(hi-v)/(hi-lo)
    ctx.textAlign = 'right'
    ctx.fillStyle = '#9cadaf'
    ctx.strokeStyle = '#344552'
    ctx.setLineDash([3,4])
    labels.forEach((s,i) => {
      const y = 12 + height*(1-i/ticks)
      ctx.fillText(s,left-10,y+4)
      ctx.beginPath()
      ctx.moveTo(left,y)
      ctx.lineTo(w-4,y)
      ctx.stroke()
    })
    const n = Math.max(2,Math.min(8,Math.floor(width/88)))
    for (let i=0;i<=n;i++) {
      ctx.textAlign = i===0 ? 'left' : i===n ? 'right' : 'center'
      ctx.fillText(date(start+Math.round((end-start)*i/n),range==='168'?'day':recent?'clock':'hm'),left+width*i/n,h-5)
    }
    ctx.setLineDash([])
    ctx.lineWidth = compact ? 1.6 : 2
    ctx.lineJoin = 'round'
    ctx.strokeStyle = '#61c4fa'
    const fill = ctx.createLinearGradient(0,12,0,h-30)
    fill.addColorStop(0,'rgba(79,181,239,.23)')
    fill.addColorStop(1,'rgba(79,181,239,.01)')
    const segment = []
    function finish() {
      if (!segment.length) return
      const first = segment[0]
      ctx.beginPath()
      ctx.moveTo(X(first.time), Y(first.value))
      if (segment.length === 1) {
        ctx.arc(X(first.time),Y(first.value),2,0,2*Math.PI)
        ctx.fillStyle = ctx.strokeStyle
        ctx.fill()
      } else {
        for (let i=1;i<segment.length;i++) {
          const row = segment[i]
          if (discrete) ctx.lineTo(X(row.time),Y(segment[i-1].value))
          ctx.lineTo(X(row.time),Y(row.value))
        }
        ctx.stroke()
        ctx.lineTo(X(segment.at(-1).time), h-30)
        ctx.lineTo(X(first.time), h-30)
        ctx.fillStyle = fill
        ctx.fill()
      }
      segment.length = 0
    }
    for (const row of rows) {
      if (row.value === null || (recent && row.time - segment.at(-1)?.time > 8000)) finish()
      if (row.value !== null) segment.push(row)
    }
    finish()
    const active = rows[cursor]
    tip.hidden = !active
    if (!active) return
    const x = X(active.time)
    ctx.strokeStyle = '#94b8ce'
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(x,12)
    ctx.lineTo(x,h-30)
    ctx.stroke()
    if (active.value !== null) {
      ctx.fillStyle = '#e1f7ff'
      ctx.beginPath()
      ctx.arc(x,Y(active.value),4,0,2*Math.PI)
      ctx.fill()
    }
    tip.textContent = date(active.time,compact ? 'clock':'full') + '   ' +
      (active.value === null ? '无数据' : formatValue(point,active.value) + ' ' + point.unit)
    tip.style.left = Math.max(0,Math.min(x+8,w-tip.offsetWidth))+'px'
  }
  const observer = new ResizeObserver(draw)
  observer.observe(box)
  canvas.onpointermove = e => {
    const time = start + (end-start)*(e.offsetX-left)/width
    cursor = rows.reduce((best,s,i) => Math.abs(s.time-time) < Math.abs(rows[best].time-time) ? i : best, 0)
    draw()
  }
  canvas.onblur = canvas.onpointerleave = () => { cursor = -1; draw() }
  canvas.onkeydown = e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    cursor = Math.max(0,Math.min(rows.length-1,(cursor<0 ? rows.length-1 : cursor) + (e.key==='ArrowLeft' ? -1 : 1)))
    draw()
  }
  return () => observer.disconnect()
}
