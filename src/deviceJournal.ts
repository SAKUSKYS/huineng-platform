import type { AlarmEvent } from './useMonitoringFeed'
import type { WorkOrder } from './useOperations'
import type { InspectionRecord } from './useInspections'
import type { Defect } from './operationsHandover'
import { defectStates } from './operationsHandover'
import { workStates } from './useOperations'
import { alarmLevelNames, alarmState, alarmStateLabel } from './alarmLevels'
import { siteDayStart, DAY } from './energyCalendar'

export type JournalEntry = {
  key: string
  kind: 'alarm' | 'work' | 'inspection' | 'defect'
  time: number
  action: string
  title: string
  state: string
  pending: boolean
  alarm?: AlarmEvent
  order?: WorkOrder
  visit?: InspectionRecord
  defect?: Defect
}

export function deviceJournal(device: string, lifecycle: boolean, events: AlarmEvent[], orders: WorkOrder[], visits: InspectionRecord[], defects: Defect[]) {
  const alarms = new Map(events.filter(item => item.device === device).map(item => [item.id, item]))
  const inspections = new Map(visits.filter(item => item.device === device).map(item => [item.id, item]))
  const work = new Map(orders.filter(item => item.device === device).map(item => [item.id, item]))
  const entries: JournalEntry[] = []
  // A partial feed may have only one side of an association. Never match by time or title.
  const byAlarm = new Map([...work.values()].filter(item => item.alarmId).map(item => [item.alarmId, item]))
  const byVisit = new Map([...work.values()].filter(item => item.inspectionRecordId).map(item => [item.inspectionRecordId, item]))
  for (const alarm of alarms.values()) {
    const order = byAlarm.get(alarm.id)
    const entry: JournalEntry = {
      key: 'alarm-' + alarm.id, kind: 'alarm', time: alarm.start, action: alarmLevelNames[alarm.level] + '告警', title: alarm.message,
      state: [alarmStateLabel(alarm), alarm.acknowledgedAt == null ? '待确认' : '已确认'].join(' · '),
      pending: alarm.end == null || alarm.acknowledgedAt == null, alarm, order,
    }
    entries.push(entry)
    if (lifecycle && alarm.end != null) entries.push({ ...entry, key: entry.key + '-end', time: alarm.end,
      action: alarmState(alarm) === 'manual' ? '人工结束告警' : '告警恢复' })
    if (lifecycle && alarm.acknowledgedAt != null) entries.push({ ...entry, key: entry.key + '-ack', time: alarm.acknowledgedAt, action: '确认告警' })
  }
  for (const order of work.values()) {
    const alarm = order.alarmId ? alarms.get(order.alarmId) : undefined
    const visit = order.inspectionRecordId ? inspections.get(order.inspectionRecordId) : undefined
    const entry: JournalEntry = {
      key: 'work-' + order.id, kind: 'work', time: order.createdAt, action: '创建工单', title: order.title,
      state: workStates[order.status], pending: order.status !== 'completed', alarm, visit, order,
    }
    entries.push(entry)
    if (lifecycle && order.completedAt != null) entries.push({ ...entry, key: entry.key + '-done', time: order.completedAt, action: '工单完工' })
  }
  if (lifecycle) {
    for (const visit of inspections.values()) {
      const order = byVisit.get(visit.id)
      const abnormal = visit.result === 'abnormal'
      entries.push({ key: 'inspection-' + visit.id, kind: 'inspection', time: visit.executedAt, action: '执行巡检', title: visit.planName,
        state: abnormal ? '异常' : '正常', pending: abnormal && order?.status !== 'completed', visit, order })
    }
    for (const defect of defects) {
      if (defect.device !== device) continue
      const order = defect.workOrderId ? work.get(defect.workOrderId) : undefined
      defect.history.forEach((event, index) => {
        entries.push({ key: 'defect-' + defect.id + '-' + index, kind: 'defect', time: event.at,
          action: '缺陷 · ' + defectStates[event.status], state: defectStates[defect.status], title: defect.title,
          pending: defect.status !== 'closed', defect, order })
      })
    }
  }
  return entries.sort((a, b) => b.time - a.time || a.key.localeCompare(b.key))
}

export function filterJournal(entries: JournalEntry[], kind: string, status: string, search: string, start: string, end: string) {
  const from = start ? siteDayStart(start) : -Infinity
  const to = end ? siteDayStart(end) : Infinity
  if (from === null || to === null || to < from) return
  const needle = search.trim().toLowerCase()
  return entries.filter(row => {
    if ((kind && row.kind !== kind) || row.time < from || row.time >= to + DAY) return false
    if (status === 'pending' && !row.pending) return false
    if (status === 'ack' && (row.kind !== 'alarm' || row.alarm?.acknowledgedAt != null)) return false
    if (status === 'active' && (row.kind !== 'alarm' || row.alarm?.end != null)) return false
    if (status === 'open' && (row.kind !== 'work' || row.order?.status === 'completed')) return false
    if (status === 'review' && !(row.order?.status === 'completed' && row.alarm?.end === null)) return false
    return !needle || [row.title, row.alarm?.id, row.alarm?.message, row.alarm?.pointId, row.visit?.id, row.visit?.actor,
      row.visit?.note, row.order?.id, row.order?.title, row.order?.assignee, row.defect?.id, row.defect?.assignee]
      .some(value => value?.toLowerCase().includes(needle))
  })
}
