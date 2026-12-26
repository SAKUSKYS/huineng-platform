import assert from 'node:assert/strict'
import test from 'node:test'
import { Vector3 } from 'three'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, appType: 'custom',
  optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, ws: false, watch: null } })
const { layoutCallouts } = await vite.ssrLoadModule('/src/twin/callouts.ts')
const { makeScene } = await vite.ssrLoadModule('/src/twin/scene.ts')
const { equipment, selection } = await vite.ssrLoadModule('/src/twin/catalog.ts')
await vite.close()

const rowsFor = (points, limit = 8) => Object.fromEntries(points.map(p => [p.id, limit]))
const flat = count => Array.from({ length: count }, (_, i) => ({ id: String(i), x: 193 + i * 37, y: 165 }))
const contains = (card, x, y) => x > card.left && x < card.left + card.width && y > card.top && y < card.top + card.height

function crossed(a, b) {
  const ax = a.endX - a.x, ay = a.endY - a.y
  const bx = b.endX - b.x, by = b.endY - b.y
  const determinant = ax * by - ay * bx
  if (!determinant) return false
  const dx = b.x - a.x, dy = b.y - a.y
  const t = (dx * by - dy * bx) / determinant
  const u = (dx * ay - dy * ax) / determinant
  return t > 0 && t < 1 && u > 0 && u < 1
}

function verify(cards, points, width, height) {
  const visible = points.filter(p => p.x >= 0 && p.x < width && p.y >= 0 && p.y < height)
  assert.deepEqual(cards.map(c => c.id).sort(), visible.map(p => p.id).sort())
  for (const [i, c] of cards.entries()) {
    const anchor = visible.find(p => p.id === c.id)
    assert.equal(c.x, anchor.x)
    assert.equal(c.y, anchor.y)
    assert.ok(c.width >= 160 && c.width <= 178)
    assert.ok(c.top >= 10 && c.top + c.height <= height - 10)
    assert.ok(c.left >= 10 && c.left + c.width <= width - 58)
    if (c.top < 68 && width > 700) assert.ok(c.left + c.width <= width - 66)
    assert.ok(c.left + c.width <= width / 2 || c.left >= width / 2)
    assert.ok(Number.isInteger(c.limit) && c.limit >= 0 && c.limit <= 8)
    assert.ok(c.height >= 40 + c.limit * 18 && c.height <= 40 + c.limit * 20)
    assert.ok(c.endX >= c.left && c.endX <= c.left + c.width)
    assert.ok(c.endY >= c.top && c.endY <= c.top + c.height)
    assert.ok(!contains(c, c.endX, c.endY), 'leader must stop at an edge')
    if (c.x < c.left) assert.equal(c.endX, c.left)
    if (c.x > c.left + c.width) assert.equal(c.endX, c.left + c.width)
    for (const other of cards.slice(i + 1)) {
      assert.ok(c.left + c.width + 7 <= other.left || other.left + other.width + 7 <= c.left ||
        c.top + c.height + 7 <= other.top || other.top + other.height + 7 <= c.top)
      assert.ok(!crossed(c, other), 'crossing leaders ' + c.id + ' and ' + other.id)
    }
  }
}

test('normal and full retain the primary reading and cap only extra rows', () => {
  const points = flat(6)
  const rows = Object.freeze({ 0: 0, 1: 1, 2: 2, 3: 3, 4: 6, 5: 8 })
  for (const mode of ['normal', 'full']) {
    const cards = layoutCallouts(points, 960, 560, mode, rows)
    verify(cards, points, 960, 560)
    for (const c of cards) assert.equal(c.limit, Math.min(rows[c.id], mode === 'normal' ? 5 : 8))
  }
  assert.equal(layoutCallouts(flat(1), 710, 440, 'full', {})[0].limit, 0)
})

test('large screens show nine readings per location and up to six per instrument group', () => {
  for (const [count, detail, normal, full] of [[4, false, 24, 36], [6, false, 36, 54], [4, true, 20, 24]]) {
    const points = flat(count).map(pin => ({ ...pin, x: pin.x + 240 }))
    for (const mode of ['normal', 'full']) {
      const cards = layoutCallouts(points, 1258, 720, mode, rowsFor(points, detail ? 5 : 8), detail)
      verify(cards, points, 1258, 720)
      assert.equal(cards.reduce((sum, card) => sum + 1 + card.limit, 0), mode === 'normal' ? normal : full)
    }
  }
})

test('short viewports preserve every card and share spare rows across a column', () => {
  for (const [height, mode, total] of [[330, 'normal', 16], [340, 'normal', 18], [460, 'full', 32], [611, 'full', 48]]) {
    const points = flat(6)
    const cards = layoutCallouts(points, 620, height, mode, rowsFor(points))
    verify(cards, points, 620, height)
    assert.equal(cards.reduce((sum, c) => sum + c.limit, 0), total)
    assert.ok(cards.every(c => c.limit >= 2))
  }
  const mixed = layoutCallouts(flat(6), 620, 330, 'full', { 0: 0, 1: 3, 2: 5, 3: 4, 4: 0, 5: 4 })
  assert.deepEqual(mixed.sort((a, b) => a.id - b.id).map(c => c.limit), [0, 3, 5, 4, 0, 4])
})

test('zoom clips off-screen anchors before distributing space', () => {
  const points = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 619.75, y: 329.5 },
    { id: 'c', x: 620, y: 80 }, { id: 'd', x: 10, y: 330 }, { id: 'e', x: -1, y: 71 },
    { id: 'f', x: 123, y: -0.1 }, { id: 'g', x: NaN, y: 0 }, { id: 'h', x: Infinity, y: 90 }]
  const result = layoutCallouts(points, 620, 330, 'full', rowsFor(points))
  verify(result, points, 620, 330)
  assert.deepEqual(result.map(c => c.id), ['a', 'b'])
  assert.ok(result.every(c => c.limit === 8))
  assert.deepEqual(layoutCallouts([], 1080, 720, 'normal', {}), [])
  assert.deepEqual(layoutCallouts(points, 619, 330, 'normal', {}), [])
  assert.deepEqual(layoutCallouts(points, 620, 329, 'normal', {}), [])
})

test('a stationary projection is deterministic and small camera motions do not move the rails', () => {
  const pins = Object.freeze([{ id: 'solar', x: 407, y: 173 }, { id: 'factory', x: 587, y: 306 },
    { id: 'power', x: 923, y: 325 }, { id: 'storage', x: 799, y: 496 }].map(Object.freeze))
  const render = points => layoutCallouts(points, 1258, 720, 'normal', rowsFor(points))
  const original = render(pins)
  assert.deepEqual(render([...pins].reverse()), original)
  const moved = render(pins.map(p => ({ id: p.id, x: p.x + .4, y: p.y + .3 })))
  for (const [i, card] of moved.entries()) {
    assert.equal(card.id, original[i].id)
    assert.equal(card.left, original[i].left)
    assert.ok(Math.abs(card.top - original[i].top) < 1)
  }
  const coincident = flat(6).map(p => ({ ...p, x: 640, y: 360 }))
  verify(render(coincident), coincident, 1258, 720)
})

test('side probes use free space before shrinking a card', () => {
  const points = [{ id: 'edge', x: 110, y: 150 }, { id: 'a', x: 300, y: 305 },
    { id: 'b', x: 415, y: 162 }, { id: 'c', x: 590, y: 308 }]
  const cards = layoutCallouts(points, 720, 500, 'full', rowsFor(points, 5))
  verify(cards, points, 720, 500)
  assert.ok(cards.every(card => card.limit === 5 && !points.some(p => contains(card, p.x, p.y))))
})

test('actual campus, rooms and all instrument probes fit on rotation and top view', () => {
  const views = ['campus', 'power', 'factory', 'solar', 'storage', ...equipment.map(item => item.id)]
  for (const id of views) {
    const scene = makeScene(selection(id, id))
    try {
      for (const [width, height] of [[620, 330], [710, 420], [804, 451], [1002, 611], [1258, 720]]) {
        scene.reset()
        scene.fit(width, height, scene.single ? 1.22 : 1.1, false, true)
        const { camera, center } = scene
        for (let step = 0; step <= 24; step++) {
          if (step === 24) scene.reset(true)
          const points = Object.entries(scene.anchors).map(([id, xyz]) => {
            const p = new Vector3(...xyz).project(camera)
            return { id, x: (1 + p.x) * width / 2, y: (1 - p.y) * height / 2 }
          })
          for (const mode of ['normal', 'full']) {
            const cards = layoutCallouts(points, width, height, mode, rowsFor(points, scene.single ? 5 : 8), scene.single)
            verify(cards, points, width, height)
            if (width >= 1000 || (!step && mode === 'normal')) {
              assert.ok(cards.every(card => !points.some(p => contains(card, p.x, p.y))), id)
            }
          }
          camera.position.sub(center).applyAxisAngle(new Vector3(0, 1, 0), Math.PI / 12).add(center)
          camera.lookAt(center)
          camera.updateMatrixWorld()
        }
      }
    } finally {
      scene.dispose()
    }
  }
})
