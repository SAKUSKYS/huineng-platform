import type { Point } from './model'

export const deviceStatusLabel = { online: '在线', offline: '离线', unknown: '未知' }

export function deviceStatus(points: Point[], unavailable: boolean): keyof typeof deviceStatusLabel {
  if (unavailable || !points.length) return 'unknown'
  return points.some(point => point.quality !== 'stale' && point.value !== null && Number.isFinite(point.value)) ? 'online' : 'offline'
}

export function deviceCode(point: Point) {
  return point.id.split('.')[0]!
}
