import type { AlarmLevel } from './useMonitoringFeed'

export const alarmLevelNames: Record<AlarmLevel, string> = { 1: '普通', 2: '严重', 3: '紧急' }

type AlarmEnd = { end?: number | null; closedManually?: boolean }
export function alarmState(event: AlarmEnd) {
  return event.end == null ? 'active' : event.closedManually ? 'manual' : 'recovered'
}

export const alarmStateNames = { active: '未恢复', manual: '人工结束', recovered: '已恢复' } as const
export function alarmStateLabel(event: AlarmEnd) {
  return alarmStateNames[alarmState(event)]
}

export function highestAlarmLevel(events: readonly { level: AlarmLevel }[] = []) {
  return events.reduce<AlarmLevel | undefined>((highest, event) =>
    highest === undefined || event.level > highest ? event.level : highest, undefined)
}
