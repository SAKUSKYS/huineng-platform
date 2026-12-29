import assert from 'node:assert/strict'
import { test } from 'node:test'
import { administration } from '../administration.mjs'

const frame = { timestamp: Date.parse('2026-06-16T17:00:00Z'), site: { projectId: 'enterprise-demo', name: '演示站' } }
const user = { id: 'demo', username: '演示账号', name: '站点管理员', permissions: [
  'monitor.view', 'devices.view', 'analysis.view', 'inspections.view', 'inspections.manage',
  'drawings.view', 'drawings.edit', 'drawings.publish', 'notifications.manage',
], privateField: 'must-not-be-returned' }
const get = (path, search = '', site = frame) =>
  administration(path, new URLSearchParams(search), site, user, (body, status = 200) => ({ body, status }))

test('项目运行状态只反映当前网关回放，服务和数据库不填健康结论或耗时', () => {
  const time = frame.timestamp + 2000
  const delivery = { mode: 'simulation', gatewayId: 'sample', connected: true, intervalMs: 2000,
    lastReceivedAt: time, staleMs: 8000, firstSampleAt: frame.timestamp, frames: 2 }
  const sample = { source: 'simulation', site: { ...frame.site, instanceId: 'replay-test', release: '0.1' },
    timestamp: time, delivery, points: [{ quality: 'good', value: 1 }, { quality: 'alarm', value: 0 }] }
  const runtime = patch => get('project-runtime', '', { ...sample, ...patch })
  const { body, status } = runtime()
  assert.equal(status, 200)
  assert.equal(body.project.id, frame.site.projectId)
  assert.match(body.project.version, /离线回放/)
  assert.equal(body.startedAt, frame.timestamp)
  assert.equal(body.serverTime, time)
  assert.equal(body.checkedAt, time)
  assert.ok(body.intervalMs > 0)
  const [gateway, ...services] = body.components
  assert.equal(gateway.id, 'gateway')
  assert.equal(gateway.status, 'ok')
  assert.equal(gateway.lastSeenAt, time)
  assert.equal(gateway.observations[0].time, time)
  assert.deepEqual(services.map(c => c.id), ['api', 'database'])
  assert.ok(services.every(c => c.status === 'unknown' && c.lastSeenAt === null && c.latencyMs === null))
  assert.deepEqual(body.timeline, [{ time: time - time % 300000, states: { gateway: 'ok' }, dbMs: null, apiMs: null }])
  assert.deepEqual(body.events, [])
  const stale = { ...delivery, gatewayId: 'east', lastReceivedAt: time - 9000 }
  const mixed = runtime({ delivery: { ...delivery, channels: [delivery, stale] } }).body.components[0]
  assert.equal(mixed.status, 'warning')
  assert.equal(mixed.inspection.tables[0].rows.length, 2)
  assert.equal(runtime({ points: [{ quality: 'stale', value: null }] }).body.components[0].status, 'warning')
  assert.equal(runtime({ delivery: { ...delivery, connected: false } }).body.components[0].status, 'error')
  assert.equal(runtime({ source: 'ingest' }).status, 503)
  assert.equal(runtime({ delivery: undefined }).status, 503)
  assert.equal(get('project-runtime/restart'), undefined)
})

test('账号、岗位、部门和权限目录一致，未处理的请求交还调用方', () => {
  const { accounts } = get('accounts').body
  const { groups, permissions } = get('permission-groups').body
  const organization = get('organization').body
  assert.deepEqual(organization.sites, [{ id: '@current-station', name: '演示站' }])
  assert.equal(accounts[0].id, user.id)
  assert.doesNotMatch(JSON.stringify(accounts), /must-not-be-returned/)
  for (const entry of accounts) {
    assert(organization.positions.some(p => p.id === entry.positionId && p.departmentId === entry.departmentId))
    assert(organization.departments.some(d => d.id === entry.departmentId))
    assert(groups.some(g => g.id === entry.groupId))
    assert(entry.permissions.every(id => permissions.some(p => p.id === id) && !entry.denials.includes(id)))
  }
  for (const group of groups) assert.equal(group.memberCount, accounts.filter(a => a.groupId === group.id).length)
  for (const path of ['accounts/reset-password', 'spare-parts/movements', 'metering', 'unknown']) assert.equal(get(path), undefined)
})

test('两类审计均支持多页、关键词、日期和时区筛选', () => {
  for (const type of ['login', 'operation']) {
    const events = []
    const params = new URLSearchParams({ type, limit: '50' })
    for (let i = 0; i < 10; i++) {
      const { body } = get('audit', params)
      events.push(...body.events)
      if (body.nextCursor === null) break
      params.set('before', body.nextCursor)
    }
    assert(events.length > 100)
    assert(events.every((e, i) => e.type === type && (!i || events[i - 1].id > e.id)))
    assert(Date.parse(events[0].occurredAt) - Date.parse(events.at(-1).occurredAt) > 80 * 86400000)
  }
  assert(get('audit', 'type=operation&action=account.update&q=巡检').body.events.length)
  assert(get('audit', 'type=login&result=failure').body.events.length)
  assert.equal(get('audit', 'from=2026-06-17&utcOffsetMinutes=480').body.events[0].actorId, user.id)
  assert.equal(get('audit', 'from=2026-06-17&utcOffsetMinutes=0').body.events.length, 0)
  for (const query of ['limit=0', 'limit=101', 'from=2026-02-31', 'before=-1', 'type=login&type=operation']) {
    assert.equal(get('audit', query).status, 400)
  }
})

test('四站示例出入库流水逐笔结余与库存一致', () => {
  for (const projectId of ['enterprise-demo', 'power-room', 'solar-station', 'storage-station']) {
    const { parts, movements } = get('spare-parts', '', { ...frame, site: { projectId } }).body
    assert.equal(movements.length, 100)
    assert.equal(new Set(movements.map(m => m.id)).size, movements.length)
    assert(parts.some(p => p.minimum >= p.balance))
    assert(parts[0].code.startsWith(projectId === 'storage-station' ? 'ESS' : projectId === 'solar-station' ? 'PV' : 'LV'))
    const stock = new Map()
    for (const m of movements.reverse()) {
      const balance = (stock.get(m.partId) ?? 0) + (m.direction === 'in' ? m.quantity : -m.quantity)
      assert.equal(m.balance, balance)
      stock.set(m.partId, balance)
    }
    for (const part of parts) assert.equal(stock.get(part.id), part.balance)
  }
})
