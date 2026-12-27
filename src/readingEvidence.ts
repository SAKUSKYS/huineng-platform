import type { Delivery, Point, Reading, StaleReason, Telemetry } from './model'

export type { Reading, StaleReason } from './model'
export type DeviceHealth = 'online' | 'partial' | 'offline' | 'disconnected' | 'unknown'
export const healthLabel: Record<DeviceHealth, string> = {
  online: '在线', partial: '部分失效', offline: '停报', disconnected: '网关断联', unknown: '未知',
}

const reasons: Record<StaleReason, string> = {
  waiting: '等待上报', gatewayTimeout: '网关断联', clockSkew: '时钟异常',
  deviceOffline: '设备离线', neverReported: '从未上报', sampleExpired: '读数过期',
  missing: '本帧缺测', requestFailed: '请求失败', unknown: '原因未知',
}

export function isLivePoint(point?: Point | null): point is Point & { value: number } {
  return !!point && (point.quality === 'good' || point.quality === 'alarm') && Number.isFinite(point.value)
}

function recorded(reading?: Reading | null): reading is Reading {
  return !!reading && Number.isSafeInteger(reading.time) && reading.time > 0 &&
    reading.time <= 8.64e15 && Number.isFinite(reading.value)
}

// Older snapshots may use the time of an empty frame as point.time. It is not evidence of a reading.
export function lastReading(point?: Point | null): Reading | null {
  if (isLivePoint(point) && recorded(point)) return { time: point.time, value: point.value }
  return recorded(point?.lastValid) ? point.lastValid : null
}

// The top-level delivery time is the newest frame across all channels.
export function pointDelivery(point?: Point, delivery?: Delivery) {
  if (!delivery?.channels?.length) return delivery
  return delivery.channels.find(c => c.gatewayId === point?.gatewayId)
}

export function readingReason(point: Point, delivery?: Delivery, telemetryError = false): StaleReason | null {
  if (telemetryError || point.staleReason === 'requestFailed') return 'requestFailed'
  if (point.staleReason === 'clockSkew') return 'clockSkew'
  const channel = pointDelivery(point, delivery)
  if (delivery?.channels?.length && !channel) return 'unknown'
  if (channel && !channel.connected) return channel.sentAt == null ? 'waiting' : 'gatewayTimeout'
  if (isLivePoint(point)) return null
  const key = point.staleReason
  return key && Object.hasOwn(reasons, key) ? key : 'unknown'
}

export function reasonLabel(reason: StaleReason | null): string {
  return reason == null ? '有效' : Object.hasOwn(reasons, reason) ? reasons[reason] : reasons.unknown
}

// Keep provenance in details and exports. Routine headers only need status changes.
export function sourceBadge(label: string): string {
  if (label === '网关生成') return ''
  return label === '网关生成 · 历史读取失败' ? '历史读取失败' : label
}

export function sourceLabel(delivery?: Delivery, source?: string): string {
  const mode = delivery?.mode ?? source
  if (mode === 'ingest') return '设备上报'
  if (mode === 'simulation') return '网关生成'
  if (mode === 'unbound') return '未绑定'
  return '站点快照'
}

export function deviceHealth(points: readonly Point[], delivery?: Delivery, telemetryError = false): DeviceHealth {
  if (telemetryError || !points.length) return 'unknown'
  const link = pointDelivery(points[0], delivery)
  if (link?.connected === false) {
    if (link.sentAt == null || points.some(p => p.staleReason === 'clockSkew' || p.staleReason === 'requestFailed')) return 'unknown'
    return 'disconnected'
  }
  const valid = points.filter(isLivePoint).length
  if (valid) return valid === points.length ? 'online' : 'partial'
  if (points.some(p => p.staleReason === 'gatewayTimeout')) return 'disconnected'
  return points.some(p => p.staleReason === 'deviceOffline' || p.staleReason === 'sampleExpired') ? 'offline' : 'unknown'
}

// Aggregate by the equipment code, independently of captions and display names.
export function equipmentSummary(points: readonly Point[], delivery?: Delivery, telemetryError = false) {
  const members = new Map<string, Point[]>()
  for (const p of points) {
    const code = p.id.split('.')[0]
    const list = members.get(code)
    if (list) list.push(p)
    else members.set(code, [p])
  }
  const counts: Record<DeviceHealth, number> = { online: 0, partial: 0, offline: 0, disconnected: 0, unknown: 0 }
  const health = new Map<string, DeviceHealth>()
  for (const [id, list] of members) {
    const state = deviceHealth(list, delivery, telemetryError)
    counts[state]++
    health.set(id, state)
  }
  return { health, total: health.size, ...counts }
}

// Use one timer for the next change, even when hundreds of points share a timestamp.
function pointDeadline(point: Point, freshMs?: number) {
  if (!freshMs || freshMs < 0 || !Number.isFinite(freshMs)) return Infinity
  if (isLivePoint(point) && recorded(point)) return point.time + freshMs
  if (point.staleReason === 'missing' && recorded(point.lastValid)) return point.lastValid.time + freshMs
  return Infinity
}

export function nextDeadline(frame: Telemetry) {
  const link = frame.delivery
  if (!link?.connected || link.sentAt == null || !Number.isFinite(link.staleMs)) return Infinity
  let deadline = link.channels?.length ? Infinity : link.sentAt + link.staleMs
  for (const channel of link.channels ?? []) {
    if (channel.connected && channel.sentAt != null) deadline = Math.min(deadline, channel.sentAt + channel.staleMs)
  }
  for (const point of frame.points) deadline = Math.min(deadline, pointDeadline(point, pointDelivery(point, link)?.freshMs ?? link.freshMs))
  return deadline
}

export function expireReadings(frame: Telemetry, now: number): Telemetry {
  const link = frame.delivery
  if (!link?.connected || link.sentAt == null) return frame
  if (!link.channels?.length && now >= link.sentAt + link.staleMs) return invalidateFrame(frame, 'gatewayTimeout')
  if (now < nextDeadline(frame)) return frame
  const expired = new Set<string>()
  const channels = link.channels?.map(channel => {
    if (!channel.connected || channel.sentAt == null || now < channel.sentAt + channel.staleMs) return channel
    expired.add(channel.gatewayId)
    return { ...channel, connected: false }
  })
  if (channels?.length && channels.every(c => !c.connected)) return invalidateFrame(frame, 'gatewayTimeout')
  return {
    ...frame,
    delivery: channels ? { ...link, channels } : link,
    points: frame.points.map(point => {
      const offline = point.gatewayId && expired.has(point.gatewayId)
      if (!offline && pointDeadline(point, pointDelivery(point, link)?.freshMs ?? link.freshMs) > now) return point
      return { ...point, quality: 'stale', value: null, staleReason: offline ? 'gatewayTimeout' : 'sampleExpired', lastValid: lastReading(point) }
    }),
  }
}

// Freeze evidence before invalidating the current value. Never replace a measured time with the poll clock.
export function invalidateFrame(frame: Telemetry, reason: 'requestFailed' | 'gatewayTimeout'): Telemetry {
  return {
    ...frame, energy: null,
    delivery: frame.delivery && { ...frame.delivery, connected: false,
      ...(frame.delivery.channels && { channels: frame.delivery.channels.map(c => ({ ...c, connected: false })) }) },
    points: frame.points.map(point => ({
      ...point, quality: 'stale', value: null, staleReason: reason, lastValid: lastReading(point),
    })),
  }
}
