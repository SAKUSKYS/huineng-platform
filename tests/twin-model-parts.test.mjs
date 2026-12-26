import assert from 'node:assert/strict'
import test from 'node:test'
import { Box3, Raycaster, Vector2, Vector3 } from 'three'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, appType: 'custom',
  optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, ws: false, watch: null } })
const { modelLibrary, modelView, partLocations } = await vite.ssrLoadModule('/src/twin/modelLibrary.ts')
const { installations } = await vite.ssrLoadModule('/src/twin/library/installations.ts')
const { makeScene } = await vite.ssrLoadModule('/src/twin/scene.ts')
await vite.close()

const devices = modelLibrary.filter(model => model.kind === 'device')
const assemblies = modelLibrary.filter(model => model.kind === 'scene' && model.create)

test('every individual library model lists its own localized parts in display order', () => {
  assert.equal(devices.length, 126)
  assert.equal(assemblies.length, 16)
  for (const { id, parts, create } of devices) {
    assert.ok(create ? parts.length >= 4 && parts.length <= 6 : parts.length >= 3 && parts.length <= 5, id)
    for (const name of parts) assert.match(name, /\p{Script=Han}/u, id)
  }
})

// Placement changes the world transform only. Compare the actual meshes so that
// a cabinet carrying the expected ID cannot pass as another piece of equipment.
function meshCounts(object) {
  const counts = []
  object.traverse(child => {
    if (child.isMesh) counts.push([child.geometry.attributes.position.count, child.geometry.index?.count])
  })
  return counts
}

const standaloneCounts = new Map()
function expectedCounts(id) {
  // A filtered test run may have skipped the standalone case for this model.
  if (!standaloneCounts.has(id)) {
    const model = devices.find(device => device.id === id)
    assert.ok(model, id)
    const stage = makeScene(modelView(model))
    standaloneCounts.set(id, meshCounts(stage.subject))
    stage.dispose()
  }
  return standaloneCounts.get(id)
}

for (const model of [...devices, ...assemblies]) {
  test(model.id + ' parts lie on distinct visible surfaces inside the centered model', t => {
    const stage = makeScene(modelView(model))
    t.after(stage.dispose)
    stage.fit(640, 640)
    const { subject, camera } = stage
    assert.equal(subject.name, model.id)
    assert.equal(stage.single, model.kind === 'device')
    const anchors = model.create ? stage.anchors : partLocations[model.id]
    assert.deepEqual(Object.keys(anchors), model.parts)
    const layout = model.kind === 'scene' ? installations.find(site => site.id === model.id).layout : null
    if (layout) {
      assert.deepEqual(model.parts, layout.map(unit => unit.name))
      const units = subject.children.filter(child => child.userData.twinId)
      assert.deepEqual(units.map(unit => unit.userData.twinId), layout.map(unit => unit.id))
      for (const [index, unit] of layout.entries()) {
        assert.deepEqual(meshCounts(units[index]), expectedCounts(unit.id), model.id + ' / ' + unit.name)
      }
    } else {
      standaloneCounts.set(model.id, meshCounts(subject))
    }
    const bounds = new Box3().setFromObject(subject)
    const pins = []
    const ray = new Raycaster()
    for (const [name, coordinates] of Object.entries(anchors)) {
      assert.equal(coordinates.length, 3, name)
      assert.ok(coordinates.every(Number.isFinite), name)
      const point = new Vector3(...coordinates)
      assert.ok(bounds.containsPoint(point), name)
      const { x, y } = point.clone().project(camera)
      const pin = new Vector2(x, y)
      assert.ok(Math.max(Math.abs(x), Math.abs(y)) < 1, name)
      for (const other of pins) assert.ok(other.pin.distanceTo(pin) > .08, name + ' / ' + other.name)
      pins.push({ name, pin })
      // A point inside the bounds may still sit in a gap or behind a different component.
      ray.setFromCamera(pin, camera)
      const [hit] = ray.intersectObject(subject, true)
      assert.ok(hit, name)
      if (layout) {
        // The viewer only accepts the first hit, even when a fence or another machine is in front.
        let owner = hit.object
        while (owner && !owner.userData.twinId) owner = owner.parent
        const unit = layout.find(item => item.name === name)
        assert.equal(owner?.userData.twinId, unit.id, name)
        // Two chargers, compressors or arms can share a model ID within one installation.
        assert.deepEqual(owner.position.toArray(), [unit.x, unit.y ?? 0, unit.z], name)
      }
      assert.ok(hit.point.distanceTo(point) < .001, name)
    }
  })
}
