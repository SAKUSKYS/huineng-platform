import { Box3, DirectionalLight, Group, Mesh, MeshBasicMaterial, Vector3, type Object3D } from 'three'
import { cabinets } from '../../src/distributionRoom'
import type { Point } from '../../src/model'
import { isLivePoint } from '../../src/readingEvidence'
import { createEquipment, createRoom } from '../../src/twin/equipment'
import { Parts, alloy, aqua, graphite, nameplate, steel } from '../../src/twin/geometryParts'
import { attachDisplays } from '../../src/twin/liveDisplays'
import { meterPages } from '../../src/twin/meterReadings'
import { makeScene } from '../../src/twin/scene'

const cabinet = (id: string) => cabinets.find(item => item.id === id)
const solar = (id: string) => /^pv[1-9]\d{0,3}$/.test(id)
const storage = (id: string) => /^ess[1-9]\d{0,3}$/.test(id)
const codeFor = (id: string) => cabinet(id)?.code ??
  id.toUpperCase().replace(/(\d+)$/, n => '-' + n.padStart(2, '0'))

export function deviceIds(points: Point[]) {
  return [...new Set(points.map(point => point.id.split('.')[0]))]
    .filter(id => cabinet(id) || solar(id) || storage(id)).sort()
}

function pad(group: Group, id: string) {
  const p = new Parts()
  const depth = solar(id) ? 4.1 : 3.2
  p.box(graphite, 0, -.17, 0, 7.95, .23, depth, .045)
  p.box(steel, 0, -.045, 0, 7.85, .09, depth - .1)
  for (const side of [-1, 1]) {
    p.box(alloy, 3.76 * side, .003, 0, .028, .006, depth - .4)
    p.box(aqua, 0, -.128, side * depth / 2, 7.55, .031, .015)
  }
  if (id !== 'pv1' && id !== 'ess1') {
    // The shared geometry has fixed PV-01 / ESS-01 model plates. Give
    // each installed instance its own number, aligned to those plates.
    const identity = new Parts()
    if (solar(id)) nameplate(identity, codeFor(id), 3.012, 1.292, .456, .078)
    else {
      nameplate(identity, codeFor(id), 2.649, 1.054, 1.25, .05, graphite)
      identity.at(0, 1.509, -1.302, [0, Math.PI, 0], () => nameplate(identity, codeFor(id), 0, 0, 0, .22))
    }
    const label = identity.finish()
    label.position.copy(group.children[0].position)
    group.add(label)
  }
  group.add(p.finish())
}

function assemble(ids: string[]) {
  const distribution = ids.some(id => cabinet(id))
  const subject = distribution ? createRoom('power') : new Group()
  for (const child of subject.children) {
    if (child.userData.twinId && !ids.includes(child.userData.twinId)) child.visible = false
  }
  // Keep the lower photovoltaic rack behind the taller storage container.
  // Their upper and lower label anchors then stay clear of one another.
  const renewables = ids.filter(id => !cabinet(id)).sort((a, b) => Number(solar(b)) - Number(solar(a)))
  const cols = distribution ? Math.ceil(renewables.length / 2) : Math.ceil(Math.sqrt(renewables.length))
  renewables.forEach((id, index) => {
    const group = createEquipment(solar(id) ? 'solar' : 'storage')
    group.userData.twinId = id
    pad(group, id)
    const col = index % cols
    const row = Math.floor(index / cols)
    group.position.set(distribution ? 11.1 + col * 8.4 : col * 8.4, 0,
      distribution && renewables.length === 1 ? 0 : (row - (distribution ? .5 : 0)) * 4.6)
    subject.add(group)
  })
  const direction: [number, number, number] = distribution ? [.23, .58, 1]
    : ids.some(solar) ? [-.48, .9, 1] : [.53, .42, 1]
  return { subject, anchors: {}, assembly: true, direction }
}

function describe(group: Group) {
  const id: string = group.userData.twinId
  const box = new Box3().setFromObject(group)
  const center = box.getCenter(new Vector3())
  const upper = id.startsWith('hv-') || solar(id)
  const anchor = center.clone()
  anchor.y = upper ? box.max.y : Math.max(0, box.min.y) + .03
  if (!upper) anchor.z = box.max.z
  const lamps: MeshBasicMaterial[] = []
  group.traverse(part => {
    if (part.userData.switchIndicator === id && part instanceof Mesh
        && part.material instanceof MeshBasicMaterial) lamps.push(part.material)
  })
  return { id, group, box, center, anchor, upper, lamps,
    label: codeFor(id), value: '—', color: '#93a8ba' }
}

export function createSite(ids: string[]) {
  // A station response must never be able to allocate unbounded geometry.
  // Let the parent show its list fallback instead of inventing a partial site.
  if (ids.filter(id => !cabinet(id)).length > 16) throw new Error('Too many 3D assemblies')
  const stage = makeScene({ zone: 'standalone', device: 'tablet', create: () => assemble(ids) })
  const floor = stage.shadow.position.y
  const gridOffset = stage.grid.position.y - floor
  const devices = stage.subject.children.filter((node): node is Group =>
    node instanceof Group && ids.includes(node.userData.twinId)).map(describe)
  const screens = devices.flatMap(({ group, id }) => {
    // The Web storage template has one LCD slot. Bind that slot per group
    // before publishing it, so a second container never reads the first.
    if (storage(id)) group.userData.twinId = 'storage'
    const attached = attachDisplays(group)
    group.userData.twinId = id
    for (const display of attached) {
      display.id = id
      display.screen.userData.instrument = id
    }
    return attached
  })
  const objects = new Map<Object3D, string>()
  for (const device of devices) device.group.traverse(item => objects.set(item, device.id))

  // Shadow maps remain static while orbiting. A single 1024² map is sufficient
  // for the full room on a tablet. Live dials and LCDs never write shadow maps.
  for (const light of stage.scene.children) {
    if (light instanceof DirectionalLight && light.castShadow) light.shadow.mapSize.set(1024, 1024)
  }

  function readings(points: Point[]) {
    const live = new Map(points.filter(point => isLivePoint(point) && !point.staleReason
      && point.time > 0 && Number.isFinite(point.time)).map(point => [point.id, point]))
    const pages = new Map(devices.map(device => [device.id, meterPages(device.id, points, live)[0]]))
    for (const screen of screens) screen.draw(pages.get(screen.id), live)
    for (const device of devices) {
      const { id } = device
      const bit = live.get(id + '.s')?.value
      const lamp = bit === 1 ? 0x29efc0 : bit === 0 ? 0xffba41 : 0x788395
      for (const material of device.lamps) material.color.setHex(lamp)
      const metric = live.get(id + '.' + (cabinet(id)?.key ?? 'p'))
      device.value = metric?.value == null ? '—' :
        Number(metric.value.toFixed(metric.unit === 'kW' ? 1 : 2)) + ' ' + metric.unit
      device.color = !metric ? '#93a8ba' : points.some(p => p.id.startsWith(id + '.') &&
        live.get(p.id)?.quality === 'alarm') ? '#ff806f' : bit === 0 ? '#ffc263' : '#43e2bc'
    }
  }
  return { stage, devices, objects, screens, readings, floor, gridOffset }
}

export type Site = ReturnType<typeof createSite>
