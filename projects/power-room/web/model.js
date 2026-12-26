export const cabinets = [
  ['hv-in', 'AH01', '高压进线柜', 'QF11'],
  ['hv-pt', 'AH02', 'PT 柜', 'FU12'],
  ['hv-t1', 'AH03', '主变馈线柜', 'QF13'],
  ['hv-spare', 'AH04', '高压备用柜', 'QF14'],
  ['in1', 'AA01', '低压进线柜', 'QF01'],
  ['out1', 'AA02', '动力出线柜', 'QF02'],
  ['out2', 'AA03', '照明出线柜', 'QF03'],
  ['out3', 'AA04', '空调出线柜', 'QF04'],
  ['out4', 'AA05', '低压备用柜', 'QF05']
].map(([id, code, name, tag]) => ({ id, code, name, tag, hv: code.startsWith('AH') }))

const spec = {
  s: ['开关状态', '', 0], p: ['有功功率', 'kW', 1], q: ['无功功率', 'kvar', 3],
  kva: ['视在功率', 'kVA', 3], pf: ['功率因数', '', 3], f: ['频率', 'Hz', 3],
  u: ['线电压', 'V', 1], i: ['电流', 'A', 1], temp: ['设备温度', '℃', 1],
  thdu: ['电压总谐波畸变率', '%', 2], thdi: ['电流总谐波畸变率', '%', 2],
  unbu: ['三相电压不平衡度', '%', 2], unbi: ['三相电流不平衡度', '%', 2]
}
for (const phase of ['a','b','c']) {
  spec['i' + phase] = [phase.toUpperCase() + ' 相电流', 'A', 1]
  spec['u' + phase] = [phase.toUpperCase() + ' 相电压', 'V', 2]
}
for (const pair of ['ab','bc','ca']) {
  spec['u' + pair] = [pair.toUpperCase() + ' 线电压', 'kV', 2]
  spec['v' + pair] = [pair.toUpperCase() + ' 线电压', 'V', 2]
}
// This deployment has a fixed drawing and register set. Keep missing registers visible.
const common = 's p i ia ib ic q kva pf f temp thdi'
export const points = cabinets.flatMap(c => {
  const keys = c.id === 'hv-pt' ? 'uab ubc uca f temp thdu'
    : c.hv ? common : common + ' ua ub uc vab vbc vca thdu unbu unbi' + (c.id === 'in1' ? ' u' : '')
  return keys.split(' ').map(key => {
    const [name, unit, precision] = spec[key]
    return { id: c.id + '.' + key, key, cabinet: c, name, unit, digits: c.hv && unit === 'A' ? 2 : precision }
  })
})
export const catalog = new Map(points.map(p => [p.id, p]))
export const levels = ['未知', '普通', '严重', '紧急']
export const esc = text => String(text).replace(/[&<>"']/g, ch =>
  ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[ch])
export const validTime = t => Number.isSafeInteger(t) && t > 0 && t < 8640000000000000
export function date(t, format = 'full') {
  if (!validTime(t)) return '—'
  const d = new Date(t)
  const [mo,day,h,m,s] = [d.getMonth()+1,d.getDate(),d.getHours(),d.getMinutes(),d.getSeconds()]
    .map(x => String(x).padStart(2, '0'))
  const clock = h + ':' + m + ':' + s
  if (format === 'clock') return clock
  if (format === 'hm') return clock.slice(0,5)
  if (format === 'day') return mo + '-' + day
  return d.getFullYear() + '-' + mo + '-' + day + ' ' + clock
}
export function validValue(p, v) {
  if (!Number.isFinite(v) || Math.abs(v) >= 1e9) return false
  if (p.key === 's') return v === 0 || v === 1
  if (p.key === 'pf') return Math.abs(v) <= 1
  return ['p','q','temp'].includes(p.key) || v >= 0
}
export function formatValue(p, value) {
  if (!validValue(p, value)) return '—'
  if (p.key === 's') return value === 1 ? '合闸' : '分闸'
  return value.toFixed(p.digits)
}
export async function get(path, query = {}) {
  const url = new URL('/api/' + path, location.origin)
  url.search = new URLSearchParams(query)
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(7000) })
  if (response.status===401 || response.status===403) window.dispatchEvent(new Event('session-check'))
  if (!response.ok) throw Error('HTTP ' + response.status)
  return response.json()
}
export function snapshot(data) {
  const d = data?.delivery
  const now = Date.now()
  const staleMs = Number.isFinite(d?.staleMs) && d.staleMs > 0 ? d.staleMs : 15000
  const fresh = t => validTime(t) && now - t <= staleMs && t - now <= staleMs
  const ok = Array.isArray(data?.points)
  const status = data === undefined ? '正在连接' : !ok ? '连接失败'
    : d?.connected === false ? '网关离线' : data.scenario === 'offline' ? '站点离线' : !fresh(data.timestamp) ? '数据超时'
    : !data.points.some(p => catalog.has(p?.id)) ? '暂无数据' : '网关在线'
  const online = status === '网关在线'
  const values = new Map(ok ? data.points.filter(x => catalog.has(x?.id)).map(x => [x.id, x]) : [])
  const rows = points.map(p => {
    const raw = values.get(p.id)
    const quality = !online ? status : !raw ? '缺失' : !['good','alarm'].includes(raw.quality) ? '失效'
      : !fresh(raw.time) ? '超时' : raw.unit !== p.unit || !validValue(p, raw.value) ? '无效'
      : raw.quality === 'alarm' ? '告警' : '正常'
    const value = quality === '正常' || quality === '告警' ? raw.value : null
    return { ...p, quality, value, time: raw?.time, text: formatValue(p, value) }
  })
  const dict = new Map(rows.map(p => [p.id, p]))
  return { status, online, simulation: data?.source === 'simulation' || d?.mode === 'simulation',
    time: data?.timestamp, rows, bad: rows.filter(p => p.quality !== '正常'), point: id => dict.get(id) }
}
export function alarmList(data) {
  if (!Array.isArray(data?.events)) return null
  return data.events.filter(e => e && (catalog.has(e.pointId) ||
    (e.pointId === null && e.message === '站级通信中断，测点停止更新')))
    .map(e => ({...e, level:[1,2,3].includes(e.level)?e.level:0}))
    .sort((a,b) => b.start - a.start)
}
