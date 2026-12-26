import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { Box3, Vector3 } from 'three'
import { createServer } from 'vite'

const project = JSON.parse(readFileSync('projects/power-room/project.json', 'utf8'))
const { devices, excludePoints } = project.inventory
const vite = await createServer({
  configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false, watch: null },
  plugins: [{ name: 'distribution-manifest', transform(code, id) {
    if (id.endsWith('/projectProfile.ts')) {
      const entry = JSON.stringify({ textContent: JSON.stringify(project) })
      return 'const document = { getElementById: () => (' + entry + ') };\n' + code
    }
  } }],
})
const { makeScene } = await vite.ssrLoadModule('/src/twin/scene.ts')
const { equipment, selection, livePins } = await vite.ssrLoadModule('/src/twin/catalog.ts')
const { instrumentPins } = await vite.ssrLoadModule('/src/twin/instruments.ts')
const { modelLibrary } = await vite.ssrLoadModule('/src/twin/modelLibrary.ts')
const { previewId } = await vite.ssrLoadModule('/src/distributionRoom.ts')
await vite.close()

test('distribution home and stale renewable links resolve to the nine-cabinet room', () => {
  for (const view of [selection(), selection('campus'), selection('solar', 'pv1'), selection('storage', 'ess1')]) {
    assert.deepEqual(view, { zone: 'power' })
  }
  assert.deepEqual(equipment.map(item => item.id), devices)
  assert.deepEqual(modelLibrary.filter(item => item.zone).map(item => item.id), ['power', ...devices])
  const room = makeScene(selection())
  try {
    const lamps = [], ids = []
    room.subject.traverse(({ userData }) => {
      if (userData.switchIndicator) lamps.push(userData.switchIndicator)
      if (userData.twinId) ids.push(userData.twinId)
    })
    assert.deepEqual(ids, devices)
    assert.deepEqual(lamps, devices.filter(id => id !== 'hv-pt'))
    assert.deepEqual(Object.keys(room.anchors), devices)
    for (const id of ['power', ...devices]) {
      for (const dir of ['twin-preview', 'twin-tiles']) assert.ok(existsSync('public/' + dir + '/' + previewId(id) + '.webp'))
    }
  } finally { room.dispose() }
})

test('all 148 electrical points appear exactly once on the correct cabinet probes', () => {
  const registry = JSON.parse(execFileSync(process.env.PYTHON || 'python', ['-B', '-c',
    'import json; from gateway.model import POINT_IDS; print(json.dumps(POINT_IDS))'], { windowsHide: true }))
  const ids = registry.filter(id => devices.includes(id.split('.')[0]) && !excludePoints.includes(id))
  assert.equal(ids.length, 148)
  const points = ids.map(id => ({ id, name: id, value: 0, quality: 'good', unit: '' }))
  const live = livePins(points, { timestamp: 1 }, false)
  const mapped = []
  for (const device of devices) {
    const view = selection('factory', device)
    assert.deepEqual(view, { zone: 'power', device })
    const scene = makeScene(view)
    try {
      const cards = instrumentPins(device, points, live.values)
      assert.deepEqual(cards.map(card => card.id), Object.keys(scene.anchors))
      for (const card of cards) mapped.push(card.point, ...card.rows.map(row => row.point))
    } finally { scene.dispose() }
  }
  assert.deepEqual(mapped.sort(), ids.sort())
})

test('the room keeps distinct, non-overlapping switchgear and a bounded render budget', () => {
  const room = makeScene(selection())
  try {
    let draws = 0, triangles = 0
    const boxes = [], profiles = new Set()
    room.subject.traverse(node => {
      if (node.isMesh) {
        draws++
        triangles += node.geometry.index.count / 3
      }
      const id = node.userData.twinId
      if (!id) return
      const box = new Box3().setFromObject(node)
      const [x,y,z] = room.anchors[id]
      assert.ok(box.containsPoint(new Vector3(x,y - .01,z)), id)
      assert.ok(!boxes.some(other => box.intersectsBox(other)), id)
      boxes.push(box)
      const face = node.children.find(child => child.material.vertexColors && !child.material.isMeshBasicMaterial)
      profiles.add(face.geometry.attributes.position.count)
    })
    assert.ok(draws <= 42 && triangles < 80000, `${draws} draws, ${triangles} triangles`)
    assert.equal(boxes.length, 9)
    assert.ok(profiles.size >= 7)
  } finally { room.dispose() }
})
