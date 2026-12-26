import type { Point } from './model'
import { stationName } from './projectProfile'
import type { AlarmLevel } from './useMonitoringFeed'

export const connectionSource = '@connection'
export const operators = {
  gt: '大于', gte: '大于或等于', lt: '小于', lte: '小于或等于', eq: '等于',
  alarm: '质量为越限', stale: '数据失效', offline: '连接中断或全部测点失效',
} as const
export type Operator = keyof typeof operators
export type Condition = { pointId: string; operator: Operator; threshold: number | null }
export type ActiveHours = { start: string; end: string }
export type AutomationRule = {
  id: string; version: number; name: string; enabled: boolean; logic: 'all' | 'any'
  conditions: Condition[]; hours: ActiveHours | null; level: AlarmLevel
  notice: boolean; workDraft: boolean
}
export type Snapshot = { points: readonly Point[]; timestamp?: number; telemetryError: boolean; time: number }
export type ConditionResult = { label: string; expectation: string; reading: string; matched: boolean | null; device?: string }
export type RuleResult = { matched: boolean | null; inWindow: boolean; conditions: ConditionResult[] }
export type WorkDraft = { device: string; title: string; description: string }
export type AutomationExecution = {
  id: string; ruleId: string; ruleName: string; time: number; mode: 'auto' | 'manual'; level: AlarmLevel
  result: RuleResult; notice: boolean; draft: WorkDraft | null
}
export type AutomationHistory = {
  rules: AutomationRule[]; executions: AutomationExecution[]
  latches: Record<string, { active: boolean; sampleTime: number }>
}

export const isNumericOperator = (operator: Operator) => ['gt', 'gte', 'lt', 'lte', 'eq'].includes(operator)
export function availableOperators(pointId: string) {
  return (Object.keys(operators) as Operator[]).filter(operator =>
    pointId === connectionSource ? operator === 'offline' : operator !== 'offline')
}

const formatNumber = new Intl.NumberFormat('zh-CN', { maximumSignificantDigits: 8 })
const formatReading = (value: number, unit?: string) => formatNumber.format(value) + (unit ? ' ' + unit : '')

export function conditionExpectation(condition: Condition, point?: Point) {
  return operators[condition.operator] + (isNumericOperator(condition.operator)
    ? condition.threshold === null ? '（未填阈值）' : ' ' + formatReading(condition.threshold, point?.unit) : '')
}

function minutes(value: string) {
  const [hour, minute] = value.split(':').map(Number)
  return hour * 60 + minute
}

function insideHours(window: ActiveHours | null, time: number) {
  if (!window) return true
  const now = new Date(time)
  const position = now.getHours() * 60 + now.getMinutes()
  const start = minutes(window.start)
  const end = minutes(window.end)
  return start < end ? position >= start && position < end : position >= start || position < end
}

function compare(operator: Operator, value: number, threshold: number) {
  switch (operator) {
    case 'gt': return value > threshold
    case 'gte': return value >= threshold
    case 'lt': return value < threshold
    case 'lte': return value <= threshold
    case 'eq': return value === threshold
    default: return null
  }
}

function evaluate(condition: Condition, point: Point | undefined, snapshot: Snapshot): ConditionResult {
  const expectation = conditionExpectation(condition, point)
  if (condition.pointId === connectionSource) {
    if (snapshot.telemetryError) return { label: '站点采集连接', expectation, reading: '连接中断', matched: true }
    if (snapshot.timestamp === undefined || !snapshot.points.length) {
      return { label: '站点采集连接', expectation, reading: '等待采集', matched: null }
    }
    const noReadings = snapshot.points.every(measurement => measurement.quality === 'stale' || measurement.value === null)
    return { label: '站点采集连接', expectation, reading: noReadings ? '全部测点失效' : '采集正常', matched: noReadings }
  }
  const label = point ? point.device + ' · ' + point.name : condition.pointId || '未选择测点'
  if (!point || snapshot.timestamp === undefined || snapshot.telemetryError) {
    return { label, expectation, reading: '暂无有效采集', matched: null, device: point?.device }
  }
  const reading = point.quality === 'stale' || point.value === null ? '数据失效' : formatReading(point.value, point.unit)
  let matched: boolean | null
  if (condition.operator === 'stale') matched = point.quality === 'stale' || point.value === null
  else if (condition.operator === 'alarm') matched = point.quality === 'stale' ? null : point.quality === 'alarm'
  else matched = point.quality === 'stale' || point.value === null || !Number.isFinite(point.value) || condition.threshold === null
    ? null : compare(condition.operator, point.value, condition.threshold)
  return { label, expectation, reading, matched, device: point.device }
}

export function evaluateRule(rule: AutomationRule, snapshot: Snapshot): RuleResult {
  const points = new Map(snapshot.points.map(point => [point.id, point]))
  const conditions = rule.conditions.map(condition => evaluate(condition, points.get(condition.pointId), snapshot))
  const inWindow = insideHours(rule.hours, snapshot.time)
  const values = conditions.map(condition => condition.matched)
  const matched = !inWindow ? false : !values.length ? null : rule.logic === 'all'
    ? values.includes(false) ? false : values.includes(null) ? null : true
    : values.includes(true) ? true : values.includes(null) ? null : false
  return { matched, inWindow, conditions }
}

export function makeExecution(rule: AutomationRule, result: RuleResult, mode: AutomationExecution['mode'], time: number): AutomationExecution {
  const matched = result.conditions.filter(condition => condition.matched === true)
  const context = matched.map(condition => condition.label + '，' + condition.expectation + '，当前 ' + condition.reading)
  return {
    id: crypto.randomUUID(), ruleId: rule.id, ruleName: rule.name, time, mode, level: rule.level, result,
    notice: result.matched === true && rule.notice,
    draft: result.matched === true && rule.workDraft ? {
      device: matched.find(condition => condition.device)?.device || stationName,
      title: '联动巡查 · ' + rule.name,
      description: ['根据本机模拟联动，请核查以下状态。', ...context].join('\n'),
    } : null,
  }
}

export function validateRule(rule: AutomationRule) {
  if (!rule.name.trim() || rule.name.length > 48) throw new Error('规则名称须为 1–48 字。')
  if (!rule.conditions.length || rule.conditions.length > 6) throw new Error('请设置 1–6 条条件。')
  for (const condition of rule.conditions) {
    if (!condition.pointId || !availableOperators(condition.pointId).includes(condition.operator)) throw new Error('请选择每条条件的测点和运算符。')
    if (isNumericOperator(condition.operator) && (condition.threshold === null || !Number.isFinite(condition.threshold))) {
      throw new Error('数值比较条件需要有效阈值。')
    }
  }
  if (!rule.notice && !rule.workDraft) throw new Error('请至少选择一个模拟结果。')
  if (rule.hours) {
    const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/
    if (!time.test(rule.hours.start) || !time.test(rule.hours.end) || rule.hours.start === rule.hours.end) {
      throw new Error('请选择不同的开始和结束时间。')
    }
  }
}

export function appendExecution(history: AutomationHistory, execution: AutomationExecution) {
  history.executions.unshift(execution)
  history.executions.splice(100)
}

export function runAutomatic(history: AutomationHistory, snapshot: Snapshot) {
  const executions: AutomationExecution[] = []
  let change = false
  const sampleTime = snapshot.timestamp ?? 0
  for (const rule of history.rules) {
    if (!rule.enabled) continue
    const result = evaluateRule(rule, snapshot)
    const previous = history.latches[rule.id]
    if (result.matched === null || previous && previous.sampleTime > sampleTime && !snapshot.telemetryError) continue
    if (result.matched === previous?.active || !result.matched && !previous) continue
    history.latches[rule.id] = { active: result.matched, sampleTime }
    change = true
    if (result.matched) {
      const execution = makeExecution(rule, result, 'auto', snapshot.time)
      appendExecution(history, execution)
      executions.push(execution)
    }
  }
  return { change, executions }
}
