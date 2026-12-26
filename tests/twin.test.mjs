import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, appType: 'custom',
  optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, ws: false, watch: null } })
const { livePins, selection, equipment } = await vite.ssrLoadModule('/src/twin/catalog.ts')
const { instrumentAnchors, instrumentPins } = await vite.ssrLoadModule('/src/twin/instruments.ts')
const { groupReadings } = await vite.ssrLoadModule('/src/twin/readingGroups.ts')
const { layoutLabels } = await vite.ssrLoadModule('/src/twin/labels.ts')
const { createRoom, roomAnchors } = await vite.ssrLoadModule('/src/twin/equipment.ts')
await vite.close()

const point = (id, value, unit = 'kW', quality = 'good') => ({ id, value, unit, quality, time: 100 })
const connected = { delivery: { connected: true, sentAt: 100 }, energy: { timestamp: 100, solarKw: 0, soc: 31 } }
const readings = [point('out1.p', 10), point('out2.p', 20), point('out3.p', 30), point('hv-pt.uab', 9.96, 'kV'),
  point('hv-in.s', 1, ''), point('out4.s', 0, ''), point('out3.i', 110, 'A', 'alarm')]
test('only complete, current measurements populate the twin, including zero and open contacts', () => {
  const result = livePins(readings, connected, false)
  const factory = result.campus.find(p => p.id === 'factory')
  assert.equal(factory.value, '60.0 kW')
  assert.equal(factory.state, 'alarm')
  assert.equal(result.campus.find(p => p.id === 'solar').value, '0.0 kW')
  assert.equal(result.devices.find(p => p.id === 'hv-pt').value, '9.96 kV')
  assert.deepEqual(result.switches, { 'hv-in': 1, out4: 0 })
  assert.equal(livePins(readings.slice(1), connected, false).campus[0].value, '—')
  const old = livePins(readings, { ...connected, energy: { timestamp: 75, soc: 31 } }, false)
  assert.equal(old.campus.find(p => p.id === 'storage').state, 'empty')
  for (const failed of [livePins(readings, undefined, false), livePins(readings, connected, true),
    livePins(readings, { ...connected, delivery: { connected: false, sentAt: 100 } }, false),
    livePins(readings, { ...connected, scenario: 'offline' }, false)]) {
    assert.deepEqual(failed.switches, {})
    assert.ok([...failed.campus, ...failed.devices].every(p => p.state === 'empty' && p.value === '—'))
  }
})

test('a partial twin cannot restore a missing contact or mistake polling time for a last sample', () => {
  const power = point('in1.p', 0)
  const contact = point('in1.s', 0, '')
  const view = (sample, failed = false) => livePins([power, sample], connected, failed)
  const health = frame => frame.devices.find(item => item.id === 'in1').health
  assert.equal(health(view(contact)), 'online')
  for (const bad of [{...contact, quality:'stale'}, {...contact, value:2}, {...contact, value:null}]) {
    const frame = view(bad)
    assert.equal(health(frame), 'partial')
    assert.equal(frame.switches.in1, undefined)
    assert.equal(frame.values.has('in1.s'), false)
    assert.equal(frame.issues.get('in1.s'), '原因未知')
    assert.doesNotMatch(frame.hint('in1.s'), /采集于|最后有效|分闸/)
  }
  const missing = {...contact, quality:'stale', value:null, staleReason:'missing', lastValid:{time:1,value:0}}
  assert.match(view(missing).hint('in1.s'), /本帧缺测 · 最后有效/)
  assert.match(view({...missing, staleReason:'clockSkew'}).hint('in1.s'), /时钟异常/)
  assert.equal(view({...missing, staleReason:'neverReported', lastValid:null}).issues.get('in1.s'), '从未上报')
  assert.equal(health(view(contact, true)), 'unknown')
  assert.match(view(contact, true).hint('in1.s'), /请求失败 · 最后有效/)
})

test('each room has independently selectable equipment and only configured contacts have a lamp', () => {
  const lamps = new Set()
  const materials = new Set()
  for (const zone of ['factory', 'power']) {
    const room = createRoom(zone)
    const ids = []
    room.traverse(obj => {
      if (obj.userData.twinId) ids.push(obj.userData.twinId)
      if (obj.userData.switchIndicator) {
        lamps.add(obj.userData.switchIndicator)
        materials.add(obj.material)
      }
    })
    const expected = equipment.filter(d => d.zone === zone).map(d => d.id).sort()
    assert.deepEqual(ids.sort(), expected)
    assert.deepEqual(Object.keys(roomAnchors[zone]).sort(), expected)
  }
  assert.deepEqual(lamps, new Set(equipment.map(d => d.id).filter(id => id !== 'hv-pt')))
  assert.equal(materials.size, 8)
  assert.deepEqual(selection('factory','hv-in'), {zone:'power',device:'hv-in'})
  assert.deepEqual(selection('__proto__','../../other'), {zone:'campus'})
})

test('energy zones use dedicated devices, keep zero distinct from missing, and never mask bad quality with aggregates', () => {
  const rows = [point('ess1.p', -20), point('ess1.soc', 0, '%'), point('ess1.vmin', 3.218, 'V'),
    point('pv1.p', null, 'kW', 'stale'), point('pv1.irr', 0, 'W/m²')]
  const active = livePins(rows, connected, false)
  assert.equal(active.devices.length, 11)
  assert.deepEqual(selection(null, 'pv1'), {zone:'solar'})
  assert.deepEqual(selection('factory', 'ess1'), {zone:'storage'})
  assert.equal(active.campus.find(p => p.id === 'solar').value, '—')
  assert.equal(active.campus.find(p => p.id === 'storage').value, 'SOC 0.0%')
  assert.equal(active.devices.find(d => d.id === 'ess1').value, '-20.0 kW')
  const pins = instrumentPins('ess1', rows, active.values, 'ess1.vmin')
  const focus = pins.find(p => p.point === 'ess1.vmin')
  assert.equal(focus.value, '3.218 V')
  assert.ok(instrumentAnchors('ess1')[focus.id])
  assert.equal(instrumentPins('ess1', rows, active.values, 'pv1.irr').some(p => p.point === 'pv1.irr'), false)
  const offline = livePins(rows, connected, true)
  assert.ok(instrumentPins('ess1', rows, offline.values).every(pin => pin.state === 'empty' && pin.value === '—'))
})

test('a selected secondary reading stays searchable and occupies just one anchored marker', () => {
  const rows = ['p', 'rpm', 'vibration', 'temp', 'pf'].map((key, index) => ({
    ...point('out1.' + key, key === 'pf' ? .913 : index, key === 'pf' ? '' : 'kW'), name: key, device: '动力回路',
  }))
  const active = livePins(rows, connected, false)
  const pins = instrumentPins('out1', rows, active.values, 'out1.pf')
  assert.equal(pins.length, 4)
  assert.equal(pins.find(p => p.point === 'out1.pf').value, '0.913')
  assert.equal(new Set(pins.map(p => p.point)).size, 4)
  assert.deepEqual(groupReadings(rows, true, '动力 OUT1.PF').flatMap(g => g.rows).map(p => p.id), ['out1.pf'])
  assert.equal(groupReadings(rows, true, '').flatMap(g => g.rows).length, rows.length)
})

test('power room labels fit into narrow and wide views without touching', () => {
  for (const [width, height, compact] of [[375,335,true],[940,570,false]]) {
    const source = Array.from({length:6}, (_,i)=>({ id:'c'+i, x:width*(.24+i*.08), y:height*(.48+i*.03) }))
    const placed = layoutLabels(source,width,height,compact).filter(p => !p.dot)
    assert.ok(placed.length >= 4)
    const w = compact ? 90 : 118, h = compact ? 39 : 45
    for(const [i,a] of placed.entries()) {
      assert.ok(a.cx >= w/2 && a.cx+w/2 <= width && a.cy >= 0 && a.cy+h <= height)
      for(const b of placed.slice(i+1)) assert.ok(Math.abs(a.cx-b.cx) >= w || Math.abs(a.cy-b.cy) >= h)
    }
  }
})
