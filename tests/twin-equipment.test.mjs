import assert from 'node:assert/strict'
import test from 'node:test'
import { Box3, Vector3 } from 'three'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, appType: 'custom',
  optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, ws: false, watch: null } })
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
    assert.ok(model.children.length <= 4, id)
    let triangles = 0
    for (const mesh of model.children) {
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
    model.children.forEach((mesh, i) => {
      assert.notEqual(mesh.geometry, duplicate.children[i].geometry)
      assert.notEqual(mesh.material, duplicate.children[i].material)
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
