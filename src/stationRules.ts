import { apiFetch } from './session'
import type { Point } from './model'
import type { AlarmLevel } from './useMonitoringFeed'
import { isAnalog } from './pointDisplay'

export function starterPoints(points: ReadonlyMap<string, Point>, profile?: string) {
  const preferred = profile === 'solar' ? ['pv1.p', 'pv1.panel', 'pv1.irr', 'pv1.temp', 'pv1.eff', 'pv1.udc']
    : profile === 'storage' ? ['ess1.soc', 'ess1.p', 'ess1.tmax', 'ess1.vmin', 'ess1.vmax', 'ess1.insulation']
    : profile === 'distribution' ? ['in1.p', 'in1.i', 'in1.u', 'in1.pf', 'out1.i', 'out2.p']
    : ['in1.p', 'in1.i', 'in1.u', 'pv1.p', 'ess1.soc', 'ess1.p']
  const result: Point[] = []
  for (const id of new Set([...preferred, ...points.keys()])) {
    const p = points.get(id)
    if (p && isAnalog(p)) result.push(p)
    if (result.length === 6) break
  }
  return result
}

export type StationCondition = {
  pointId: string
  operator: 'gt' | 'lt'
  threshold: number
  recovery: number
}
export type StationReadings = Record<string, [number, number]>
export type StationConfig = StationCondition & {
  id: string | null
  version: number
  name: string
  enabled: boolean
  logic?: 'all' | 'any'
  conditions?: StationCondition[]
  holdSeconds: number
  level: AlarmLevel
}

export const stationStates = {
  active: '告警中', pending: '保持中', waiting: '等待采样', normal: '正常', disabled: '已停用',
}

export type StationRule = StationConfig & {
  id: string
  state: keyof typeof stationStates
  since: number | null
  sampleTime: number | null
  value: number | null
  readings?: StationReadings | null
  alarmId: string | null
  updatedAt: number
  updatedBy: string
}

export const eventKinds = {
  trigger: '触发告警', recovery: '自动恢复', disabled: '停用', created: '新建', updated: '修改', deleted: '删除',
}

const dispatchReasons = {
  pending: '待分配', stationDisabled: '本站通知渠道全关', stationLevel: '本站未选该级别', stationRecovery: '本站未开启恢复通知',
  noSubscription: '无本站账号订阅', noEligibleAccount: '订阅账号均无接收资格', noMatchingSubscription: '无匹配订阅',
  providerUnavailable: '供应商未接通',
}
const channels = { email: '邮件', sms: '短信', wecom: '企业微信', dingtalk: '钉钉' }
type Dispatch = {
  status: 'pending' | 'skipped' | 'unconnected'
  reason: keyof typeof dispatchReasons
  accounts: number
  assigned: number
  channels: Record<keyof typeof channels, number>
  revision: number | null
  processedAt: number | null
  preview?: { revision: number; sms: string; subject: string; email: string } | null
}

export function dispatchSummary(item: Dispatch) {
  const reason = dispatchReasons[item.reason] ?? '分配状态未知'
  if (item.status === 'pending') return '待分配'
  if (item.status === 'skipped') return '未分配 · ' + reason
  return item.accounts + ' 个账号 · ' + item.assigned + ' 次分配 · ' + reason
}

export function dispatchChannels(item: Dispatch) {
  return (Object.keys(channels) as (keyof typeof channels)[])
    .filter(key => item.channels[key] > 0).map(key => channels[key] + ' ' + item.channels[key]).join(' · ')
}

export type StationEvent = Pick<StationConfig, 'version' | 'pointId' | 'level' | 'operator' | 'threshold' | 'recovery' | 'holdSeconds' | 'logic' | 'conditions'> & {
  id: string
  ruleId: string
  ruleName: string
  kind: keyof typeof eventKinds
  time: number
  value: number | null
  alarmId: string | null
  actor: string
  reason?: string
  dispatch?: Dispatch
  readings?: StationReadings
  derived?: DerivedInput[]
}

export type DerivedInput = {pointId:string; name:string; unit:string}
export type StationSnapshot = { rules: StationRule[]; events: StationEvent[]; canManage: boolean; derived?: DerivedInput[] }
export type StationMutation = { action: 'save'; rule: StationConfig }
  | { action: 'delete'; id: string; version: number }
  | { action: 'disable'; id: string; version: number; reason: string }

export class StationError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

export async function requestStationRules(input?: StationMutation): Promise<StationSnapshot> {
  const response = await apiFetch('/api/station-rules', {
    method: input ? 'POST' : 'GET',
    headers: input ? { 'Content-Type': 'application/json', 'X-Role': 'operator' } : { 'X-Role': 'operator' },
    body: input && JSON.stringify(input),
    cache: 'no-store', signal: AbortSignal.timeout(8000),
  })
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    const message = response.status === 404 && !input ? '本站暂未提供站端值守接口。'
      : typeof data?.error === 'string' ? data.error
      : response.status === 403 ? '当前账号无权操作站端规则。' : '站端规则请求失败。'
    throw new StationError(message, response.status)
  }
  if (!Array.isArray(data?.rules) || !Array.isArray(data?.events)) throw new StationError('站端返回的规则数据不完整。', 502)
  return data
}

// Send only editable fields. Never replay an alarm state or sample as configuration.
export function configuration(rule: StationRule): StationConfig {
  const { id, version, name, enabled, pointId, operator, threshold, recovery, holdSeconds, level } = rule
  const group = rule.conditions ? { logic: rule.logic, conditions: rule.conditions.map(c => ({ ...c })) } : {}
  return { id, version, name, enabled, pointId, operator, threshold, recovery, holdSeconds, level, ...group }
}

type DraftCondition = Pick<StationCondition, 'operator' | 'pointId'> & {
  threshold: number | ''
  recovery: number | ''
}
export type StationDraft = Omit<StationConfig, 'threshold' | 'recovery' | 'holdSeconds' | 'conditions'> & DraftCondition & {
  conditions?: DraftCondition[]
  holdSeconds: number | ''
}

export function newStationDraft(point?: Point): StationDraft {
  return { id: null, version: 0, name: '', enabled: false, pointId: point?.id ?? '',
    operator: 'gt', threshold: '', recovery: '', holdSeconds: 0, level: 2 }
}

function validateCondition({ pointId, threshold, recovery, operator }: DraftCondition): StationCondition | string {
  if (!pointId) return '请选择测点。'
  if (threshold === '' || recovery === '' || ![threshold, recovery].every(n => Number.isFinite(n) && Math.abs(n) <= 1e9))
    return '触发与恢复阈值必须在 ±10 亿以内。'
  if (operator === 'gt' && recovery > threshold) return '上限规则的恢复阈值不能高于触发阈值。'
  if (operator === 'lt' && recovery < threshold) return '下限规则的恢复阈值不能低于触发阈值。'
  return { pointId, threshold, recovery, operator }
}

export function validateDraft(draft: StationDraft): StationConfig | string {
  const { name, holdSeconds, conditions, logic, ...rest } = draft
  if (!name.trim() || name.trim().length > 60) return '规则名称需填写 1 至 60 个字符。'
  const primary = validateCondition(draft)
  if (typeof primary === 'string') return primary
  if (holdSeconds === '' || !Number.isInteger(holdSeconds) || holdSeconds < 0 || holdSeconds > 3600)
    return '连续保持需填写 0 至 3600 的整数秒。'
  const result: StationConfig = { ...rest, ...primary, name: name.trim(), holdSeconds }
  if (conditions) {
    if (conditions.length > 3) return '最多支持 4 个测点。'
    const seen = new Set([primary.pointId])
    result.logic = logic ?? 'all'
    result.conditions = []
    for (const item of conditions) {
      const condition = validateCondition(item)
      if (typeof condition === 'string') return '条件 ' + (seen.size + 1) + ' · ' + condition
      if (seen.has(condition.pointId)) return '组合规则中的测点不能重复。'
      seen.add(condition.pointId)
      result.conditions.push(condition)
    }
  }
  return result
}

export function groupLabel(rule: Pick<StationConfig, 'logic' | 'conditions'>) {
  return (rule.conditions?.length ?? 0) + 1 + ' 项 · ' + (rule.logic === 'any' ? '任一满足' : '全部满足')
}

export function limits(rule: Pick<StationConfig, 'operator' | 'threshold' | 'recovery'>, unit = '') {
  const suffix = unit && ' ' + unit
  return (rule.operator === 'gt' ? '> ' : '< ') + rule.threshold + suffix +
    ' / ' + (rule.operator === 'gt' ? '≤ ' : '≥ ') + rule.recovery + suffix
}
