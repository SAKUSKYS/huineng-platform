import type { Point, Telemetry } from './model'
import { deviceCode } from './deviceData'
import { isValidPoint } from './pointDisplay'

export type Mapping = {
  id: string; topic: string; field: string; point: string; unit: string; gateway: string
  factor: number; offset: number
}
export type Check = {
  category: '通道' | '点表' | '映射'; name: string; point?: string; mapping?: string
  reason: string; detail: string; level: '关键' | '提示' | '正常'
  description: string; advice: string; exceptionKey?: string
}
export type CheckException = { key: string; title: string; reason: string; created: number }
export type CheckStatus = '需核对' | '已例外' | '通过'
export type CheckResult = Check & { status: CheckStatus; exception?: CheckException }

export function decodeExceptions(data: unknown): CheckException[] {
  if (!Array.isArray(data)) throw new Error('例外记录格式不正确')
  const keys = new Set<string>()
  return data.map(item => {
    if (!item || typeof item.key !== 'string' || !item.key || keys.has(item.key) ||
      typeof item.title !== 'string' || typeof item.reason !== 'string' || !item.reason.trim() || item.reason.length > 200 ||
      !Number.isSafeInteger(item.created) || item.created <= 0 || item.created >= 8e15) throw new Error('例外记录无效')
    keys.add(item.key)
    return { key: item.key, title: item.title, reason: item.reason.trim(), created: item.created }
  })
}

export function checkResults(checks: Check[], exceptions: CheckException[]): CheckResult[] {
  const byKey = new Map(exceptions.map(entry => [entry.key, entry]))
  return checks.map(item => {
    const exception = item.level === '提示' && item.exceptionKey ? byKey.get(item.exceptionKey) : undefined
    return { ...item, exception, status: !item.reason ? '通过' : exception ? '已例外' : '需核对' }
  })
}

function pointAdvice(errors: string[]) {
  if (!errors.length) return '当前测点满足检查条件。变更点表后请重新检查。'
  const actions = []
  if (errors.some(error => /编号|名称/.test(error))) actions.push('核对设备编码及测点名称，确保设备和字段组成的编号唯一。')
  if (errors.includes('无单位校验规则')) actions.push('参照设备点表核实自定义字段的单位和倍率。')
  if (errors.some(error => error.startsWith('单位应为'))) actions.push('按设备量程核对上报单位和倍率，修正后复核读数。')
  if (errors.some(error => error.includes('开关'))) actions.push('核对开关量字段和分合位编码，状态只接受 0 或 1。')
  if (errors.some(error => /缺测|时间/.test(error))) actions.push('检查设备通信、采样周期和网关时钟，收到有效新样本后重新检查。')
  return actions.join('')
}
export const maxMappings = 250

// Unit definitions mirror gateway/model.py. Empty units on switches and power factor are intentional.
const units = new Map<string, string>()
for (const [unit, keys] of Object.entries({
  V: 'u ua ub uc vab vbc vca udc vmin vmax', kV: 'uab ubc uca', A: 'i ia ib ic idc', kW: 'p pdc',
  kvar: 'q', kVA: 'kva', Hz: 'f', '℃': 'temp supply ret panel tmin tmax', '%': 'thdu thdi unbu unbi dimming eff soc soh',
  rpm: 'rpm', 'N·m': 'torque', 'mm/s': 'vibration', lx: 'lux', 'm³/h': 'flow', 'W/m²': 'irr', 'kΩ': 'insulation', '': 's pf',
})) for (const key of keys.split(' ')) units.set(key, unit)

export const topicFor = (point: Point) => 'telemetry/' + deviceCode(point) + '/' + point.id.split('.')[1]
export function newMapping(point?: Point, gateway = ''): Mapping {
  return { id: '', topic: point ? topicFor(point) : '', field: 'value', point: point?.id ?? '', unit: point?.unit ?? '', gateway, factor: 1, offset: 0 }
}

export function decodeMappings(data: unknown): Mapping[] {
  if (!Array.isArray(data) || data.length > maxMappings) throw new Error('映射表格式或数量不正确。')
  const ids = new Set<string>()
  return data.map(row => {
    if (!row || ![row.id, row.topic, row.field, row.point, row.unit, row.gateway].every(item => typeof item === 'string' && item.length <= 256)
      || !/^[a-zA-Z0-9-]{1,64}$/.test(row.id) || ids.has(row.id) || !Number.isFinite(row.factor) || !Number.isFinite(row.offset)) {
      throw new Error('映射记录字段或编号不正确。')
    }
    ids.add(row.id)
    const { id, topic, field, point, unit, factor, offset, gateway } = row
    return { id, topic, field, point, unit, factor, offset, gateway }
  })
}

export function mappingIssues(rule: Mapping, others: Mapping[], points: Point[], gateway: string) {
  const errors: string[] = []
  const point = points.find(item => item.id === rule.point)
  if (!point) errors.push('目标测点不在当前点表')
  else if (point.unit !== rule.unit) errors.push('目标单位不一致，应为 ' + (point.unit || '无单位'))
  if (rule.gateway !== gateway) errors.push('网关标识已变化，需重新绑定')
  if (!rule.topic.trim() || rule.topic.length > 256 || /[+#\u0000-\u001f]/.test(rule.topic)) errors.push('请填写明确的发布主题，不含 +、# 或控制字符')
  if (!rule.field || rule.field.length > 128 || rule.field.split('.').some(key =>
    !/^[\p{L}\p{N}_-]+$/u.test(key) || ['__proto__', 'constructor', 'prototype'].includes(key))) errors.push('字段路径应为以点分隔的键名，如 data.power')
  if (!Number.isFinite(rule.factor) || rule.factor === 0 || !Number.isFinite(rule.offset)) errors.push('倍率须非零，倍率和偏移须为有效数值')
  if (point?.id.endsWith('.s') && (rule.factor !== 1 || rule.offset !== 0)) errors.push('开关量仅支持原值映射')
  if (points.filter(item => item.id === rule.point).length > 1) errors.push('目标测点编号不唯一')
  const peers = others.filter(item => item.id !== rule.id)
  if (peers.some(item => item.field === rule.field && item.topic === rule.topic)) errors.push('主题与字段已被占用')
  if (peers.some(item => item.point === rule.point)) errors.push('该测点已有映射')
  return errors
}

export function trial(rule: Mapping, topic: string, payload: string) {
  if (topic !== rule.topic) return { error: '发布主题与映射主题不一致。' }
  if (!payload.trim() || payload.length > 65536) return { error: '请输入 1 到 65536 字符的 JSON 样报文。' }
  let data: unknown
  try { data = JSON.parse(payload) } catch { return { error: 'JSON 格式错误，请检查引号和逗号。' } }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { error: '报文顶层应为 JSON 对象。' }
  if ('device' in data && data.device !== rule.point.split('.')[0]) return { error: '报文 device 与目标设备不一致。' }
  if ('unit' in data && data.unit !== rule.unit) return { error: '报文 unit 与目标单位不一致，请核实原始数据单位。' }
  let raw: unknown = data
  for (const key of rule.field.split('.')) {
    if (!raw || typeof raw !== 'object' || !Object.hasOwn(raw, key)) return { error: '报文中找不到字段 ' + rule.field }
    raw = (raw as Record<string, unknown>)[key]
  }
  const numeric = typeof raw === 'number' ? raw : typeof raw === 'string' && /^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw.trim()) ? Number(raw) : NaN
  if (!Number.isFinite(numeric)) return { error: '字段缺测或不是有效数值。' }
  const value = numeric * rule.factor + rule.offset
  if (!Number.isFinite(value)) return { error: '换算结果超出数值范围。' }
  if (rule.point.endsWith('.s') && ![0, 1].includes(value)) return { error: '开关状态仅接受 0 或 1。' }
  return { raw: numeric, value }
}

export function checkStation(frame: Telemetry | undefined, mappings: Mapping[], mappingReadFailed = false): Check[] {
  const points = frame?.points ?? []
  const rows: Check[] = []
  const delivery = frame?.delivery
  const channelErrors: string[] = []
  if (!frame || !points.length) channelErrors.push('尚未取得站点点表')
  if (!delivery) channelErrors.push('未提供网关通道信息')
  else {
    if (!delivery.connected) channelErrors.push(delivery.sentAt ? '网关断联' : '等待首次上报')
    if (!delivery.gatewayId) channelErrors.push('缺少网关标识')
    if (!(delivery.intervalMs > 0 && delivery.staleMs > delivery.intervalMs)) channelErrors.push('上报周期或超时设置需核对')
  }
  if (frame?.scenario === 'offline') channelErrors.push('站点上报离线状态')
  rows.push({ category: '通道', name: delivery?.gatewayId || '当前站点', detail: !delivery ? '未接入推送' : Number.isFinite(delivery.frames) ? '接收 ' + delivery.frames + ' 帧' : '未提供接收帧数',
    reason: channelErrors.join('；'), level: channelErrors.length ? '关键' : '正常',
    description: '站点须提供点表、有效的网关标识和连接状态，超时时间应大于上报周期。',
    advice: channelErrors.length ? '在接入调试核对网关标识、最近接收时间和采集周期。确认服务已接收新帧后再检查。' : '检查时网关连接正常，未验证外部 MQTT 代理。' })
  const ids = new Set<string>()
  const duplicates = new Set<string>()
  for (const { id } of points) {
    if (ids.has(id)) duplicates.add(id)
    ids.add(id)
  }
  const devices = new Map<string, string>()
  for (const point of points) {
    const errors: string[] = []
    const code = deviceCode(point)
    if (!/^[\w-]+\.[\w-]+$/.test(point.id) || !point.name?.trim() || !point.device?.trim()) errors.push('编号或名称不完整')
    if (duplicates.has(point.id)) errors.push('测点编号重复')
    if (devices.has(code) && devices.get(code) !== point.device) errors.push('同一设备编码对应不同名称')
    devices.set(code, point.device)
    const expected = units.get(point.id.split('.')[1])
    if (expected === undefined) errors.push('无单位校验规则')
    else if (expected !== point.unit) errors.push('单位应为 ' + (expected || '无单位'))
    if (!isValidPoint(point)) errors.push('缺测或数据失效')
    else if (point.id.endsWith('.s') && point.value !== 0 && point.value !== 1) errors.push('开关状态超出 0、1')
    if (!Number.isFinite(point.time) || point.time <= 0) errors.push('采样时间无效')
    else if (frame && delivery && frame.timestamp - point.time > delivery.staleMs) errors.push('采样时间已超时')
    else if (frame && delivery && point.time - frame.timestamp > delivery.staleMs) errors.push('采样时间晚于快照，超出容差')
    // The only deferrable point issue is a missing unit rule. Never suppress a concurrent data or identity fault.
    const hint = expected === undefined && errors.length === 1
    rows.push({ category: '点表', point: point.id, name: point.device + ' · ' + point.name,
      detail: point.id + ' · ' + (isValidPoint(point) ? point.value + ' ' + point.unit : '缺测'), reason: errors.join('；'),
      level: hint ? '提示' : errors.length ? '关键' : '正常',
      exceptionKey: hint ? JSON.stringify(['unit', delivery?.gatewayId, point.id, point.device, point.name, point.unit]) : undefined,
      description: '检查编号唯一性、名称、单位、读数和采样时间。' +
        (expected === undefined ? '当前字段无预设单位。' : '预期单位为' + (expected || '无单位') + '。') +
        (delivery ? '采样与快照的时间差上限为 ' + delivery.staleMs + ' ms。' : ''),
      advice: pointAdvice(errors) })
  }
  if (!mappings.length) rows.push({ category: '映射', name: '本机 MQTT 映射', detail: mappingReadFailed ? '读取失败' : '0 条',
    reason: mappingReadFailed ? '映射存储不可读，无法校验' : '暂无映射，未校验', level: mappingReadFailed ? '关键' : '提示',
    exceptionKey: mappingReadFailed ? undefined : JSON.stringify(['no-mapping', delivery?.gatewayId]),
    description: '本机映射用于试算 MQTT 样报文。未建立映射时无法核对主题、字段与目标测点。',
    advice: mappingReadFailed ? '先检查浏览器存储权限与映射文件，恢复读取后再检查。' : '如需试算，请在接入调试建立映射并解析样报文。本站不使用本机映射时可记录例外。' })
  for (const rule of mappings) {
    const errors = mappingIssues(rule, mappings, points, delivery?.gatewayId ?? '')
    rows.push({ category: '映射', name: rule.point, mapping: rule.id, point: rule.point, detail: rule.topic + ' · ' + rule.field,
      reason: errors.join('；'), level: errors.length ? '关键' : '正常',
      description: '目标测点和主题字段组合应唯一，绑定单位、网关须匹配当前点表。当前倍率 ' + rule.factor + '，偏移 ' + rule.offset + '。',
      advice: errors.length ? '打开调试映射，按检查结果修正绑定或冲突项，用实际样报文核对换算值，保存后重查。' : '映射与当前点表一致，可用样报文验证实际字段及换算值。' })
  }
  return rows
}
