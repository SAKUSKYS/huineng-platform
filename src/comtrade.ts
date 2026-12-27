/** Browser-only COMTRADE split files. Keep raw record names and samples out of URLs and storage. */
export const CFG_MAX = 256 * 1024
export const DAT_MAX = 16 * 1024 * 1024
const MAX_ROWS = 250_000
const MAX_CELLS = 5_000_000

export type Side = 'native'|'P'|'S'
export type Analog = {
  id:number; name:string; phase:string; unit:string; a:number; b:number; skew:number
  primary:number|null; secondary:number|null; side:'P'|'S'|null; missing:number; values:Float64Array
}
export type Digital = {id:number; name:string; values:Uint8Array; changes:number}
export type Recording = {
  station:string; device:string; revision:string; type:string; encoding:string; analog:Analog[]; digital:Digital[]
  frequency:number; rates:{rate:number;end:number}[]; count:number; time:Float64Array; start:string
  trigger:number|null; notices:string[]
}

function check(test:unknown, message:string):asserts test {
  if (!test) throw new Error(message)
}

function numeric(raw:string, label:string) {
  check(raw && raw.length <= 32 && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) &&
    Number.isFinite(+raw), label + '无效')
  return +raw
}
function integer(raw:string, label:string) {
  check(/^\d{1,13}$/.test(raw), label + '无效')
  return +raw
}

function date(fields:string[], label:string) {
  const raw = fields.join(' ')
  if (/^[0/ .:]*$/.test(raw)) return null
  const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?$/.exec(raw)
  check(parts, label + '格式无效')
  const [,d,m,y,h,min,s,frac=''] = parts
  const origin = Date.UTC(+y,+m-1,+d,+h,+min,+s)
  const instant = new Date(origin)
  check(instant.getUTCFullYear() === +y && instant.getUTCMonth() === +m-1 && instant.getUTCDate() === +d &&
    +h <= 23 && +min < 60 && +s < 60, label + '无效')
  return {raw, origin, fraction:Number('0.'+frac)*1000, nano:frac.length > 6}
}

function config(buffer:ArrayBuffer) {
  check(buffer.byteLength && buffer.byteLength <= CFG_MAX,'CFG 应为非空文件，最大 256 KB')
  let text:string
  let encoding = 'UTF-8'
  try {
    text = new TextDecoder('utf-8',{fatal:true}).decode(buffer)
  } catch {
    encoding = 'GB18030'
    try { text = new TextDecoder('gb18030',{fatal:true}).decode(buffer) }
    catch { throw new Error('CFG 字符编码不支持，请转成 UTF-8') }
  }
  const lines = text.trim().split(/\r\n?|\n/)
  let index = 0
  function next() {
    const row = lines[index++]
    check(row && row.length <= 4096,'CFG 第 '+index+' 行缺失或过长')
    return row.split(',').map(v => v.trim())
  }
  const [station,device,revision] = next()
  check(revision === '1999' || revision === '2013','仅支持 1999 / 2013 版 CFG + DAT')
  const [total,a,d] = next()
  check(/^\d+A$/i.test(a) && /^\d+D$/i.test(d),'CFG 通道计数无效')
  const na = +a.slice(0,-1), nd = +d.slice(0,-1)
  check(na+nd === integer(total,'通道总数') && na >= 1 && na <= 128 && nd <= 256,
    '请核对通道总数，支持 1–128 路模拟量、最多 256 路开关量')
  const analog:Analog[] = []
  const digital:Digital[] = []
  const notices:string[] = []
  for (let i=1; i<=na; i++) {
    const values = next()
    check(values.length >= 10 && integer(values[0],'模拟量通道序号') === i,'CFG 模拟量序号或字段不完整')
    const [,name,phase,,unit,scale,offset,skew,low,high,p,s,ps] = values
    const factor = numeric(scale,'比例系数')
    check(factor !== 0 && Math.abs(factor) <= 1e40,'比例系数超出范围')
    if (low && high) check(numeric(low,'下限') <= numeric(high,'上限'),'CFG 模拟量上下限颠倒')
    const side = ps?.toUpperCase()
    check(!side || side === 'P' || side === 'S','CFG 变比侧别应为 P 或 S')
    const primary = p ? numeric(p,'一次额定值') : null
    const secondary = s ? numeric(s,'二次额定值') : null
    if (primary && secondary && primary > 0 && secondary > 0) {
      const ratio = primary/secondary
      check(ratio >= 1e-12 && ratio <= 1e12,'变比超出范围')
    }
    analog.push({id:i,name:name || 'A'+i,phase,unit,a:factor,b:numeric(offset,'偏置'),
      skew:skew ? numeric(skew,'偏移时间') : 0,primary,secondary,side:side==='P' || side==='S' ? side : null,
      missing:0,values:new Float64Array()})
  }
  for (let i=1; i<=nd; i++) {
    const values = next()
    check(integer(values[0],'开关量通道序号') === i && values.length >= 5 && /^[01]$/.test(values[4]),
      'CFG 开关量序号或状态配置无效')
    digital.push({id:i,name:values[1] || 'D'+i,values:new Uint8Array(),changes:0})
  }
  const frequency = numeric(next()[0],'系统频率')
  check(frequency > 0 && frequency <= 1e5,'系统频率超出范围')
  const bands = integer(next()[0],'采样率段数')
  check(bands <= 32,'最多支持 32 段采样率')
  const rates = []
  let count = 0
  for (let i=0; i<Math.max(1,bands); i++) {
    const entry = next()
    const rate = numeric(entry[0],'采样率')
    const end = integer(entry[1],'末样点序号')
    check((bands ? rate >= .0001 && rate <= 1e9 : rate === 0) && end > count,'采样率或分段末序号无效')
    rates.push({rate,end})
    count = end
  }
  check(count >= 2 && count <= MAX_ROWS && count*(na+nd) <= MAX_CELLS,'仅支持 2–250000 帧，通道采样总量最多 500 万')
  const start = date(next(),'起始时间')
  const trigger = date(next(),'触发时间')
  const type = next()[0].toUpperCase()
  check(['ASCII','BINARY','BINARY32','FLOAT32'].includes(type),'DAT 类型不支持')
  const multiple = numeric(next()[0],'时间倍率')
  check(multiple > 0 && multiple <= 1e12,'时间倍率超出范围')
  if (analog.some(ch => ch.skew !== 0)) notices.push('通道含时偏，按原始样点对齐，未校正通道时差')
  if (!start || !trigger) notices.push('未提供完整触发时间')
  const data:Recording = {station,device,revision,type,encoding,analog,digital,frequency,rates,
    count,time:new Float64Array(count),start:start?.raw ?? '',
    trigger:start && trigger ? trigger.origin-start.origin + trigger.fraction-start.fraction : null, notices}
  return {data,tick:multiple/(start?.nano || trigger?.nano ? 1e6 : 1e3)}
}

export function parseRecording(cfg:ArrayBuffer, dat:ArrayBuffer):Recording {
  check(dat.byteLength && dat.byteLength <= DAT_MAX,'DAT 应为非空文件，最大 16 MB')
  const {data,tick} = config(cfg)
  const {analog,digital,time,count,type,rates,notices} = data
  const na = analog.length, nd = digital.length
  for (const ch of analog) ch.values = new Float64Array(count)
  for (const ch of digital) ch.values = new Uint8Array(count)
  const uniform = rates[0].rate > 0
  let band = 0, supplied = 0, lastStamp = -1, missing = 0
  let mismatch = false
  function clock(i:number, serial:number, stamp:number|null) {
    check(serial === i+1,'DAT 第 '+(i+1)+' 帧序号不连续')
    if (i >= rates[band].end) band++
    const rate = rates[band].rate
    if (uniform) time[i] = i ? time[i-1]+1000/rate : 0
    if (stamp === null) {
      check(uniform,'无固定采样率时必须提供逐帧时标')
      return
    }
    const actual = stamp*tick
    check(actual >= 0 && actual <= Number.MAX_SAFE_INTEGER && actual >= lastStamp,'DAT 时标倒退或越界')
    if (stamp || lastStamp > 0) supplied++
    if (uniform) {
      if (Math.abs(actual-time[i]) > Math.max(tick*2,500/rate)) mismatch = true
    } else {
      check(actual > lastStamp,'非固定采样率时标必须严格递增')
      time[i] = actual
    }
    lastStamp = actual
  }
  function analogAt(i:number,ch:Analog,value:number|null) {
    if (value === null) {
      ch.values[i] = NaN
      ch.missing++
      missing++
      return
    }
    const physical = ch.a*value+ch.b
    check(Number.isFinite(physical) && Math.abs(physical) <= 1e80,'DAT 模拟量越界')
    ch.values[i] = physical
  }
  function digitalAt(i:number,ch:Digital,value:number) {
    check(value === 0 || value === 1,'DAT 开关量应为 0 或 1')
    if (i && ch.values[i-1] !== value) ch.changes++
    ch.values[i] = value
  }
  if (type === 'ASCII') {
    const text = new TextDecoder().decode(dat).trim()
    let offset = 0
    for (let i=0; i<count; i++) {
      const lf = text.indexOf('\n',offset)
      const end = lf < 0 ? text.length : lf
      check(offset < text.length && end-offset <= 16384,'DAT 第 '+(i+1)+' 帧缺失或过长')
      const fields = text.slice(offset,end).trim().split(',').map(v => v.trim())
      check(fields.length === 2+na+nd,'DAT 第 '+(i+1)+' 帧通道数不符')
      clock(i,integer(fields[0],'帧号'),fields[1] ? integer(fields[1],'时标') : null)
      for (let j=0; j<na; j++) {
        const value = fields[j+2]
        analogAt(i,analog[j],value ? numeric(value,'DAT 模拟量') : null)
      }
      for (let j=0; j<nd; j++) digitalAt(i,digital[j],integer(fields[2+na+j],'开关量'))
      offset = end+1
    }
    check(offset >= text.length,'DAT 行数超过 CFG 声明样点数')
  } else {
    const width = type === 'BINARY' ? 2 : 4
    const stride = 8+width*na+2*Math.ceil(nd/16)
    check(stride*count === dat.byteLength,'DAT 文件长度与 CFG 样点数或通道数不符')
    const view = new DataView(dat)
    for (let i=0; i<count; i++) {
      const pos = i*stride
      const stamp = view.getUint32(pos+4,true)
      clock(i,view.getUint32(pos,true),stamp === 0xffffffff ? null : stamp)
      for (let j=0; j<na; j++) {
        const k = pos+8+j*width
        let value:number
        if (type === 'FLOAT32') {
          value = view.getFloat32(k,true)
          if (Number.isNaN(value) || view.getUint32(k,true) === 0xff7fffff) {
            analogAt(i,analog[j],null)
            continue
          }
        } else {
          value = width === 2 ? view.getInt16(k,true) : view.getInt32(k,true)
          if (value === (width === 2 ? -32768 : -2147483648)) {
            analogAt(i,analog[j],null)
            continue
          }
        }
        analogAt(i,analog[j],value)
      }
      for (let j=0; j<nd; j++) {
        const bits = view.getUint16(pos+8+na*width+2*Math.floor(j/16),true)
        digitalAt(i,digital[j],(bits >>> (j%16)) & 1)
      }
    }
  }
  if (uniform && !supplied) notices.push('DAT 未提供可用时标，按 CFG 采样率定位')
  else if (uniform && mismatch) notices.push('DAT 时标与采样率有偏差，采用 CFG 采样率')
  if (missing) notices.push('缺失模拟量 '+missing+' 个，缺测段已断开')
  if (data.trigger !== null && (data.trigger < time[0] || data.trigger > time[count-1]+1e-6)) {
    notices.push('触发时间不在录波范围内')
    data.trigger = null
  }
  return data
}

export function scale(ch:Analog, side:Side) {
  if (side === 'native' || ch.side === side) return 1
  if (!ch.side || !ch.primary || !ch.secondary || ch.primary <= 0 || ch.secondary <= 0) return null
  return side === 'P' ? ch.primary/ch.secondary : ch.secondary/ch.primary
}

export function nearest(times:Float64Array, ms:number) {
  let lo = 0, hi = times.length-1
  while (lo < hi) {
    const mid = (hi+lo) >>> 1
    if (times[mid] < ms) lo = mid+1
    else hi = mid
  }
  return lo && ms-times[lo-1] <= times[lo]-ms ? lo-1 : lo
}

/** Min/max envelope per pixel keeps short excursions visible when zoomed out. */
export function trace(values:Float64Array|Uint8Array,time:Float64Array,first:number,last:number,factor:number) {
  const digital = values instanceof Uint8Array
  let low = Infinity, high = -Infinity, total = 0, valid = 0
  for (let i=first; i<=last; i++) {
    const v = values[i]*factor
    if (!Number.isFinite(v)) continue
    low = Math.min(low,v)
    high = Math.max(high,v)
    total += v*v
    valid++
  }
  const rms = valid && valid === last-first+1 ? Math.sqrt(total/valid) : null
  const extent = Math.max(Math.abs(low),Math.abs(high)) || 1
  const y = (n:number) => digital ? 74-58*n : 45-39*n/extent
  const length = time[last]-time[first]
  let column = -1, bottom = 0, top = 0, from = 0, to = 0, gap = true, path = ''
  let hasValue = false, broken = false
  function flush() {
    if (!hasValue) return
    path += (gap ? 'M' : digital ? 'H' : 'L')+column+(digital && !gap ? 'V' : ' ')+from.toFixed(2)
    if (bottom !== top) path += 'V'+bottom.toFixed(2)+'V'+top.toFixed(2)+'V'+to.toFixed(2)
    gap = false
  }
  for (let i=first; i<=last; i++) {
    const v = values[i]*factor
    const x = Math.round((time[i]-time[first])/length*1000)
    if (x !== column) {
      flush()
      column = x
      hasValue = false
      gap ||= broken
      broken = false
    }
    if (!Number.isFinite(v)) {
      broken = gap = true
      continue
    }
    const pos = y(v)
    if (!hasValue) {
      hasValue = true
      from = bottom = top = pos
    }
    bottom = Math.min(bottom,pos)
    top = Math.max(top,pos)
    to = pos
  }
  flush()
  return {path,rms,valid,low:valid ? low : null,high:valid ? high : null}
}
