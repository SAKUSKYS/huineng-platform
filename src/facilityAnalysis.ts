import { HOUR, type Span } from './energy'
import type { Point } from './model'
import type { HistorySample } from './useMonitoringFeed'

type Field = { key: string; name: string; unit: string; hint?: string }
type Spec = {
  name: string; fields: Field[]; indicator: string; indicatorUnit: string
  output: string; outputUnit: string; quantity: string; quantityUnit: string
  formula: string; scope: string; lower: boolean
}
export type Facility = 'cooling' | 'motor' | 'charging' | 'air' | 'water' | 'data'
export type Assignment = Record<string,string>
const power = (name: string, hint?: string): Field => ({key:'input',name,unit:'kW',hint})
export const facilities: Record<Facility,Spec> = {
  cooling: { name:'集中空调', fields:[power('机组输入功率','p'),
    {key:'inlet',name:'冷冻水供水温度',unit:'℃',hint:'supply'},
    {key:'return',name:'冷冻水回水温度',unit:'℃',hint:'ret'},
    {key:'flow',name:'冷冻水流量',unit:'m³/h',hint:'flow'}],
    indicator:'制冷 COP',indicatorUnit:'',output:'制冷功率',outputUnit:'kW',quantity:'供冷量',quantityUnit:'kWh',
    formula:'制冷功率 ≈ 1.163 × 水流量 × 供回温差。区间 COP = 供冷量 ÷ 输入电量。',
    scope:'适用于清水回路。电表、流量计、供回水温度须覆盖同一机组。',lower:true },
  motor: { name:'动力电机',fields:[power('电机输入功率','p'),
    {key:'speed',name:'电机转速',unit:'rpm',hint:'rpm'},{key:'torque',name:'轴扭矩',unit:'N·m',hint:'torque'}],
    indicator:'轴端效率',indicatorUnit:'%',output:'轴功率',outputUnit:'kW',quantity:'轴端输出',quantityUnit:'kWh',
    formula:'轴功率 = π × 转速 × 扭矩 ÷ 30000。区间效率 = 轴端输出 ÷ 输入电量。',
    scope:'仅适用于同一电机的正向驱动工况，未计泵体水力效率。',lower:true },
  charging: { name:'充电设施',fields:[power('交流输入功率'),{key:'output',name:'直流输出功率',unit:'kW'}],
    indicator:'充电效率',indicatorUnit:'%',output:'直流输出',outputUnit:'kW',quantity:'直流电量',quantityUnit:'kWh',
    formula:'区间效率 = 直流输出电量 ÷ 交流输入电量。',
    scope:'仅选同一充电设备的交流、直流功率，按充电方向取正值。',lower:true },
  air: { name:'空压站',fields:[power('空压系统功率'),{key:'flow',name:'标况供气流量',unit:'Nm³/min'}],
    indicator:'供气单耗',indicatorUnit:'kWh/Nm³',output:'标况供气流量',outputUnit:'Nm³/min',quantity:'标况供气量',quantityUnit:'Nm³',
    formula:'标况供气量 = 标况流量 × 分钟数。单耗 = 输入电量 ÷ 标况供气量。',
    scope:'选同一站界的电表与标况气量计，排除工况流量和液体流量。',lower:false },
  water: { name:'给排水',fields:[power('泵组输入功率'),{key:'flow',name:'输水流量',unit:'m³/h'}],
    indicator:'输水单耗',indicatorUnit:'kWh/m³',output:'输水流量',outputUnit:'m³/h',quantity:'输水量',quantityUnit:'m³',
    formula:'区间单耗 = 泵组输入电量 ÷ 同期输水量。',
    scope:'按同一给水或排水系统配对，使用正向输水流量。',lower:false },
  data: { name:'数据中心',fields:[power('设施总功率'),{key:'output',name:'IT 设备总功率',unit:'kW'}],
    indicator:'设施 / IT',indicatorUnit:'',output:'IT 负荷',outputUnit:'kW',quantity:'IT 电量',quantityUnit:'kWh',
    formula:'区间电能比 = 设施总电量 ÷ IT 设备电量。此处仅作短期复核。',
    scope:'设施总表必须包含 IT 全部用电，年度 PUE 需完整年度计量。',lower:false },
}
export const kinds = Object.keys(facilities) as Facility[]
export const templateLimit = 16384
export const matches = (field: Field, item: Point) => item.unit === field.unit && item.id.length <= 128 &&
  !/[\s\u0000-\u001f]/u.test(item.id) && item.id.includes('.')

export function initialFacility(device: string, points: Point[]) {
  const has = (key:string) => points.some(p=>p.id === device + '.' + key)
  return has('torque') && has('rpm') ? 'motor' : 'cooling'
}

export function suggested(kind: Facility, device: string, points: Point[]): Assignment {
  const fields = facilities[kind].fields
  const set = fields.map(f=>f.hint && points.find(p=>p.id === device + '.' + f.hint && matches(f,p)))
  return Object.fromEntries(fields.map((f,i)=>[f.key,set.every(Boolean) && set[i] ? set[i].id : '']))
}

export const template = (kind: Facility, ids: Assignment) => ({
  version: 1, kind, fields: facilities[kind].fields.map(({key,name,unit})=>({key,name,unit,pointId:ids[key] ?? ''})),
})

const exact = (value: unknown, keys: string[]): value is Record<string,unknown> => value != null &&
  typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length &&
  keys.every(key=>Object.hasOwn(value,key))

export function parseTemplate(text: string, points: Point[]): { kind: Facility; ids: Assignment } {
  if (new TextEncoder().encode(text).length > templateLimit) throw Error('模板超过 16 KB')
  let raw: unknown
  try { raw = JSON.parse(text) } catch { throw Error('无法读取 JSON 模板') }
  if (!exact(raw,['version','kind','fields']) || raw.version !== 1 || !kinds.includes(raw.kind as Facility))
    throw Error('专项类型或模板版本不匹配')
  const kind = raw.kind as Facility
  const fields = facilities[kind].fields
  if (!Array.isArray(raw.fields) || raw.fields.length !== fields.length) throw Error('接入清单不完整')
  const ids: Assignment = {}
  for (const row of raw.fields as unknown[]) {
    if (!exact(row,['key','name','unit','pointId'])) throw Error('接入项字段无效')
    const spec = fields.find(f=>f.key===row.key)
    if (!spec || Object.hasOwn(ids,spec.key) || row.name !== spec.name || row.unit !== spec.unit || typeof row.pointId !== 'string')
      throw Error('接入角色重复或单位不匹配')
    if (row.pointId && !points.some(p=>p.id === row.pointId && matches(spec,p))) throw Error(spec.name+' 未匹配本站测点')
    if (row.pointId && Object.values(ids).includes(row.pointId)) throw Error('同一测点不能重复分配')
    ids[spec.key] = row.pointId
  }
  return {kind,ids}
}

const scale = (kind:Facility) => kind === 'motor' || kind === 'charging' ? 100 : 1
function ratio(kind: Facility, input: number, output: number) {
  const [top,bottom] = facilities[kind].lower ? [output,input] : [input,output]
  return bottom > 0 && Number.isFinite(top / bottom) ? scale(kind) * top / bottom : null
}

export function performance(kind: Facility, v: Record<string, number>) {
  if (!facilities[kind].fields.every(f => Number.isFinite(v[f.key])) || v.input < 0) return
  let output = v.output
  if (kind === 'cooling') {
    if (v.return < v.inlet || v.flow < 0) return
    output = (v.return - v.inlet) * v.flow * 1.163
  } else if (kind === 'motor') {
    if (v.speed < 0 || v.torque < 0) return
    output = Math.PI * v.speed * v.torque / 30000
  } else if (kind === 'air' || kind === 'water') output = v.flow
  if (!Number.isFinite(output) || output < 0 || (['charging','motor','data'].includes(kind) && output > v.input)) return
  const hourly = kind === 'air' ? output * 60 : output
  if (!Number.isFinite(hourly)) return
  return {input:v.input,output,hourly,ratio:ratio(kind,v.input,hourly)}
}

export type FacilityData = Record<string, HistorySample[]>
export function facilityPeriod(kind: Facility, data: FacilityData, window: Span, gap: number) {
  const keys = facilities[kind].fields.map(f=>f.key)
  const times = new Set<number>()
  const series = keys.map(key => {
    const table = new Map<number,HistorySample>()
    for (const s of data[key] ?? []) {
      if (!Number.isSafeInteger(s.time) || s.time < window.start || s.time > window.end) continue
      times.add(s.time)
      table.set(s.time,table.has(s.time) ? {time:s.time,value:null} : s)
    }
    return table
  })
  const samples: HistorySample[] = []
  const rows: Array<{time:number;input:number;output:number;ratio:number|null;replay:boolean}> = []
  let previous: {time:number;input:number;hourly:number} | undefined
  let duration = 0, input = 0, output = 0, unmatched = 0, conflict = 0, replay = 0
  for (const time of [...times].sort((a,b)=>a-b)) {
    const set = series.map(t=>t.get(time))
    const valid = set.every(e=>e && Number.isFinite(e.value))
    const v = valid ? performance(kind,Object.fromEntries(keys.map((key,i)=>[key,set[i]!.value!]))) : undefined
    if (!v) {
      if (valid) conflict++
      else if (set.some(e=>e?.value!=null)) unmatched++
      previous = undefined
      samples.push({time,value:null})
      continue
    }
    if (previous) {
      const step = time - previous.time
      if (step > gap || set.some(s=>s?.breakBefore)) samples.push({ time:previous.time+step/2, value:null })
      else {
        duration += step
        input += previous.input * step / HOUR
        output += previous.hourly * step / HOUR
      }
    }
    const backfilled = set.some(e=>e?.backfilled)
    if (backfilled) replay++
    rows.push({time,input:v.input,output:v.output,ratio:v.ratio,replay:backfilled})
    samples.push({time,value:v.ratio,backfilled})
    previous = {time,input:v.input,hourly:v.hourly}
  }
  return { duration,input,output,ratio:ratio(kind,input,output),samples,rows,unmatched,conflict,replay,
    coverage:duration ? duration / (window.end-window.start) : 0 }
}
