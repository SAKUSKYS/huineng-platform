import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const server = await createServer({ configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null } })
const { checkStation, checkResults, decodeExceptions, newMapping, decodeMappings, mappingIssues, trial } = await server.ssrLoadModule('/src/commissioning.ts')
await server.close()
const point = { id: 'in1.p', name: '有功功率', device: '1号进线', unit: 'kW', quality: 'good', time: 100000, value: 0 }
const state = { ...point, id: 'in1.s', unit: '', value: 1 }
const frame = { points: [point, state], timestamp: point.time, scenario: 'normal', delivery: {
  gatewayId: 'gw1', connected: true, intervalMs: 2000, staleMs: 8000, sentAt: point.time, frames: 40 } }
const rule = { ...newMapping(point, 'gw1'), id: 'test', field: 'data.p', factor: 2, offset: -2 }
const evaluate = json => trial(rule, rule.topic, JSON.stringify(json))

test('JSON trial checks topic, device, unit, path and explicit finite numbers', () => {
  assert.deepEqual(evaluate({ device: 'in1', unit: 'kW', data: { p: '3.5' } }), { raw: 3.5, value: 5 })
  assert.deepEqual(evaluate({ data: { p: 0 } }), { raw: 0, value: -2 })
  assert.match(trial(rule, 'another', '{}').error, /主题/)
  assert.match(trial(rule, rule.topic, '{').error, /JSON/)
  assert.match(evaluate({ device: 'in2' }).error, /设备/)
  assert.match(evaluate({ unit: 'W' }).error, /单位/)
  assert.match(evaluate({ data: { q: 4 } }).error, /字段/)
  for (const p of [false, null, '', '1e400', ['4'], {}]) assert.ok(evaluate({ data: { p } }).error)
  assert.match(trial(newMapping(state), 'telemetry/in1/s', '{"value":2}').error, /开关/)
})

test('configuration drift and duplicate targets or sources are identified', () => {
  const issues = patch => mappingIssues({ ...rule, ...patch }, [], frame.points, 'gw1').join(',')
  assert.equal(issues({}), '')
  assert.match(issues({ topic: '/x/+' }), /主题/)
  assert.match(issues({ field: 'data.__proto__.x' }), /字段/)
  assert.match(issues({ factor: 0 }), /倍率/)
  assert.match(issues({ gateway: 'gw2' }), /网关/)
  assert.match(issues({ point: 'ghost.p' }), /点表/)
  assert.match(issues({ unit: 'A' }), /单位/)
  assert.deepEqual(mappingIssues(rule, [rule], frame.points, 'gw1'), [])
  assert.equal(mappingIssues(rule, [{ ...rule, id: 'other' }], frame.points, 'gw1').length, 2)
  assert.throws(() => decodeMappings([rule, rule]))
  assert.throws(() => decodeMappings([{ ...rule, factor: null }]))
  assert.deepEqual(decodeMappings([{ ...rule, payload: 'not stored' }]), [rule])
})

test('checks distinguish missing data, device naming, unit drift, stale samples, empty mapping and offline gateway', () => {
  assert.equal(checkStation(frame, [rule]).filter(item => item.reason).length, 0)
  assert.equal(checkStation(undefined, []).filter(item => item.reason).length, 2)
  const invalid = checkStation({ ...frame, delivery: { ...frame.delivery, connected: false }, points: [point,
    { ...point, time: 1000, device: 'other', value: null, unit: 'V' }] }, [])
  assert.match(invalid[0].reason, /断联/)
  assert.match(invalid[2].reason, /重复.*名称.*单位.*缺测.*超时/)
  assert.match(invalid[3].reason, /未校验/)
})

test('only the exact non-critical hint can be deferred, never a subsequent data fault', () => {
  const custom = { ...point, id: 'in1.extra' }
  const inspect = (points, delivery = frame.delivery) => checkStation({ ...frame, points, delivery }, [])
  const baseline = inspect([custom])
  const hint = baseline[1]
  assert.equal(hint.level, '提示')
  const records = decodeExceptions([{ key: hint.exceptionKey, reason: ' 已核实自定义字段 ', created: 123, title: hint.name }])
  assert.equal(records[0].reason, '已核实自定义字段')
  assert.equal(checkResults(baseline, records)[1].status, '已例外')
  assert.equal(checkResults(inspect([{ ...custom, value: 5 }]), records)[1].status, '已例外')
  assert.equal(checkResults(inspect([{ ...custom, unit: 'V' }]), records)[1].status, '需核对')
  assert.equal(checkResults(inspect([custom], { ...frame.delivery, gatewayId: 'other' }), records)[1].status, '需核对')
  for (const change of [{ value: null }, { quality: 'stale' }, { time: frame.timestamp + 10000 }]) {
    const row = checkResults(inspect([{ ...custom, ...change }]), records)[1]
    assert.equal(row.level, '关键')
    assert.equal(row.exceptionKey, undefined)
    assert.equal(row.status, '需核对')
  }
  assert.ok(inspect([custom, custom]).filter(row => row.point).every(row => row.level === '关键'))
  assert.equal(checkResults([{ ...hint, level: '关键' }], records)[0].status, '需核对')
  assert.equal(checkStation(frame, [], true).at(-1).level, '关键')
  assert.equal(checkStation(frame, [rule]).at(-1).level, '正常')
  assert.throws(() => decodeExceptions([{ ...records[0], reason: '  ' }]))
  assert.throws(() => decodeExceptions([...records, ...records]))
})
