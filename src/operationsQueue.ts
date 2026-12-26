import { alarmType } from './alarmAnalysis'
import type { AlarmEvent } from './useMonitoringFeed'
import type { WorkOrder } from './useOperations'
import { DAY } from './energyCalendar'

export function opsSearch(query: string) {
  const normalize = (value: string) => value.normalize('NFKC').toLowerCase()
  const terms = normalize(query).split(/\s+/).filter(Boolean)
  return (...fields: (string | null | undefined)[]) => {
    if (!terms.length) return true
    const text = normalize(fields.join('\n'))
    return terms.every(term => text.includes(term))
  }
}

export function alarmGroups(events: AlarmEvent[]) {
  const grouped = new Map<string, AlarmEvent[]>()
  for (const event of events) {
    const type = alarmType(event)
    const key = JSON.stringify([event.device, event.pointId, type, type === 'other' ? event.message : null])
    if (!grouped.has(key)) grouped.set(key, [])
    grouped.get(key)!.push(event)
  }
  return [...grouped.values()].filter(items => items.length > 1).map(items => {
    items.sort((a,b) => b.start - a.start)
    return { items, latest:items[0], first:items.at(-1)!, active:items.filter(e => e.end === null).length,
      unconfirmed:items.filter(e => e.acknowledgedAt == null).length }
  }).sort((a,b) => b.items.length - a.items.length || b.latest.start - a.latest.start)
}

export function workQueues(rows: WorkOrder[], now: number, names: string[]) {
  const open = rows.filter(order => order.status !== 'completed')
  return [
    { key:'', label:'全部', rows },
    { key:'open', label:'未结', rows:open },
    ...(names.length ? [{ key:'mine', label:'我的待办', rows:open.filter(o => names.includes(o.assignee.trim())) }] : []),
    { key:'unassigned', label:'未指派', warning:true, rows:open.filter(o => !o.assignee.trim()) },
    { key:'urgent', label:'紧急未结', warning:true, rows:open.filter(o => o.priority === 'urgent') },
    { key:'aged', label:'未结超 24 h', warning:true, rows:open.filter(o => now - o.createdAt > DAY) },
    { key:'done', label:'已完工', rows:rows.filter(o => o.status === 'completed') },
  ]
}
export function workHours(order: WorkOrder, now: number) {
  const end = order.status === 'completed' ? order.completedAt : now
  if (end == null || !Number.isFinite(end) || !Number.isFinite(order.createdAt) || end < order.createdAt) return null
  return (end - order.createdAt) / 3_600_000
}

export function hoursText(hours: number | null) {
  return hours === null ? '—' : hours > 0 && hours < .1 ? '<0.1' : hours.toFixed(1)
}
