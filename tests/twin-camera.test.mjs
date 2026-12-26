import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Box3, Raycaster, Vector3 } from 'three'
import { createServer } from 'vite'

// Use the real display geometry. Its canvas is only needed for painting the
// texture, which is intentionally skipped in these CPU-only projection tests.
async function loadTwin(profile) {
  const vite = await createServer({
    configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false, watch: null },
    plugins: [{ name: 'camera-fixtures', transform(code, id) {
      if (id.endsWith('/liveDisplays.ts')) {
        return 'const document = {createElement: () => ({getContext: () => ({})})};\n' + code
      }
      if (profile && id.endsWith('/projectProfile.ts')) {
        const textContent = readFileSync('projects/' + profile + '/project.json', 'utf8')
        return 'const document = {getElementById: () => (' + JSON.stringify({textContent}) + ')};\n' + code
      }
    } }],
  })
  try {
    const load = name => vite.ssrLoadModule('/src/twin/' + name + '.ts')
    return { ...await load('scene'), ...await load('cameraMotion'), ...await load('modelLibrary'),
      ...await load('liveDisplays') }
  } finally { await vite.close() }
}

const twin = await loadTwin()
const { applyShot, readShot, fitShot, interpolateShot, matchViews, meterShot } = twin
const close = (x, y, label) => assert.ok(Math.abs(x - y) < 1e-7, label + ': ' + x + ' vs ' + y)
const sizes = [[360, 340], [540, 410], [620, 440], [1050, 590]]

test('azimuth crosses ±π by the short arc and preserves both frusta at the endpoints', () => {
  const stage = twin.makeScene({ zone: 'solar' })
  try {
    const a = fitShot(stage, readShot(stage, stage.center), 1050, 590, true)
    const b = { ...a, eye: a.eye.clone(), half: a.half / 4, zoom: 3, x: -.4, y: .15,
      target: a.target.clone().addScalar(.1), near: a.near * 2 }
    a.eye.theta = Math.PI - .1
    b.eye.theta = -Math.PI + .1
    for (const [start, end] of [[a, b], [b, a]]) {
      const middle = interpolateShot(start, end, .5)
      close(Math.abs(middle.eye.theta), Math.PI, 'short arc')
      close(middle.half, Math.sqrt(a.half * b.half), 'geometric zoom')
      for (const [t, expected] of [[0, start], [1, end], [.5, middle]]) {
        const shot = interpolateShot(start, end, t)
        applyShot(stage, shot, 1050 / 590)
        const actual = readShot(stage, expected.target)
        for (const key of ['half', 'zoom', 'x', 'y', 'near']) close(actual[key], expected[key], key)
        const point = expected.target.clone().project(stage.camera)
        close(point.x, -expected.x * 590 / 1050, 'horizontal offset')
        close(point.y, -expected.y, 'vertical offset')
      }
    }
  } finally { stage.dispose() }
})

function checkMatch(parent, child, id) {
  const part = parent.subject.children.find(entry => entry.userData.twinId === id)
  assert.ok(part, id)
  const center = new Box3().setFromObject(part).getCenter(new Vector3())
  const match = matchViews(parent, child)
  assert.ok(match.entering && matchViews(child, parent).leaving, id)
  const initial = fitShot(parent, readShot(parent, parent.center), 840, 520, true)
  const final = fitShot(child, readShot(child, child.center), 840, 520, false)
  const from = match.forward(initial)
  const back = match.reverse(from)
  close(back.target.distanceTo(initial.target), 0, id + ' return target')
  close(back.half, initial.half, id + ' return size')
  for (const t of [0, .25, .5, .75, 1]) {
    const shot = interpolateShot(from, final, t)
    applyShot(parent, match.reverse(shot), 840 / 520)
    applyShot(child, shot, 840 / 520)
    const oldPoint = center.clone().project(parent.camera)
    const newPoint = child.center.clone().project(child.camera)
    close(oldPoint.x, newPoint.x, id + ' horizontal alignment')
    close(oldPoint.y, newPoint.y, id + ' vertical alignment')
  }
}

function checkMeter(stage, displays, id) {
  const screens = displays.filter(item => item.id === id).map(item => item.screen)
  if (id === 'hv-pt') assert.equal(screens.length, 3)
  stage.subject.updateMatrixWorld(true)
  const bounds = new Box3()
  for (const screen of screens) bounds.expandByObject(screen, true)
  for (const [w, h] of sizes) {
    const base = fitShot(stage, readShot(stage, stage.center), w, h, true)
    const shot = meterShot(stage, screens, base, w, h, 3.6)
    applyShot(stage, shot, w / h)
    const left = w >= 620 ? 334 : 0, right = w <= 520 ? w : w - 64
    const top = w >= 620 ? 0 : 160, bottom = w <= 520 ? h - 42 : h
    const center = bounds.getCenter(new Vector3()).project(stage.camera)
    close((center.x + 1) * w / 2, (left + right) / 2, id + ' meter x')
    close((1 - center.y) * h / 2, (top + bottom) / 2, id + ' meter y')
    // The rear cabinet may be aligned but occluded by the row in front.
    if (w === 620) for (const screen of screens) {
      const point = new Box3().setFromObject(screen).getCenter(new Vector3()).project(stage.camera)
      const ray = new Raycaster()
      ray.near = stage.camera.near
      ray.setFromCamera(point, stage.camera)
      const first = ray.intersectObject(stage.subject, true)[0]
      assert.ok(first?.object === screen, stage.view.zone + '/' + screen.name + ' occluded')
    }
    for (const corner of [bounds.min, bounds.max]) {
      const { x, y, z } = corner.clone().project(stage.camera)
      const u = (1 + x) * w / 2, v = (1 - y) * h / 2
      assert.ok(left < u && u < right && top < v && v < bottom && Math.abs(z) < 1, id + ' clipped at ' + w)
    }
  }
}

for (const [profile, rooms] of Object.entries({
  'enterprise-demo': ['factory', 'power'], 'power-room': ['power'], 'solar-station': [], 'storage-station': [],
})) {
  test(profile + ' device and meter framing at phone and desktop sizes', async () => {
    const api = profile === 'enterprise-demo' ? twin : await loadTwin(profile)
    const scenes = new Map()
    const missing = []
    try {
      for (const model of api.modelLibrary.filter(item => item.zone)) {
        const stage = api.makeScene(api.modelView(model))
        scenes.set(model.id, stage)
        checkDefault(stage, model.id)
        if (model.zone === 'campus') continue
        const displays = api.attachDisplays(stage.subject)
        const ids = model.device ? [model.device] : Object.keys(stage.anchors)
        if (profile === 'power-room' && model.id === 'power') assert.equal(ids.length, 9)
        for (const id of ids) {
          if (displays.some(display => display.id === id)) checkMeter(stage, displays, id)
          else missing.push(model.id + '/' + id)
        }
        stage.reset()
      }
      if (profile === 'enterprise-demo') {
        for (const id of ['factory', 'power', 'solar', 'storage']) checkMatch(scenes.get('campus'), scenes.get(id), id)
      }
      if (profile === 'solar-station') assert.ok(scenes.has('solar'))
      if (profile === 'storage-station') assert.ok(scenes.has('storage'))
      for (const id of rooms) {
        const room = scenes.get(id)
        for (const device of Object.keys(room.anchors)) checkMatch(room, scenes.get(device), device)
      }
      assert.deepEqual(missing, [], 'devices without a targetable meter')
    } finally { for (const stage of scenes.values()) stage.dispose() }
  })
}

function checkDefault(stage, id) {
  const bounds = new Box3().setFromObject(stage.subject)
  const base = readShot(stage, stage.center)
  for (const [w, h] of sizes) {
    const shot = fitShot(stage, base, w, h, false)
    applyShot(stage, shot, w / h)
    assert.ok(shot.half > 0 && Number.isFinite(shot.half), id)
    for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) {
        const point = new Vector3(x, y, z).project(stage.camera)
        assert.ok(point.toArray().every(n => Math.abs(n) <= 1.000001), id + ' at ' + w)
      }
    }
  }
}

const unbound = twin.modelLibrary.filter(item => !item.zone)
test(`default framing of ${unbound.length} unbound models in the ${twin.modelLibrary.length}-item library`, () => {
  assert.ok(unbound.length)
  for (const model of unbound) {
    const stage = twin.makeScene(twin.modelView(model))
    try { checkDefault(stage, model.id) } finally { stage.dispose() }
  }
})
