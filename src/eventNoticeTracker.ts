import type { AlarmEvent, AlarmLevel } from './useMonitoringFeed'
import type { PopupDisplay } from './popupPreferences'

export type EventNotice = {
  id: string
  kind: 'alarm' | 'recovery' | 'communication-lost' | 'communication-restored' | 'initial' | 'automation'
  title: string
  message: string
  level: AlarmLevel
  time: number
  alarmId?: string
  executionId?: string
  preview?: boolean
  previewDisplay?: PopupDisplay
}

export type TelemetryCheck = { connected: boolean; time: number }
type SessionStorage = Pick<Storage, 'getItem' | 'setItem'>
type SavedState = {
  requestedAt: number | null
  alarmEnds: [string, number | null][]
  disconnectedAt: number | null
}

const storageKey = 'huineng.event-notices.v1'
const alarmRetention = 8 * 86_400_000
const emptyState: SavedState = { requestedAt: null, alarmEnds: [], disconnectedAt: null }
const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

function restore(storage?: SessionStorage): SavedState {
  try {
    const saved = JSON.parse(storage?.getItem(storageKey) ?? 'null')
    if (saved && Array.isArray(saved.alarmEnds)) {
      return {
        requestedAt: isTime(saved.requestedAt) ? saved.requestedAt : null,
        alarmEnds: saved.alarmEnds.filter((entry: unknown) => Array.isArray(entry) &&
          typeof entry[0] === 'string' && (entry[1] === null || isTime(entry[1]))),
        disconnectedAt: isTime(saved.disconnectedAt) ? saved.disconnectedAt : null,
      }
    }
  } catch { /* Keep tracking in memory if session storage is unavailable. */ }
  return emptyState
}

function isStationCommunication(event: AlarmEvent) {
  return event.pointId === null && /通[信讯]中断/.test(event.message)
}

function alarmNotice(id: string, event: AlarmEvent, pointName?: string): EventNotice {
  const restored = event.end !== null
  const identity = { id, level: event.level, time: event.end ?? event.start, alarmId: event.id }
  if (isStationCommunication(event)) {
    const detail = restored ? '测点已恢复采集' : event.message.replace(/^站级通[信讯]中断[，,：:。\s]*/, '')
    return {
      ...identity,
      kind: restored ? 'communication-restored' : 'communication-lost',
      title: restored ? '站级通信恢复' : '站级通信中断',
      message: detail ? `${event.device} · ${detail}` : event.device,
    }
  }
  const detail = restored ? `原告警为${event.message}` : event.message
  const message = pointName && !event.message.includes(pointName) ? `${pointName} · ${detail}` : detail
  return { ...identity, kind: restored ? 'recovery' : 'alarm', title: event.device, message }
}

function initialNotice(events: AlarmEvent[], time: number): EventNotice {
  const mostSevere = events.reduce((left, right) => left.level >= right.level ? left : right)
  const detail = `${mostSevere.device} · ${mostSevere.message}`
  return {
    id: 'initial-alarms', kind: 'initial', title: `首次同步发现 ${events.length} 条未恢复告警`,
    message: events.length > 1 ? `${detail}等告警` : detail,
    level: mostSevere.level, time,
  }
}

export function createEventNoticeTracker(storage?: SessionStorage) {
  const saved = restore(storage)
  let requestedAt = saved.requestedAt
  const alarmEnds = new Map(saved.alarmEnds)
  let disconnectedAt = saved.disconnectedAt
  let previousConnection: boolean | undefined
  let consecutiveChecks = 0

  function save() {
    try {
      storage?.setItem(storageKey, JSON.stringify({ requestedAt, alarmEnds: [...alarmEnds], disconnectedAt }))
    } catch { /* A full or disabled store does not affect live tracking. */ }
  }

  function observeAlarms(events: AlarmEvent[], time: number, pointName?: (id: string) => string | undefined): EventNotice[] {
    const notices: EventNotice[] = []
    const active: AlarmEvent[] = []
    for (const event of events) {
      const id = `alarm:${event.id}:${event.start}`
      const previousEnd = alarmEnds.get(id)
      if (previousEnd !== undefined && (previousEnd !== null || event.end === null)) continue
      alarmEnds.set(id, event.end)
      // Remember the closure even across stale polls and reloads. An operator
      // stopping a rule is not a measured recovery and should stay silent.
      if (event.end != null && event.closedManually) continue
      if (requestedAt === null) {
        if (event.end === null) active.push(event)
      } else if (previousEnd === null || event.end === null || event.end >= requestedAt) {
        // A completed event can first appear between two successful polls.
        notices.push(alarmNotice(id, event, event.pointId ? pointName?.(event.pointId) ?? event.pointId : undefined))
      }
    }
    if (active.length) notices.push(initialNotice(active, time))
    requestedAt = time
    for (const [id, end] of alarmEnds) {
      if (end !== null && end < time - alarmRetention) alarmEnds.delete(id)
    }
    save()
    return notices
  }

  function observeTelemetry({ connected, time }: TelemetryCheck): EventNotice[] {
    consecutiveChecks = connected === previousConnection ? Math.min(2, consecutiveChecks + 1) : 1
    previousConnection = connected
    if (consecutiveChecks < 2 || connected === (disconnectedAt === null)) return []

    const id = `telemetry:${disconnectedAt ?? time}`
    disconnectedAt = connected ? null : time
    save()
    return [{
      id, kind: connected ? 'communication-restored' : 'communication-lost',
      title: connected ? '采集接口连接恢复' : '采集接口连接中断',
      message: connected ? '实时测点已恢复读取' : '实时测点接口连续请求失败',
      level: 3, time,
    }]
  }

  return { observeAlarms, observeTelemetry }
}
