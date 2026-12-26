import type { Point } from './model'
import { isLivePoint } from './readingEvidence'

// Power factor has no unit. Only the switch suffix identifies a discrete point.
export const isAnalog = (point: Point) => !point.id.endsWith('.s')
export const isValidPoint = (point: Point) => isLivePoint(point)

export function canCompare(point: Point, points: Point[]) {
  return isAnalog(point) && points.some(other => isAnalog(other) && other.id !== point.id && other.unit === point.unit)
}

export function pointPrecision(id: string) {
  return /\.(pf|f|vmin|vmax|soc|q|kva|idc|pdc)$|^(pv\d+|station|ess1)\.(p|i[abc]?)$/.test(id) ? 3 : 2
}

const regular = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
const metric = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 1, maximumFractionDigits: 2 })
const precise = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 3, maximumFractionDigits: 3 })

export function pointNumber(id: string, value: number, showDecimal = false) {
  return (pointPrecision(id) === 3 ? precise : showDecimal ? metric : regular).format(value)
}

export function energyHighlights(code: string) {
  if (/^pv\d+$/.test(code)) return ['p', 'irr', 'udc', 'eff']
  if (code === 'ess1') return ['p', 'soc', 'udc', 'tmax']
}

export function highlightName(point: Point) {
  if (/^pv\d+\.p$/.test(point.id)) return '交流输出功率'
  if (point.id === 'ess1.p') return '充放电功率'
  return point.name
}

export function historyLabel(source?: string) {
  return source === 'simulation' ? '仿真历史' : source === 'ingest' ? '设备上报历史' : '站点历史'
}
