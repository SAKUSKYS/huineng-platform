import type { Point } from './model'

type Input = number | ''
type Plan = { seconds: Input; days: Input }
type Rating = { voltage: Input; current: Input; threshold: Input }
export type StationDraft = {
  schema: 'huineng.station.v1'
  station: string
  site: Plan & { power: Input }
  devices: Record<string, Rating>
  variables: Record<string, Plan>
}

export function newStationDraft(station: string, devices: string[], variables: string[]): StationDraft {
  return {
    schema: 'huineng.station.v1', station, site: { power: '', seconds: '', days: '' },
    devices: Object.fromEntries(devices.map(code => [code, { voltage: '', current: '', threshold: '' }])),
    variables: Object.fromEntries(variables.map(code => [code, { seconds: '', days: '' }])),
  }
}

function record(value: unknown, keys: string[], name: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length ||
      !keys.every(key => Object.hasOwn(value, key))) throw Error(name + '字段或编号与当前站点不符')
}

const limits = { power: 1e9, voltage: 1e7, current: 1e7, threshold: 200, seconds: 86400, days: 36500 }
const labels = { power: '额定功率', voltage: '额定电压', current: '额定电流', threshold: '负载率门限', seconds: '存盘周期', days: '保留天数' }

function fields(value: unknown, target: Record<string, Input>, name: string) {
  const keys = Object.keys(target) as (keyof typeof limits)[]
  record(value, keys, name)
  for (const key of keys) {
    const n = value[key]
    if (n === '') continue
    const integer = key === 'seconds' || key === 'days'
    if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0 || n > limits[key] || (integer && !Number.isInteger(n))) {
      throw Error(name + ' · ' + labels[key] + '须为不超过 ' + limits[key] + ' 的正' + (integer ? '整数' : '数'))
    }
    target[key] = n
  }
}

export function readStationDraft(value: unknown, empty: StationDraft): StationDraft {
  record(value, Object.keys(empty), '草案')
  if (value.schema !== empty.schema || value.station !== empty.station) throw Error('草案版本、所属站点或网关不匹配')
  const result = newStationDraft(empty.station, Object.keys(empty.devices), Object.keys(empty.variables))
  fields(value.site, result.site, '站点')
  for (const group of ['devices', 'variables'] as const) {
    const entries = value[group]
    const codes = Object.keys(result[group])
    record(entries, codes, group === 'devices' ? '设备' : '变量')
    for (const code of codes) fields(entries[code], result[group][code], code)
  }
  return result
}

export function loadPreview(points: Point[], rating: Rating, disconnected: boolean) {
  const phases = points.filter(p => /\.i[abc]$/.test(p.id))
  const currents = phases.length ? phases : points.filter(p => p.id.endsWith('.i'))
  const valid = !disconnected && (phases.length === 3 || (!phases.length && currents.length === 1)) &&
    currents.every(p => p.unit === 'A' && p.quality !== 'stale' && Number.isFinite(p.value))
  const amps = valid ? Math.max(...currents.map(p => Math.abs(p.value!))) : null
  const percent = amps !== null && rating.current && rating.current > 0 ? amps / rating.current * 100 : null
  const warning = percent !== null && !!rating.threshold && rating.threshold > 0 && percent >= rating.threshold
  return { amps, percent, warning }
}
