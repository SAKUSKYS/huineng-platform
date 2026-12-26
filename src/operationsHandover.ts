import { ref } from 'vue'
import { DAY, siteDate, siteDateTime, siteDayStart } from './energyCalendar'
import type { InspectionRecord } from './useInspections'
import type { WorkOrder } from './useOperations'
import { isEnergyProject, isSolarProject } from './projectProfile'
import { primaryDeviceName } from './stationDefaults'

export type OpsWorkspaceMode = 'defects' | 'shift-handover' | 'workload'
export const defectLevels = { routine: '一般', important: '重要', critical: '紧急' } as const
export const defectStates = { open: '待处理', processing: '处理中', review: '待验收', closed: '已关闭' } as const
export const dutyShifts = { day: '白班', evening: '晚班', night: '夜班' } as const
export type DefectLevel = keyof typeof defectLevels
export type DefectState = keyof typeof defectStates
export type DutyShift = keyof typeof dutyShifts

export type DefectFields = {
  title: string; device: string; level: DefectLevel; assignee: string; discoveredAt: number; description: string; workOrderId: string | null
}
export type DefectEvent = { at: number; actor: string; status: DefectState; note: string }
export type Defect = DefectFields & { id: string; status: DefectState; history: DefectEvent[]; revision: number }
export type OpenItem = { type: 'defect' | 'order' | 'alarm'; id: string; title: string; device: string; status: string }
export type ShiftFields = { shift: DutyShift; from: string; to: string; handoverAt: number; note: string; items: OpenItem[] }
export type ShiftHandover = ShiftFields & {
  id: string; revision: number; confirmation: { by: string; at: number; note: string } | null
}
type OperationsDirectory = { defects: Defect[]; handovers: ShiftHandover[] }

export const workloadSources = { order: '完工工单', inspection: '完成巡检', defect: '关闭缺陷', handover: '确认接班' } as const
export type WorkloadSource = keyof typeof workloadSources
export type WorkloadEntry = { id: string; person: string; type: WorkloadSource; time: number; summary: string }

const directoryPrefix = 'huineng.ops-handover.demo.v1.'
const sampleTime = Date.now()
const version = ref(0)
window.addEventListener('storage', event => {
  if (!event.key || event.key.startsWith(directoryPrefix)) version.value++
})

export function opsLocalDateTime(value: number) { return siteDateTime(value).replace(' ', 'T') }

export function readOpsDateTime(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null
  const time = Date.parse(value + ':00+08:00')
  return Number.isFinite(time) && opsLocalDateTime(time) === value ? time : null
}

export function workPeriod(from: string, to: string) {
  const start = siteDayStart(from)
  const end = siteDayStart(to)
  return start === null || end === null || start > end ? undefined : { start, end: end + DAY }
}

function samples(): OperationsDirectory {
  const now = sampleTime
  const cabinet = isSolarProject ? '逆变器' : '储能柜'
  const fault: Defect = {
    id: 'DF-DEMO-01', title: isEnergyProject ? cabinet + '门锁松动' : '低压进线柜门锁松动', device: primaryDeviceName, level: 'routine', assignee: '陈值班',
    discoveredAt: now - 5 * 3_600_000, description: '巡视发现柜门锁止不紧，已设置现场提醒，待检查固定件。',
    workOrderId: null, status: 'open', revision: 1,
    history: [{ at: now - 5 * 3_600_000, actor: '演示值班员', status: 'open', note: '登记缺陷' }],
  }
  const closed: Defect = {
    id: 'DF-DEMO-02', title: isEnergyProject ? cabinet + '照明开关接触不良' : '配电室照明开关接触不良',
    device: isEnergyProject ? primaryDeviceName : '2号出线', level: 'important', assignee: '林巡检',
    discoveredAt: now - DAY * 2, description: '更换开关后已复测照明回路。',
    workOrderId: null, status: 'closed', revision: 4,
    history: [
      { at: now - DAY * 2, actor: '演示值班员', status: 'open', note: '登记缺陷' },
      { at: now - DAY * 2 + 3_600_000, actor: '林巡检', status: 'processing', note: '检查开关状态' },
      { at: now - DAY * 2 + 7_200_000, actor: '林巡检', status: 'review', note: '更换后照明恢复' },
      { at: now - DAY, actor: '林巡检', status: 'closed', note: '通断试验通过' },
    ],
  }
  const handover: ShiftHandover = {
    id: 'HB-DEMO-01', revision: 2, shift: 'day', from: '林巡检', to: '陈值班', handoverAt: now - DAY,
    note: isEnergyProject ? `已完成设备巡视。接班后复查${cabinet}门锁。` : '已完成配电室巡视。接班后核对进线柜门锁。', items: [],
    confirmation: { by: '陈值班', at: now - DAY + 900_000, note: '接班后复查。' },
  }
  return { defects: [fault, closed], handovers: [handover] }
}

export function demoOperations(siteId: string): OperationsDirectory {
  void version.value
  try {
    const saved = JSON.parse(localStorage.getItem(directoryPrefix + siteId) ?? 'null') as OperationsDirectory | null
    if (saved && Array.isArray(saved.defects) && Array.isArray(saved.handovers)) return saved
  } catch { /* The demonstration data remains available without browser storage. */ }
  return samples()
}

function saveDirectory(siteId: string, directory: OperationsDirectory) {
  try { localStorage.setItem(directoryPrefix + siteId, JSON.stringify(directory)) }
  catch { throw new Error('浏览器无法保存演示记录。') }
  version.value++
}

function identifier(prefix: string, time: number) {
  return prefix + '-' + siteDate(time).replaceAll('-', '') + '-' + crypto.randomUUID().slice(0, 6).toUpperCase()
}

export function saveDemoDefect(siteId: string, fields: DefectFields, previous?: Defect) {
  const directory = demoOperations(siteId)
  const live = previous && directory.defects.find(item => item.id === previous.id)
  if (previous && (!live || live.revision !== previous.revision)) throw new Error('此缺陷已有更新，请重新打开详情。')
  if (live?.status === 'closed') throw new Error('已关闭的缺陷保留归档记录。')
  const now = Date.now()
  const entry: Defect = {
    ...fields, id: live?.id ?? identifier('DF', now), status: live?.status ?? 'open', revision: (live?.revision ?? 0) + 1,
    history: [...live?.history ?? [], { at: now, actor: '演示值班员', status: live?.status ?? 'open', note: live ? '更正登记' : '登记缺陷' }],
  }
  saveDirectory(siteId, { ...directory, defects: live ? directory.defects.map(item => item.id === entry.id ? entry : item) : [entry, ...directory.defects] })
  return entry
}

export const defectNext: Record<DefectState, DefectState[]> = {
  open: ['processing'], processing: ['review'], review: ['closed', 'processing'], closed: [],
}

export function advanceDemoDefect(siteId: string, previous: Defect, status: DefectState, actor: string, note: string) {
  const directory = demoOperations(siteId)
  const live = directory.defects.find(item => item.id === previous.id)
  if (!live || live.revision !== previous.revision) throw new Error('此缺陷已有更新，请重新打开详情。')
  if (!defectNext[live.status].includes(status)) throw new Error('当前状态无法执行此操作。')
  if (!live.assignee) throw new Error('请先登记缺陷责任人。')
  if (!actor.trim() || !note.trim()) throw new Error('请填写处理人和处理说明。')
  const saved = { ...live, status, revision: live.revision + 1,
    history: [...live.history, { at: Date.now(), actor: actor.trim(), status, note: note.trim() }] }
  saveDirectory(siteId, { ...directory, defects: directory.defects.map(item => item.id === saved.id ? saved : item) })
  return saved
}

export function saveDemoHandover(siteId: string, fields: ShiftFields, previous?: ShiftHandover) {
  const directory = demoOperations(siteId)
  const live = previous && directory.handovers.find(item => item.id === previous.id)
  if (previous && (!live || live.revision !== previous.revision)) throw new Error('交接班记录已有更新，请重新打开。')
  if (live?.confirmation) throw new Error('接班后保留原始交班记录。')
  const entry = { ...fields, id: live?.id ?? identifier('HB', Date.now()), revision: (live?.revision ?? 0) + 1, confirmation: null }
  saveDirectory(siteId, { ...directory,
    handovers: live ? directory.handovers.map(item => item.id === entry.id ? entry : item) : [entry, ...directory.handovers] })
  return entry
}

export function confirmDemoHandover(siteId: string, previous: ShiftHandover, note: string) {
  const directory = demoOperations(siteId)
  const live = directory.handovers.find(item => item.id === previous.id)
  if (!live || live.revision !== previous.revision || live.confirmation) throw new Error('此记录已被更新，请重新打开交接班详情。')
  const saved = { ...live, revision: live.revision + 1, confirmation: { by: live.to, at: Date.now(), note: note.trim() } }
  saveDirectory(siteId, { ...directory, handovers: directory.handovers.map(item => item.id === saved.id ? saved : item) })
  return saved
}

export function workloadEntries(orders: WorkOrder[], inspections: InspectionRecord[], defects: Defect[], handovers: ShiftHandover[]) {
  const rows: WorkloadEntry[] = []
  for (const order of orders) if (order.status === 'completed' && order.completedAt !== null && Number.isFinite(order.completedAt)) {
    rows.push({ id: order.id, person: order.assignee.trim() || '未指派', type: 'order', time: order.completedAt, summary: order.title })
  }
  for (const record of inspections) rows.push({ id: record.id, person: record.actor.trim() || '未记录', type: 'inspection',
    time: record.executedAt, summary: record.planName })
  for (const defect of defects) {
    const entry = defect.history.find(event => event.status === 'closed')
    if (entry) rows.push({ id: defect.id, person: entry.actor, type: 'defect', time: entry.at, summary: defect.title })
  }
  for (const handover of handovers) if (handover.confirmation) {
    rows.push({ id: handover.id, person: handover.confirmation.by, type: 'handover', time: handover.confirmation.at, summary: dutyShifts[handover.shift] + '接班' })
  }
  return rows
}
