import {
  Box3, MathUtils, Matrix4, Mesh, PCFShadowMap, Raycaster, Spherical, Vector2,
  Vector3, WebGLRenderer, type Material,
} from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import type { Point } from '../../src/model'
import { applyShot, interpolateShot, readShot, type Shot } from '../../src/twin/cameraMotion'
import { createSite, deviceIds, type Site } from './site'
import { labelLayer } from './labels'

function create(host: HTMLElement, onSelect: (id: string) => void) {
  const frame = document.createElement('div')
  const canvas = document.createElement('canvas')
  const overlay = document.createElement('canvas')
  Object.assign(frame.style, {
    position: 'relative', overflow: 'hidden', width: '100%', height: '100%',
    background: 'radial-gradient(ellipse at 52% 50%,#284963,#10273d 63%,#0a192b)',
  })
  for (const layer of [canvas, overlay]) {
    Object.assign(layer.style, { position: 'absolute', inset: '0', width: '100%', height: '100%' })
    frame.append(layer)
  }
  overlay.style.pointerEvents = 'none'
  overlay.setAttribute('aria-hidden', 'true')
  canvas.setAttribute('aria-label', '站点三维设备')
  const labels = labelLayer(overlay)
  const compact = navigator.hardwareConcurrency <= 4
  const context = canvas.getContext('webgl2', { alpha: true, antialias: !compact })
  if (!context) throw new Error('WebGL 2 unavailable')
  const renderer = new WebGLRenderer({ canvas, context, alpha: true })
  renderer.setClearColor(0, 0)
  renderer.shadowMap.enabled = !compact
  renderer.shadowMap.type = PCFShadowMap
  renderer.shadowMap.autoUpdate = false
  host.append(frame)

  let site: Site | undefined
  let controls: OrbitControls | undefined
  let signature = ''
  let selected: string | null = null
  let inspecting = false
  let width = 0, height = 0, job = 0, labelsAlpha = 1
  let disposed = false, lost = false
  const media = matchMedia('(prefers-reduced-motion: reduce)')
  const lifetime = new AbortController()
  const signal = lifetime.signal
  const ray = new Raycaster()
  const pick = new Vector2()
  const materials = new Map<Material, string | undefined>()
  let flight: { from: Shot; to: Shot; started: number; duration: number; labels: number;
    floorFrom: number; floorTo: number;
    fade: { material: Material; from: number; to: number }[] } | undefined

  function request() {
    if (!disposed && !job && !lost && !document.hidden) job = requestAnimationFrame(paint)
  }

  function homeEye() {
    return site!.stage.eye().setLength(site!.stage.radius * 4)
  }

  function shot(id: string | null, meter: boolean): Shot {
    const { stage, devices, screens } = site!
    const device = devices.find(item => item.id === id)
    const panels = meter && device ? screens.filter(panel => panel.id === id) : []
    const overview = new Box3().setFromObject(stage.subject)
    const box = panels.length ? new Box3() : device?.box ?? overview
    for (const panel of panels) box.expandByObject(panel.screen, true)
    const target = box.getCenter(new Vector3())
    const dir = panels.length ? new Vector3(0, .001, 1) : !device ? homeEye()
      : /^pv/.test(device.id) ? new Vector3(-.32, .86, 1) : new Vector3(.45, .29, 1)
    const eye = new Spherical().setFromVector3(dir.setLength(stage.radius * 4))
    function fit(bounds: Box3, direction: Vector3, pad: number) {
      const rotation = new Matrix4().lookAt(direction, new Vector3(), stage.camera.up).invert()
      const size = bounds.clone().applyMatrix4(rotation).getSize(new Vector3())
      return Math.max(size.x * height / width, size.y * height / (height - 2 * pad)) / 2
    }
    const pad = height >= 176 ? Math.min(57, height * .19) : 0
    const base = fit(overview, homeEye(), pad) * 1.05
    const half = panels.length ? fit(box, dir, 0) * 1.95 : device ? fit(box, dir, 0) * 1.18 : base
    return { target, eye, half, zoom: base / half, near: stage.radius * .01, x: 0, y: 0 }
  }

  function apply(shot: Shot) {
    controls!.target.copy(shot.target)
    applyShot(site!.stage, shot, width / height)
  }

  function fade(material: Material, opacity: number) {
    material.visible = opacity > .005
    material.opacity = opacity
  }

  function alignFloor(y: number) {
    if (!site) return
    site.stage.shadow.position.y = y
    site.stage.grid.position.y = y + site.gridOffset
  }

  function finish() {
    if (!flight) return
    apply(flight.to)
    for (const entry of flight.fade) fade(entry.material, entry.to)
    alignFloor(flight.floorTo)
    labelsAlpha = selected ? 0 : 1
    flight = undefined
    renderer.shadowMap.needsUpdate = true
    request()
  }

  function fly(to: Shot, duration: number) {
    if (!site || !controls) return
    const from = readShot(site.stage, controls.target)
    controls.enableDamping = false
    controls.update()
    controls.enableDamping = true
    const changes = []
    for (const [material, id] of materials) {
      const to = !selected || selected === id ? 1 : 0
      if (material.opacity !== to) changes.push({ material, from: material.opacity, to })
    }
    const subject = site.devices.find(item => item.id === selected)
    flight = { from, to, started: 0, duration, fade: changes, labels: labelsAlpha,
      floorFrom: site.stage.shadow.position.y, floorTo: subject ? subject.box.min.y - .008 : site.floor }
    if (media.matches || !duration) finish()
    request()
  }

  function interrupt() {
    if (!flight || !site || !controls) return
    // A drag during a flight takes over the current camera pose immediately.
    const pose = readShot(site.stage, controls.target)
    finish()
    apply(pose)
  }

  function paint(time: number) {
    job = 0
    if (!site || !controls || !width || !height || disposed || lost || document.hidden) return
    if (flight) {
      if (!flight.started) flight.started = time
      const t = MathUtils.smootherstep(time - flight.started, 0, flight.duration)
      if (t === 1) finish()
      else {
        apply(interpolateShot(flight.from, flight.to, t))
        for (const entry of flight.fade) fade(entry.material, MathUtils.lerp(entry.from, entry.to, t))
        alignFloor(MathUtils.lerp(flight.floorFrom, flight.floorTo, t))
        labelsAlpha = MathUtils.lerp(flight.labels, selected ? 0 : 1, t)
        request()
      }
    } else controls.update()
    renderer.render(site.stage.scene, site.stage.camera)
    labels.draw(site, width, height, labelsAlpha)
  }

  function resize() {
    width = frame.clientWidth
    height = frame.clientHeight
    if (!width || !height || disposed) return
    const scale = Math.min(devicePixelRatio, compact ? 1.15 : 1.75,
      Math.sqrt((compact ? 650000 : 1500000) / (width * height)))
    renderer.setPixelRatio(scale)
    renderer.setSize(width, height, false)
    overlay.width = Math.round(width * Math.min(devicePixelRatio, 2))
    overlay.height = Math.round(height * Math.min(devicePixelRatio, 2))
    if (site) fly(shot(selected, inspecting), 0)
  }
  const observer = new ResizeObserver(resize)
  observer.observe(frame)
  resize()

  function release() {
    if (job) cancelAnimationFrame(job)
    job = 0
    flight = undefined
    controls?.dispose()
    controls = undefined
    site?.stage.dispose()
    site = undefined
    materials.clear()
    renderer.renderLists.dispose()
  }

  function update(points: Point[]) {
    if (disposed) return
    const ids = deviceIds(points)
    const key = ids.join(',')
    if (key !== signature) {
      release()
      signature = ''
      if (!selected || !ids.includes(selected)) selected = null
      inspecting = false
      if (!ids.length) {
        renderer.clear()
        labels.draw(undefined, width, height, 0)
        return
      }
      site = createSite(ids)
      signature = key
      const { stage, objects } = site
      stage.subject.traverse(part => {
        if (part instanceof Mesh) {
          for (const material of Array.isArray(part.material) ? part.material : [part.material]) {
            // Compile the fading material once, before users start moving the
            // camera. Opaque Three.js shaders otherwise discard opacity changes.
            material.transparent = true
            materials.set(material, objects.get(part))
          }
        }
      })
      controls = new OrbitControls(stage.camera, canvas)
      controls.target.copy(stage.center)
      controls.cursor.copy(stage.center)
      controls.maxTargetRadius = stage.radius
      controls.enableDamping = true
      controls.dampingFactor = .18
      controls.minZoom = .65
      controls.maxZoom = 80
      controls.minPolarAngle = .08
      controls.maxPolarAngle = Math.PI / 2
      controls.rotateSpeed = .68
      controls.addEventListener('change', request)
      controls.addEventListener('start', interrupt)
      resize()
    }
    if (site) {
      site.readings(points)
      request()
    }
  }

  function select(id: string | null) {
    if (!site || disposed) return
    if (id && !site.devices.some(device => device.id === id)) id = null
    if (id && selected === id && !inspecting) return
    selected = id
    inspecting = false
    if (width && height) fly(shot(id, false), 660)
  }

  function zoom(factor: number) {
    if (!controls || !site || !width || !height || !(factor > 0) || !Number.isFinite(factor)) return
    const view = flight?.to ?? readShot(site.stage, controls.target)
    const value = MathUtils.clamp(view.zoom * factor, controls.minZoom, controls.maxZoom)
    fly({ ...view, zoom: value, half: view.half * view.zoom / value }, 195)
  }

  function tap(event: PointerEvent) {
    if (!site || !width || !height) return
    const rect = canvas.getBoundingClientRect()
    const x = (event.clientX - rect.left) * width / rect.width
    const y = (event.clientY - rect.top) * height / rect.height
    const label = labels.hit(x, y)
    if (label && !selected) { select(label); onSelect(label); return }
    pick.set(2 * x / width - 1, 1 - 2 * y / height)
    ray.setFromCamera(pick, site.stage.camera)
    const hit = ray.intersectObject(site.stage.subject, true)
      .find(hit => hit.object instanceof Mesh && hit.object.material.visible && site!.objects.has(hit.object))
    const id = hit && site.objects.get(hit.object)
    if (!id || !hit) return
    if (id !== selected) {
      select(id)
      onSelect(id)
    } else if (inspecting || hit.object.userData.instrument) {
      inspecting = !inspecting
      fly(shot(id, inspecting), 530)
    }
  }

  let start: Vector2 | undefined
  canvas.addEventListener('pointerdown', event => {
    start = event.isPrimary && event.button === 0 ? new Vector2(event.clientX, event.clientY) : undefined
  }, { signal })
  canvas.addEventListener('pointermove', event => {
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) start = undefined
  }, { signal })
  canvas.addEventListener('pointercancel', () => { start = undefined }, { signal })
  canvas.addEventListener('pointerup', event => {
    if (start && event.isPrimary && Math.hypot(event.clientX - start.x, event.clientY - start.y) <= 6) tap(event)
    start = undefined
  }, { signal })
  canvas.addEventListener('webglcontextlost', event => { event.preventDefault(); lost = true }, { signal })
  canvas.addEventListener('webglcontextrestored', () => {
    lost = false
    renderer.shadowMap.needsUpdate = true
    request()
  }, { signal })
  media.addEventListener('change', () => { if (media.matches) finish() }, { signal })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && job) { cancelAnimationFrame(job); job = 0 }
    else request()
  }, { signal })

  function dispose() {
    if (disposed) return
    disposed = true
    lifetime.abort()
    observer.disconnect()
    release()
    renderer.dispose()
    renderer.forceContextLoss()
    frame.remove()
  }
  return { update, select, reset: () => select(null), zoom, dispose }
}

Object.assign(window, { HuinengTwin: { create } })
