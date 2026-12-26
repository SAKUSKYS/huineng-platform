import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, appType: 'custom',
  optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, ws: false, watch: null } })
const { modelLibrary, modelView, partLocations } = await vite.ssrLoadModule('/src/twin/modelLibrary.ts')
const { devices, createInstallation } = await vite.ssrLoadModule('/src/twin/library/build.ts')
const { installations } = await vite.ssrLoadModule('/src/twin/library/installations.ts')
const { energyEquipment, equipment, selection, viewedDevice } = await vite.ssrLoadModule('/src/twin/catalog.ts')
const { viewKey } = await vite.ssrLoadModule('/src/twin/scene.ts')
const { modelKeywords } = await vite.ssrLoadModule('/src/twin/library/keywords.ts')
const { searchModels } = await vite.ssrLoadModule('/src/twin/library/search.ts')
await vite.close()

test('search matches equipment aliases, components and installed devices without changing station bindings', () => {
  const find = (text, category = '') => searchModels(text, category).map(model => model.id)
  const ids = modelLibrary.map(model => model.id)
  assert.deepEqual(find(''), ids)
  assert.deepEqual(Object.keys(modelKeywords).sort(), [...ids].sort())
  assert.deepEqual(find('自动导引车'), ['agv', 'warehouse'])
  assert.deepEqual(find('自动导引车', '物流设备'), ['agv'])
  assert.deepEqual(find(' 可编程控制器  网关 '), ['automation-panel'])
  assert.equal(find('ＰＬＣ')[0], 'plc')
  assert.ok(find('高压 套管').includes('transformer'))
  assert.equal(searchModels('二号车间', '', m => m.id === 'out1' ? '二号车间' : undefined)[0].id, 'out1')
  assert.deepEqual(find('不存在的部件'), [])
})

test('every registered device has exactly one geometry and a reversible link to its own readings', () => {
  const bound = modelLibrary.filter(item => item.device)
  assert.equal(bound.length, 11)
  const expected = [...equipment, ...energyEquipment].map(d => d.id).sort()
  assert.deepEqual(bound.map(item => item.device).sort(), expected)
  for (const item of bound) {
    assert.equal(item.kind, 'device')
    const view = selection(item.zone, item.device)
    assert.deepEqual(modelView(item), view)
    assert.equal(viewedDevice(view), item.device)
    assert.equal(viewKey(view), item.id)
  }
})

test('library scenes and unbound devices remain independent of station readings', () => {
  const scenes = modelLibrary.filter(item => item.kind === 'scene')
  assert.equal(scenes.length, 19)
  assert.deepEqual(scenes.map(item => item.id).sort(),
    ['campus', 'factory', 'power', 'air-station', 'robot-cell', 'solar-depot', 'switchyard',
      'pv-field', 'battery-park', 'wind-farm', 'standby-power', 'automation-panel', 'machining',
      'warehouse', 'bulk-handling', 'water-works', 'wastewater', 'hvac-center', 'fire-room'].sort())
  assert.deepEqual(scenes.filter(item => item.zone).map(item => item.id).sort(), ['campus', 'factory', 'power'])
  assert.deepEqual(scenes.filter(item => item.create).map(item => item.id).sort(), installations.map(site => site.id).sort())
  const standalone = modelLibrary.filter(item => item.kind === 'device' && !item.zone)
  assert.equal(standalone.length, 115)
  assert.deepEqual(standalone.map(item => item.id).sort(),
    ['charger', 'cooling-tower', 'genset', 'transformer', 'wind', ...devices.map(item => item.id)].sort())
  for (const item of [...standalone, ...scenes]) {
    assert.equal(item.device, undefined)
    const view = modelView(item)
    assert.equal(view.zone, item.zone ?? 'standalone')
    assert.equal(view.create, item.create)
    assert.equal(viewKey(view), item.id)
  }
})

test('every installation references registered devices and valid focus points', () => {
  assert.throws(() => createInstallation({ id: 'test', layout: [{ id: 'missing-device' }] }), /未登记的设备 missing-device/)
  const assets = new Map(devices.map(asset => [asset.id, asset]))
  const catalogue = new Map(modelLibrary.filter(model => model.kind === 'device').map(model => [model.id, model]))
  for (const site of installations) {
    assert.equal(new Set(site.layout.map(unit => unit.name)).size, site.layout.length, site.id)
    for (const unit of site.layout) {
      // createEquipment falls back to a cabinet for unknown IDs, even preserving the invalid twinId.
      const label = [site.id, unit.name, unit.id].join(' / ')
      const model = catalogue.get(unit.id)
      assert.ok(model, label)
      const asset = assets.get(unit.id)
      if (model.create) assert.equal(typeof asset?.build, 'function', label)
      else assert.ok(Object.hasOwn(partLocations, unit.id), label)
      if (unit.focus !== undefined) assert.ok(asset && Object.hasOwn(asset.parts, unit.focus), label + ' / ' + unit.focus)
      if (unit.target !== undefined) {
        assert.equal(unit.target.length, 3, label)
        assert.ok(unit.target.every(Number.isFinite), label)
      }
    }
  }
})

test('the catalogue covers all static and generated models with unique preview paths', () => {
  assert.equal(modelLibrary.length, 145)
  assert.equal(new Set(modelLibrary.map(item => item.id)).size, modelLibrary.length)
  assert.deepEqual(modelLibrary.filter(item => !item.create).map(item => item.id).sort(), Object.keys(partLocations).sort())
  for (const model of modelLibrary) {
    assert.equal(viewKey(modelView(model)), model.id)
    assert.match(model.id, /^[a-z0-9-]+$/)
    assert.ok(model.name && model.category && model.parts.length > 1)
    if (!model.create) assert.deepEqual(model.parts, Object.keys(partLocations[model.id]), model.id)
  }
})

async function webpSize(folder, id, minimum) {
  const path = '../public/' + folder + '/' + id + '.webp'
  const bytes = await readFile(new URL(path, import.meta.url))
  assert.ok(bytes.length > minimum, path)
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF', path)
  assert.equal(bytes.readUInt32LE(4) + 8, bytes.length, path)
  assert.equal(bytes.toString('ascii', 8, 12), 'WEBP', path)
  switch (bytes.toString('ascii', 12, 16)) {
    case 'VP8X': return [1 + bytes.readUIntLE(24, 3), 1 + bytes.readUIntLE(27, 3)]
    case 'VP8 ': return [bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff]
    case 'VP8L': return [1 + (bytes.readUInt16LE(21) & 0x3fff), 1 + ((bytes.readUInt32LE(21) >>> 14) & 0x3fff)]
    default: assert.fail(path + ' has no WebP image header')
  }
}

test('each catalogue entry has a local WebP preview and a smaller matching tile', async () => {
  for (const model of modelLibrary) {
    const [width, height] = await webpSize('twin-preview', model.id, 1024)
    const [w, h] = await webpSize('twin-tiles', model.id, 128)
    assert.ok(w > 0 && w < width && h > 0 && h < height, model.id)
  }
})
