// GET fixtures for the authenticated experience. No tokens, passwords, browser
// storage or service connections. Mutations remain blocked in station.mjs.
const siteId = '@current-station'
const iso = stamp => new Date(stamp).toISOString()
const hour = 3600000
const dayMs = hour * 24
const permissionRows = [
  ['monitor.view', '查看运行总览和大屏', '运行监测'],
  ['devices.view', '查看设备和实时测点', '运行监测'],
  ['analysis.view', '查看历史和用能分析', '运行监测'],
  ['analysis.readings', '录入抄表与登记换表', '用能计量'],
  ['analysis.billing', '归档用能账单', '用能计量'],
  ['alarms.view', '查看告警', '告警处置'],
  ['alarms.manage', '确认告警和添加备注', '告警处置'],
  ['alarms.configure', '配置和停用站端值守规则', '告警处置'],
  ['devices.control', '出线分合闸', '设备管理'],
  ['workorders.view', '查看工单', '工单与巡检'],
  ['workorders.manage', '创建和处理工单', '工单与巡检'],
  ['inspections.view', '查看巡检计划和记录', '工单与巡检'],
  ['inspections.manage', '维护计划和提交巡检', '工单与巡检'],
  ['drawings.view', '查看一次图和示例图', '图形组态'],
  ['drawings.edit', '编辑画面和切换工况', '图形组态'],
  ['drawings.publish', '发布画面', '图形组态'],
  ['notifications.manage', '保存个人通知偏好', '通知'],
]

function directory(user) {
  const permissions = permissionRows.filter(([id]) => user.permissions.includes(id))
    .map(([id, label, category]) => ({ id, label, category }))
  const ids = permissions.map(p => p.id)
  const view = ids.filter(id => id.endsWith('.view') || id === 'notifications.manage')
  const groups = [
    ['customer-admin', '客户管理员', ids],
    ['viewer', '查看人员', view],
    ['operator', '运维人员', ids.filter(id => view.includes(id) || id.endsWith('.manage'))],
    ['editor', '组态人员', ids.filter(id => view.includes(id) || id.startsWith('drawings.'))],
    ['patrol', '巡检协作组', ids.filter(id => view.includes(id) || id === 'inspections.manage')],
  ].map(([id, name, permissions]) => ({ id, name, permissions, builtin: id !== 'patrol', memberCount: 0 }))
  function account(id, username, name, groupId, departmentId, positionId, siteScope, enabled = true, denials = []) {
    const group = groups.find(item => item.id === groupId)
    group.memberCount++
    return { id, username, name, administrator: groupId === 'customer-admin', groupId, departmentId, positionId,
      siteScope, enabled, mustChangePassword: false, grants: [], denials,
      permissions: group.permissions.filter(key => !denials.includes(key)) }
  }
  const accounts = [
    account(user.id, user.username, user.name, 'customer-admin', 'ops', 'lead', 'all'),
    account('demo-duty', 'demo.duty', '运行值班员', 'viewer', 'ops', 'duty', [siteId]),
    account('demo-operator', 'demo.operator', '设备运维员', 'operator', 'service', 'repair', 'all'),
    account('demo-patrol', 'demo.patrol', '现场巡检员', 'patrol', 'service', 'inspect', [siteId], true,
      view.filter(id => id === 'analysis.view')),
    account('demo-editor', 'demo.editor', '组态工程师', 'editor', 'engineering', 'designer', [], false),
  ]
  return { accounts, groups, permissions }
}

function organization(frame) {
  return {
    sites: [{ id: siteId, name: frame.site?.name || '当前采集站' }],
    departments: [
      { id: 'ops', name: '运行管理部', parentId: null },
      { id: 'service', name: '设备维护组', parentId: 'ops' },
      { id: 'engineering', name: '工程技术部', parentId: null },
    ],
    positions: [
      ['lead', '站点负责人', 'ops'], ['duty', '值班员', 'ops'], ['repair', '运维员', 'service'],
      ['inspect', '巡检员', 'service'], ['designer', '组态工程师', 'engineering'],
    ].map(([id, name, departmentId]) => ({ id, name, departmentId })),
  }
}

// Stable per-session timestamps and descending identifiers keep cursors valid
// even when the gateway replay loops. Historical entries are labelled examples.
function auditRows(started, user) {
  const cases = [
    ['account.update', 'demo-patrol', 'demo.patrol', '核对巡检员的站点范围'],
    ['permission-group.update', 'patrol', '巡检协作组', '调整巡检组的告警查看权限'],
    ['position.update', 'inspect', '巡检员', '调整岗位归属到设备维护组'],
    ['analysis.templates.save', 'weekly', '运维周报', '更新周报模板中的分项汇总'],
    ['account.update', 'demo-duty', 'demo.duty', '调整运行值班员的通知偏好'],
    ['notifications.update', 'shift', '交接班通知', '调整交接班提醒时间'],
    ['analysis.tariffs.save', 'day', '分时电价', '更新峰谷时段'],
  ]
  const rows = []
  function event(at, action, actorId, actorUsername, targetId, targetLabel, detail, result = 'success') {
    rows.push({ id: rows.length + 1, type: ['login', 'logout'].includes(action) ? 'login' : 'operation',
      action, result, actorId, actorUsername, targetId, targetLabel, detail, occurredAt: iso(at) })
  }
  for (let day = 90; day > 0; day--) {
    const at = started - day * dayMs + (day * 17 % 60) * 60000
    const operator = day % 2 ? ['demo-duty', 'demo.duty'] : ['demo-operator', 'demo.operator']
    if (day % 7 === 1) event(at - 60000, 'login', null, null, null, null, '示例记录 · 验证未通过', 'failure')
    event(at, 'login', ...operator, null, null, '示例记录 · 值班人员登录')
    event(at + hour, 'report.scheduled', null, '定时任务', 'daily', '运行日报', '示例记录 · 归档上日运行摘要')
    if (day % 3 === 1) {
      const [action, id, label, description] = cases[day % cases.length]
      event(at + 3 * hour, action, null, '示例管理员', id, label, '示例记录 · ' + description)
    }
    event(at + 8 * hour, 'logout', ...operator, null, null, '示例记录 · 完成交接班')
  }
  event(started, 'login', user.id, user.username, null, null, '进入本次在线体验')
  return rows.reverse()
}

function audit(query, started, user, reply) {
  const read = key => query.get(key)?.trim() || ''
  const type = read('type'), result = read('result'), action = read('action'), text = read('q').toLowerCase()
  const from = read('from'), to = read('to'), limit = query.get('limit') ?? '50'
  const offset = query.get('utcOffsetMinutes') ?? '0', before = read('before')
  const validDay = day => !day || (/^\d{4}-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day)) &&
    iso(Date.parse(day)).startsWith(day))
  if ([...query.keys()].some(k => query.getAll(k).length > 1) ||
      !['', 'login', 'operation'].includes(type) || !['', 'success', 'failure'].includes(result) ||
      !validDay(from) || !validDay(to) || (from && to && from > to) || text.length > 100 || action.length > 64 ||
      !/^[+-]?(0|[1-9]\d{0,2})$/.test(offset) || Math.abs(Number(offset)) > 840 ||
      !/^[1-9]\d{0,2}$/.test(limit) || Number(limit) > 100 ||
      (before && (!/^[1-9]\d{0,18}$/.test(before) || BigInt(before) >= 2n ** 63n))) {
    return reply({ error: '请核对审计筛选条件、日期和分页参数。' }, 400)
  }
  const rows = auditRows(started, user).filter(row => {
    const day = iso(Date.parse(row.occurredAt) + Number(offset) * 60000).slice(0, 10)
    return (!type || row.type === type) && (!result || row.result === result) && (!action || row.action === action) &&
      (!before || row.id < Number(before)) && (!from || day >= from) && (!to || day <= to) &&
      [row.actorUsername, row.targetLabel, row.action, row.detail].join(' ').toLowerCase().includes(text)
  })
  const events = rows.slice(0, Number(limit))
  return reply({ events, nextCursor: events.length < rows.length ? events.at(-1).id : null })
}

function spares(frame, started) {
  const project = frame.site?.projectId
  const catalog = project === 'solar-station' ? [
    ['PV-FUSE', '光伏直流熔芯', 'gPV 15 A', '只'], ['PV-CON', '组串连接器', '4 mm²', '套'],
  ] : project === 'storage-station' ? [
    ['ESS-FLT', '储能柜进风滤网', '300 × 300 mm', '片'], ['ESS-FAN', '变流器散热风扇', 'DC 24 V', '只'],
  ] : [
    ['LV-FUSE', '低压熔芯', '10 A', '只'], ['LV-CON', '接触器辅助触点', '1NO + 1NC', '套'],
  ]
  catalog.push(['SP-RLY', '中间继电器', 'DC 24 V', '只'], ['SP-LAMP', '指示灯', 'AC 220 V', '只'])
  const parts = catalog.map(([code, name, model, unit], index) => ({
    id: String(index + 1).padStart(32, '0'), siteId, code, name, model, unit,
    location: '备件库 ' + ['A-02', 'B-03', 'B-04', 'C-06'][index],
    minimum: [6, 3, 4, 8][index], balance: [12, 2, 9, 16][index],
    revision: 1, updatedAt: iso(started - 91 * dayMs - index * hour),
  }))
  const movements = []
  parts.forEach((part, index) => {
    let balance = 0
    function record(createdAt, direction, quantity, reason) {
      balance += direction === 'in' ? quantity : -quantity
      movements.push({ id: String(100 + movements.length).padStart(32, '0'), partId: part.id, direction,
        quantity, balance, reason: '示例 · ' + reason, actorName: direction === 'in' ? '运行值班员' : '设备运维员', createdAt })
    }
    record(part.updatedAt, 'in', part.balance, '期初盘点')
    for (let week = 12; week > 0; week--) {
      const at = started - week * dayMs * 7 + index * dayMs
      const quantity = 1 + (week + index) % 4
      record(iso(at), 'in', quantity, week % 2 ? '采购到货' : '定期补库')
      record(iso(at + 2 * dayMs), 'out', quantity, ['定检领用', '计划检修', '设备保养'][week % 3])
    }
  })
  movements.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  return { parts, movements }
}

// A snapshot of the replay, not a health probe. The 5-minute strip must keep
// gaps where we have no observation, including earlier parts of the loop.
function projectRuntime(frame, reply) {
  const { timestamp: time, site, delivery, points } = frame
  if (frame.source !== 'simulation' || delivery?.mode !== 'simulation' || !site?.projectId ||
      !site.instanceId || !Number.isFinite(time) || !Array.isArray(points)) {
    return reply({ error: '当前项目没有可读取的网关回放帧。' }, 503)
  }
  const startedAt = Number.isFinite(delivery.firstSampleAt) && delivery.firstSampleAt <= time
    ? delivery.firstSampleAt : time
  const channels = delivery.channels?.length ? delivery.channels : [delivery]
  const fresh = c => c.connected === true && Number.isFinite(c.lastReceivedAt) &&
    c.lastReceivedAt <= time && time - c.lastReceivedAt <= c.staleMs
  const seen = Number.isFinite(delivery.lastReceivedAt) ? delivery.lastReceivedAt : null
  const usable = points.filter(p => ['good', 'alarm'].includes(p.quality) && Number.isFinite(p.value)).length
  const status = delivery.connected === false || channels.every(c => c.connected === false) ? 'error'
    : !fresh(delivery) || !channels.every(fresh) || !points.length || usable !== points.length ? 'warning' : 'ok'
  const summary = { ok: '当前回放帧完整', warning: '回放通道或测点数据不完整', error: '回放帧显示采集已断开' }[status]
  const gateway = {
    id: 'gateway', group: 'connection', name: '仿真网关回放', status, summary,
    detail: '仅展示仿真样本，时间和运行时长按回放时钟计算。未连接现场设备或生产服务。',
    latencyMs: null, lastSeenAt: seen, since: time,
    metrics: [
      { label: '采集来源', value: '网关仿真样本' },
      { label: '网关编号', value: channels.map(c => c.gatewayId).join('、') },
      { label: '推送周期', value: delivery.intervalMs + ' ms' },
      { label: '有效测点', value: usable + ' / ' + points.length },
      { label: '回放帧数', value: String(delivery.frames) },
    ],
    inspection: {
      route: ['网关样本', '本地回放', site.name || '当前项目'], direction: '只读', protocol: '静态 JSON',
      facts: [], tables: [{ title: '采集通道', columns: ['网关编号', '回放状态', '帧数'],
        rows: channels.map(c => [c.gatewayId, fresh(c) ? '有数据' : c.connected === false ? '断开' : '未确认', String(c.frames)]) }],
    },
    observations: [{ time, status, latencyMs: null, lastSeenAt: seen, summary }],
  }
  const unobserved = (id, group, name) => ({
    id, group, name, status: 'unknown', summary: '未检测真实服务',
    detail: '本次体验只读取静态数据，不提供服务健康检查或响应时间。', latencyMs: null,
    lastSeenAt: null, since: startedAt, metrics: [],
  })
  return reply({
    project: { id: site.projectId, name: site.name || '当前项目', instanceId: site.instanceId,
      version: ['离线回放', site.release].filter(Boolean).join(' '), profile: 'simulation' },
    startedAt, checkedAt: time, serverTime: time, intervalMs: 10000, storageOk: true,
    components: [gateway, unobserved('api', 'service', '项目 API'), unobserved('database', 'database', '站端数据库')],
    timeline: [{ time: Math.floor(time / 300000) * 300000, states: { gateway: status }, dbMs: null, apiMs: null }],
    events: [],
  })
}

export function administration(path, query, frame, user, reply) {
  const started = globalThis.HNExperience?.started || frame.timestamp
  switch (path) {
    case 'project-runtime': return projectRuntime(frame, reply)
    case 'accounts': return reply({ accounts: directory(user).accounts })
    case 'permission-groups': {
      const { groups, permissions } = directory(user)
      return reply({ groups, permissions })
    }
    case 'organization': return reply(organization(frame))
    case 'audit': return audit(query, started, user, reply)
    case 'spare-parts': return reply(spares(frame, started))
  }
}
