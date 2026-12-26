import type { Point } from './model'
import { isAnalog, isValidPoint, pointNumber } from './pointDisplay'

export const quantityKey = (p: Point) => p.id.slice(p.id.lastIndexOf('.') + 1)

const categories = [
  { name: '功率', keys: ['p', 'q', 'kva', 'pf', 'f'] },
  { name: '电流', keys: ['i','ia','ib','ic','i0','in'] },
  { name: '电压', keys: ['u','ua','ub','uc','uab','ubc','uca','vab','vbc','vca','u0'] },
  { name: '直流侧', keys: ['pdc','udc','idc','insulation'] },
  { name: '光伏组件', keys: ['irr','panel','eff'] },
  { name: '电池', keys: ['soc','soh','vmin','vmax','tmin','tmax'] },
  { name: '电能质量', keys: ['thdu','thdi','unbu','unbi'] },
]
export function readingGroups(points: Point[]) {
  const groups = [...categories, { name: '状态与其他', keys: [] as string[] }]
  const buckets = groups.map(group => ({ name: group.name, rows: [] as Point[] }))
  for (const point of points) {
    const index = categories.findIndex(entry => entry.keys.includes(quantityKey(point)))
    buckets[index < 0 ? buckets.length - 1 : index]!.rows.push(point)
  }
  return buckets.filter(bucket => bucket.rows.length)
}

export function likeReadings(point: Point, points: Point[]) {
  const key = quantityKey(point)
  return points.filter(item => quantityKey(item) === key && item.unit === point.unit && isValidPoint(item))
    .sort((a, b) => b.value! - a.value! || a.id.localeCompare(b.id))
}

export function readingChange(before: Point | undefined, after: Point) {
  if (!before || before.id !== after.id || before.unit !== after.unit || !isValidPoint(before) || !isValidPoint(after)) return
  const delta = after.value! - before.value!
  if (!isAnalog(after)) return delta === 0 ? '未变位' : after.value ? '分 → 合' : '合 → 分'
  return (delta > 0 ? '+' : '') + pointNumber(after.id, delta)
}

export function readingChanged(before: Point | undefined, after: Point) {
  return !before || before.unit !== after.unit || before.quality !== after.quality ||
    (isValidPoint(after) !== isValidPoint(before)) || (isValidPoint(after) && after.value !== before.value)
}

export function phaseReadings(points: Point[]) {
  const keys = ['ia','ib','ic']
  const phases = keys.map(key => points.find(p => quantityKey(p) === key && p.unit === 'A'))
  const values = phases.flatMap(p => p && isValidPoint(p) ? [p.value!] : [])
  const max = Math.max(0, ...values)
  return { phases, max, spread: values.length === 3 ? max - Math.min(...values) : null }
}
