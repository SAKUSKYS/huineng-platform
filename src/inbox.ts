import { DAY } from './energyCalendar'
import { alarmState, alarmStateLabel } from './alarmLevels'
import type { InspectionRecord } from './useInspections'
import type { AlarmEvent } from './useMonitoringFeed'
import { workStates, type WorkOrder } from './useOperations'

export type InboxMessage = {
  id: string; kind: 'alarm' | 'workorder' | 'inspection'; record: string; title: string; device: string; state: string; time: number
}

export function recentInbox(alarms: AlarmEvent[], work: WorkOrder[], inspections: InspectionRecord[], now: number): InboxMessage[] {
  const messages: InboxMessage[] = [
    ...alarms.map(event => ({
      id: `alarm:${event.id}:${event.end == null ? 'open' : alarmState(event)}`, kind: 'alarm' as const, record: event.id,
      title: event.message, device: event.device, state: alarmStateLabel(event), time: event.end ?? event.start,
    })),
    ...work.map(order => ({
      id: `workorder:${order.id}:${order.revision}`, kind: 'workorder' as const, record: order.id,
      title: order.title, device: order.device, state: workStates[order.status], time: order.updatedAt,
    })),
    ...inspections.filter(record => record.result === 'abnormal').map(record => ({
      id: `inspection:${record.id}`, kind: 'inspection' as const, record: record.id,
      title: record.planName, device: record.device, state: '巡检异常', time: record.executedAt,
    })),
  ]
  const recent = messages.filter(message => message.time >= now - 7 * DAY && message.time <= now)
    .sort((left, right) => right.time - left.time || left.id.localeCompare(right.id))
  const seen = new Set<string>()
  return recent.filter(message => {
    const key = `${message.kind}:${message.record}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).slice(0, 50)
}
