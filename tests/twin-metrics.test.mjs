import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, appType: 'custom',
  optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, ws: false, watch: null } })
const { livePins, equipment, energyEquipment } = await vite.ssrLoadModule('/src/twin/catalog.ts')
const { instrumentAnchors, instrumentPins } = await vite.ssrLoadModule('/src/twin/instruments.ts')
await vite.close()

// Take a deterministic sample from the gateway itself. A new point in its
// register should break the coverage check until it has a place on a model.
const points = JSON.parse(execFileSync(process.env.PYTHON || 'python', ['-B', '-X', 'utf8', '-c', `
import json
from gateway.model import POINT_IDS, MEASURES, DEVICE_NAMES, sampled_values
at = 1735704000000
values = sampled_values(at, 'normal')
entries = []
for point in POINT_IDS:
    device, code = point.split('.')
    name, unit = MEASURES[code]
    entries.append(dict(id=point, device=DEVICE_NAMES[device], name=name, unit=unit,
                        value=values[point], quality='good', time=at))
print(json.dumps(entries))
`], { encoding: 'utf8', windowsHide: true }))
const online = { delivery: { connected: true, sentAt: points[0].time } }
const live = livePins(points, online, false)
const all = [...equipment, ...energyEquipment]
const readings = cards => cards.flatMap(card => [card, ...card.rows])
const ids = cards => cards.map(card => [card.id, card.point, ...card.rows.map(row => row.point)])

test('detailed campus and room cards retain every assigned reading, including all six PT points', () => {
  const rooms = live.devices.filter(device => ['power', 'factory'].includes(device.zone))
  assert.equal(live.campus.length, 4)
  assert.equal(rooms.length, 9)
  assert.equal(readings(live.campus).length, 36)
  assert.equal(readings(rooms.filter(card => card.zone === 'factory')).length, 27)
  assert.equal(readings(rooms.filter(card => card.zone === 'power')).length, 51)
  for (const cards of [live.campus, rooms]) {
    const seen = new Set()
    for (const card of cards) {
      assert.equal(card.rows.length, card.id === 'hv-pt' ? 5 : 8)
      if (card.id === 'factory') assert.equal(card.point, undefined)
      else assert.ok(live.values.has(card.point))
      if (card.point) {
        assert.ok(!seen.has(card.point))
        seen.add(card.point)
      }
      for (const row of card.rows) {
        assert.ok(!seen.has(row.point), row.point)
        seen.add(row.point)
        assert.equal(row.state, 'good')
        const actual = live.values.get(row.point)
        assert.ok(row.value.endsWith(actual.unit))
        if (!row.point.endsWith('.s')) assert.equal(parseFloat(row.value), actual.value, row.point)
        if (cards === rooms) assert.ok(row.point.startsWith(card.id + '.'))
      }
    }
  }
  const factory = live.campus.find(card => card.id === 'factory')
  assert.deepEqual(factory.rows.map(row => row.point),
    ['out1.p', 'out2.p', 'out3.p', 'out1.rpm', 'out2.lux', 'out3.supply', 'out3.ret', 'out3.flow'])
  assert.equal(factory.value, live.values.get('in1.p').value.toFixed(1) + ' kW')
  assert.equal(live.campus.find(card => card.id === 'storage').point, 'ess1.soc')
  assert.equal(live.campus.find(card => card.id === 'solar').point, 'pv1.p')
})

test('all 196 measurements have a single stable, selectable position on the correct model', () => {
  const seen = []
  for (const { id } of all) {
    const anchors = Object.keys(instrumentAnchors(id))
    const cards = instrumentPins(id, points, live.values)
    assert.equal(cards.length, 4)
    assert.deepEqual(cards.map(card => card.id), anchors)
    // The spare feeder has three measured line voltages but no out4.u.
    // Keep the original physical anchor and use its first registered voltage.
    assert.deepEqual(cards.map(card => card.point), anchors.map(key => key === 'out4.u' ? 'out4.vab' : key))
    assert.ok(cards.every(card => card.group && card.rows.length <= 5))
    const positions = ids(cards)
    for (const row of readings(cards)) {
      assert.ok(row.point.startsWith(id + '.'))
      assert.equal(row.state, 'good')
      assert.ok(row.name && row.value !== '—')
      assert.deepEqual(ids(instrumentPins(id, points, live.values, row.point)), positions)
      seen.push(row.point)
    }
    assert.deepEqual(ids(instrumentPins(id, points, live.values, 'missing.p')), positions)
  }
  assert.equal(seen.length, 196)
  assert.deepEqual(seen.sort(), points.map(row => row.id).sort())
})

test('row quality and units preserve alarm, open contact, zero, polarity and invalid samples', () => {
  const changes = {
    'out1.i': { quality: 'alarm' }, 'out1.pf': { value: 0.913 },
    'out1.torque': { value: null }, 'out1.rpm': { quality: 'stale' }, 'out1.vibration': { value: NaN },
    'ess1.p': { value: -13.875 }, 'ess1.vmin': { value: 3.217 }, 'pv1.irr': { value: 0 },
  }
  const entries = points.map(row => ({ ...row, ...changes[row.id] }))
  const active = livePins(entries, online, false)
  const row = point => readings(instrumentPins(point.split('.')[0], entries, active.values)).find(r => r.point === point)
  for (const point of ['out1.torque', 'out1.rpm', 'out1.vibration']) {
    assert.equal(row(point).state, 'empty')
    assert.equal(row(point).value, '—')
  }
  assert.equal(row('out1.i').state, 'alarm')
  assert.equal(active.devices.find(d => d.id === 'out1').rows.find(r => r.point === 'out1.i').state, 'alarm')
  assert.equal(row('out1.pf').value, '0.913')
  assert.equal(row('out4.s').value, '分闸')
  assert.equal(row('in1.s').value, '合闸')
  assert.equal(row('pv1.irr').value, '0 W/m²')
  assert.equal(row('ess1.p').value, '-13.875 kW')
  assert.equal(row('ess1.vmin').value, '3.217 V')
})

test('registered rows survive a disconnection, unregistered points do not appear', () => {
  const offline = livePins(points, { delivery: { connected: false, sentAt: points[0].time } }, false)
  const devices = all.flatMap(({ id }) => instrumentPins(id, points, offline.values))
  assert.equal(readings(devices).length, points.length)
  for (const row of readings([...offline.campus, ...offline.devices, ...devices])) {
    assert.equal(row.state, 'empty')
    assert.equal(row.value, '—')
  }
  const partial = points.filter(p => p.id !== 'pv1.eff')
  const active = livePins(partial, online, false)
  const cards = instrumentPins('pv1', partial, active.values, 'pv1.eff')
  assert.ok(!readings([...active.campus, ...cards]).some(row => row.point === 'pv1.eff'))
})
