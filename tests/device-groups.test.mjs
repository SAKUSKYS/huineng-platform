import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({
  configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null },
})
const { changeDeviceGroups, monitorDevices, summarizeGroup, unresolvedDevice } = await vite.ssrLoadModule('/src/deviceGroups.ts')
const { currentDeviceGroupScope, readDeviceGroups } = await vite.ssrLoadModule('/src/useDeviceGroups.ts')
const { dutyBoard, startingBoards } = await vite.ssrLoadModule('/src/dashboardWidgets.ts')
await vite.close()

const name = (id, value, kind = 'area') => ({ type: 'create', id, name: value, kind })
const point = (id, value, quality = 'good', unit = 'kW') => ({ id, value, quality, unit, device: id.split('.')[0], name: id, time: 10 })

test('groups accept multiple memberships; movement and removal touch only the selected groups', () => {
  let groups = changeDeviceGroups([], name('north', '北区'))
  groups = changeDeviceGroups(groups, name('night', '夜班', 'purpose'))
  groups = changeDeviceGroups(groups, name('review', '复核', 'purpose'))
  groups = changeDeviceGroups(groups, { type: 'membership', addTo: 'north', members: ['out1', 'out2', 'out1'] })
  groups = changeDeviceGroups(groups, { type: 'membership', addTo: 'night', members: ['out1'] })
  groups = changeDeviceGroups(groups, { type: 'membership', addTo: 'review', removeFrom: 'north', members: ['out1'] })
  assert.deepEqual(groups.map(group => group.members), [['out2'], ['out1'], ['out1']])
  groups = changeDeviceGroups(groups, { type: 'delete', id: 'review' })
  assert.deepEqual(groups.map(group => group.members), [['out2'], ['out1']])
  assert.throws(() => changeDeviceGroups(groups, name('duplicate', ' 北区 ')), /同名/)
  assert.throws(() => changeDeviceGroups(groups, { type: 'membership', addTo: 'missing', members: ['out1'] }), /重新选择/)
})

test('group summary excludes the upstream incomer and distinguishes covered zero from missing', () => {
  const points = [point('in1.p', 100), point('out1.p', 44), point('out1.ia', 155, 'alarm', 'A'),
    point('out2.p', 0), point('out3.p', null, 'stale'), point('hv-in.ia', 30, 'good', 'A')]
  const devices = monitorDevices(points, false)
  assert.equal(devices.find(device => device.code === 'out1').alarms.length, 1)
  assert.equal(devices.find(device => device.code === 'out1').current.id, 'out1.ia')
  assert.deepEqual(summarizeGroup([...devices, unresolvedDevice('legacy-1')], false), {
    online: 4, offline: 1, unknown: 1, alarms: 1, branches: 3, branchesRead: 2, branchPower: 44,
  })
  const offline = summarizeGroup(monitorDevices(points, true), true)
  assert.equal(offline.branchPower, null)
  assert.equal(offline.unknown, 5)
  assert.equal(offline.alarms, 0)
  assert.equal(summarizeGroup(monitorDevices([point('out2.p', 0)], false), false).branchPower, 0)
})

test('renewable boards and group powers use only the local converter', () => {
  const devices = monitorDevices([point('out1.p', 15), point('pv1.p', 0), point('ess1.p', -77.5)], false)
  for (const [profile, device, expected] of [['solar', 'pv1', 0], ['storage', 'ess1', -77.5]]) {
    const { boards } = startingBoards(profile)
    for (const board of [...boards, dutyBoard('extra', undefined, profile)]) {
      assert.ok(board.widgets.flatMap(widget => widget.points).every(id => id.startsWith(device + '.')))
      assert.equal(board.widgets[0].points[0], device + '.p')
    }
    const summary = summarizeGroup(devices, false, device)
    assert.equal(summary.branchPower, expected)
    assert.equal(summary.branchesRead, 1)
  }
  assert.equal(summarizeGroup(devices, false).branchPower, 15)
  assert.equal(startingBoards().boards[0].name, '配电值班')
})

test('dashboard read scope isolates identities and stations, and returns a copy', () => {
  const user = name => ({ mode: 'authenticated', user: { id: name } })
  const property = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const storage = new Map()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: key => storage.get(key) } })
  try {
    const scope = currentDeviceGroupScope(user('example'), 'station-A')
    const groups = [{ id: 'test', name: '测试区域', kind: 'area', members: ['in1', 'in1'] }]
    storage.set('huineng.device-groups.v1.' + scope, JSON.stringify({ revision: 1, groups }))
    const read = readDeviceGroups(scope)
    assert.deepEqual(read[0].members, ['in1'])
    read[0].members.push('out1')
    assert.deepEqual(readDeviceGroups(scope)[0].members, ['in1'])
    assert.deepEqual(readDeviceGroups(currentDeviceGroupScope(user('second'), 'station-A')), [])
    assert.deepEqual(readDeviceGroups(currentDeviceGroupScope(user('example'), 'station-B')), [])
    assert.equal(currentDeviceGroupScope({ mode: 'login', user: null }), undefined)
  } finally {
    if (property) Object.defineProperty(globalThis, 'localStorage', property)
    else delete globalThis.localStorage
  }
})
