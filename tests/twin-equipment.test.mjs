import assert from 'node:assert/strict'
import test from 'node:test'
import { Box3, Vector3 } from 'three'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, appType: 'custom',
  optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, ws: false, watch: null } })
const { rotorDrives, rotorMotion } = await vite.ssrLoadModule('/src/twin/rotorMotion.ts')
const { createEquipment } = await vite.ssrLoadModule('/src/twin/equipment.ts')
const { instrumentAnchors } = await vite.ssrLoadModule('/src/twin/instruments.ts')
await vite.close()

const library = ['transformer', 'charger', 'wind', 'cooling-tower', 'genset']
const monitored = { solar: 'pv1', storage: 'ess1', out1: 'out1' }
const size = group => new Box3().setFromObject(group).getSize(new Vector3())

test('industrial equipment has independent, centered geometry with bounded draw cost', () => {
  for (const id of [...library, ...Object.keys(monitored)]) {
    const model = createEquipment(id)
    assert.equal(model.name, id)
    assert.equal(model.userData.twinId, id)
    const bounds = new Box3().setFromObject(model)
    const center = bounds.getCenter(new Vector3())
    assert.ok(Math.abs(center.x) < 1e-5 && Math.abs(center.z) < 1e-5 && Math.abs(bounds.min.y) < 1e-5, id)
    assert.ok(model.children.filter(node => node.isMesh).length <= 4, id)
    const meshes = model.getObjectsByProperty('isMesh', true)
    assert.ok(meshes.length <= 6, id)
    let triangles = 0
    for (const mesh of meshes) {
      assert.ok(mesh.isMesh)
      const { index, attributes: { position, normal, color } } = mesh.geometry
      assert.equal(position.count, normal.count)
      assert.ok(position.array.every(Number.isFinite) && normal.array.every(Number.isFinite))
      assert.ok(index.array.every(i => i < position.count))
      if (!mesh.userData.switchIndicator) assert.equal(color.count, position.count)
      triangles += index.count / 3
    }
    assert.ok(triangles > 1000 && triangles < 25000, id + ' ' + triangles)
    const duplicate = createEquipment(id)
    const copies = duplicate.getObjectsByProperty('isMesh', true)
    meshes.forEach((mesh, i) => {
      assert.notEqual(mesh.geometry, copies[i].geometry)
      assert.notEqual(mesh.material, copies[i].material)
    })
  }
})

test('the library does not inherit a switch indicator or fall back to the generic switchboard', () => {
  const models = library.map(id => createEquipment(id))
  for (const model of models) {
    assert.ok(model.children.every(part => !part.userData.switchIndicator))
  }
  const [tank, station, turbine, tower, engine] = models.map(size)
  assert.ok(tank.x > tank.y && tank.y > tank.z)
  assert.ok(station.y > station.x && station.x > station.z)
  assert.ok(turbine.y > 4 * turbine.z && turbine.x > turbine.y / 2)
  assert.ok(Math.abs(tower.x - tower.z) < tower.x * .1 && tower.y > tower.x * .8)
  assert.ok(engine.x > engine.y * 1.5 && engine.y > engine.z * 1.5)
})

test('the pump skid, PV array and storage container retain their instrument locations', () => {
  for (const [id, device] of Object.entries(monitored)) {
    const model = createEquipment(id)
    const bounds = new Box3().setFromObject(model).expandByScalar(.01)
    const sensors = Object.entries(instrumentAnchors(device))
    assert.equal(sensors.length, 4)
    for (const [name, position] of sensors) assert.ok(bounds.containsPoint(new Vector3(...position)), name)
    assert.deepEqual(model.children.map(part => part.userData.switchIndicator).filter(Boolean), id === 'out1' ? ['out1'] : [])
  }
})

test('rotors turn around the local shaft at the same speed at 30 and 60 Hz, keeping guards fixed', () => {
  for (const id of ['wind', 'cooling-tower', 'genset', 'storage']) {
    function simulate(hz) {
      const model = createEquipment(id)
      const rotor = model.children.find(node => rotorDrives.has(node))
      const motion = rotorMotion(model, true)
      const origin = rotor.position.clone()
      const neutral = rotor.quaternion.clone()
      const shaft = new Vector3()
      shaft[rotorDrives.get(rotor).axis] = 1
      for (let i = 0; i < hz; i++) assert.ok(motion.advance(1/hz, i*1000/hz, true))
      assert.ok(rotor.quaternion.angleTo(neutral) > .1)
      assert.ok(shaft.clone().applyQuaternion(neutral).distanceTo(shaft.applyQuaternion(rotor.quaternion)) < 1e-6)
      assert.ok(origin.equals(rotor.position))
      assert.ok(model.children.filter(n => n.isMesh).every(n => n.quaternion.w === 1))
      const running = rotor.quaternion.clone()
      for (let i = 0; i < hz; i++) motion.advance(1/hz, 1000+i*1000/hz, false)
      assert.equal(motion.advance(1/hz, 2100, false), false)
      return running
    }
    assert.ok(simulate(30).angleTo(simulate(60)) < 1e-6, id)
  }
})

test('monitoring requires live cooling load, flow and switch status and stops when telemetry expires', () => {
  const model = createEquipment('out3')
  assert.equal(model.children.filter(node => rotorDrives.has(node)).length, 3)
  const motion = rotorMotion(model, false)
  const live = new Map([['out3.s', { value:1 }], ['out3.p', { value:28 }]])
  motion.readings(live, 0)
  assert.equal(motion.advance(.05, 10, true), false)
  live.set('out3.flow', { value:4 })
  motion.readings(live, 20)
  assert.ok(motion.advance(.05, 70, true))
  assert.equal(motion.advance(.05, 8100, true), false)
  motion.readings(live, 8250)
  assert.ok(motion.advance(.05, 8300, true))
  motion.readings(new Map(), 8350)
  assert.equal(motion.advance(.05, 8400, true), false)
  assert.equal(rotorMotion(createEquipment('storage'), false).available, false)
})
