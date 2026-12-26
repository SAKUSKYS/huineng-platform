<script setup lang="ts">
import './asset-schematic-map.css'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Minus, Navigation2, Plus } from 'lucide-vue-next'
import AssetSchematicLandscape from './AssetSchematicLandscape.vue'
import type { AssetMapSite } from './assetManagement'
import { validPoint, type MapPoint } from './assetMapSdk'

type XY = { x: number; y: number }
type Camera = XY & { scale: number }
type Pin = XY & { site: AssetMapSite }
type MarkerCluster = { key: string; pin: XY; sites: AssetMapSite[] }

const props = defineProps<{ sites: AssetMapSite[]; selectedId?: string; picking?: boolean }>()
const emit = defineEmits<{ select: [siteId: string]; pick: [point: MapPoint] }>()
const stage = ref<HTMLDivElement>()
const dimensions = ref({ width: 780, height: 360 })
const camera = ref<Camera>({ x: 560, y: 310, scale: 0.7 })
const activeCluster = ref<string>()
const panning = ref(false)
const origin: MapPoint = [121.49, 31.225]
const unitsPerLng = 22000
const unitsPerLat = 25500
const metersPerWorld = 111320 / unitsPerLat
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value))
let observer: ResizeObserver | undefined
let gesture: { pointer: number; clientX: number; clientY: number; camera: Camera; moved: boolean } | undefined
let fitting = true

const pins = computed(() => props.sites.flatMap((site): Pin[] => {
  const point = validPoint(site.longitude, site.latitude)
  if (!point) return []
  const longitudeOffset = ((point[0] - origin[0] + 540) % 360) - 180
  return [{ x: 560 + longitudeOffset * unitsPerLng, y: 310 - (point[1] - origin[1]) * unitsPerLat, site }]
}))
const locationSignature = computed(() => pins.value.map(pin => [pin.site.id, pin.x, pin.y].join(',')).join('|'))
const home = computed<Camera>(() => {
  const width = dimensions.value.width
  const height = dimensions.value.height
  if (!pins.value.length) return { x: 560, y: 310, scale: Math.min(width / 980, height / 560) }
  const minX = Math.min(...pins.value.map(pin => pin.x))
  const maxX = Math.max(...pins.value.map(pin => pin.x))
  const minY = Math.min(...pins.value.map(pin => pin.y))
  const maxY = Math.max(...pins.value.map(pin => pin.y))
  const margin = width < 480 ? 144 : 232
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 - 38, scale: Math.min(
    (Math.max(44, width - margin)) / Math.max(365, maxX - minX), (Math.max(60, height - 112)) / Math.max(285, maxY - minY), 1.2,
  ) }
})
const minimum = computed(() => home.value.scale * .7)
const maximum = computed(() => Math.max(home.value.scale * 6, 2.1))
const landscapeTransform = computed(() => `translate(${dimensions.value.width / 2} ${dimensions.value.height / 2}) scale(${camera.value.scale}) translate(${-camera.value.x} ${-camera.value.y})`)
const labelWindow = computed(() => {
  const view = camera.value
  if (view.scale <= .36) return null
  const halfWidth = (dimensions.value.width / 2 - 8) / view.scale
  const halfHeight = (dimensions.value.height / 2 - 8) / view.scale
  return { left: view.x - halfWidth, top: view.y - halfHeight, right: view.x + halfWidth, bottom: view.y + halfHeight }
})

function screen(world: XY): XY {
  return { x: (world.x - camera.value.x) * camera.value.scale + dimensions.value.width / 2,
    y: (world.y - camera.value.y) * camera.value.scale + dimensions.value.height / 2 }
}

const clusters = computed<MarkerCluster[]>(() => {
  const groups: Pin[][] = []
  for (const pin of pins.value) {
    const view = screen(pin)
    if (view.x < -22 || view.x > dimensions.value.width + 22 || view.y < -16 || view.y > dimensions.value.height + 16) continue
    const near = groups.filter(group => group.some(other => Math.abs(pin.x - other.x) * camera.value.scale < 104 &&
      Math.abs(pin.y - other.y) * camera.value.scale < 38))
    if (!near.length) groups.push([pin])
    else {
      const primary = near[0]
      primary.push(pin)
      for (const neighbor of near.slice(1)) {
        primary.push(...neighbor)
        groups.splice(groups.indexOf(neighbor), 1)
      }
    }
  }
  return groups.map(group => {
    const pin = screen({ x: group.reduce((sum, item) => sum + item.x, 0) / group.length,
      y: group.reduce((sum, item) => sum + item.y, 0) / group.length })
    return { key: group.map(item => item.site.id).sort().join('|'), pin, sites: group.map(item => item.site) }
  })
})
const cluster = computed(() => clusters.value.find(group => group.key === activeCluster.value))
const scaleBar = computed(() => {
  const distances = [25, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000, 500000, 1000000, 2000000]
  const distance = distances.filter(length => length / metersPerWorld * camera.value.scale <= 84).at(-1) ?? distances[0]
  return { width: clamp(distance / metersPerWorld * camera.value.scale, 8, 84), label: distance >= 1000 ? (distance / 1000) + ' km' : distance + ' m' }
})

function fit() {
  camera.value = home.value
  fitting = true
  activeCluster.value = undefined
}

function setPosition(x: number, y: number, scale = camera.value.scale) {
  const near = pins.value.length ? pins.value : [{ x: 560, y: 310 }]
  const horizontal = dimensions.value.width / scale
  const vertical = dimensions.value.height / scale
  camera.value = { x: clamp(x, Math.min(...near.map(pin => pin.x)) - horizontal, Math.max(...near.map(pin => pin.x)) + horizontal),
    y: clamp(y, Math.min(...near.map(pin => pin.y)) - vertical, Math.max(...near.map(pin => pin.y)) + vertical), scale }
  fitting = false
  activeCluster.value = undefined
}

function locate(id: string, preserveVisible = false) {
  const pin = pins.value.find(item => item.site.id === id)
  if (!pin) return
  const current = screen(pin)
  if (preserveVisible && current.x > 35 && current.x < dimensions.value.width - 35 && current.y > 45 && current.y < dimensions.value.height - 15) return
  const nextScale = preserveVisible ? camera.value.scale : clamp(Math.max(camera.value.scale, home.value.scale * 1.45), minimum.value, maximum.value)
  setPosition(pin.x, pin.y - 24 / nextScale, nextScale)
}

function zoom(factor: number, focus = { x: dimensions.value.width / 2, y: dimensions.value.height / 2 }) {
  const next = clamp(camera.value.scale * factor, minimum.value, maximum.value)
  if (next === camera.value.scale) return
  const x = focus.x - dimensions.value.width / 2
  const y = focus.y - dimensions.value.height / 2
  const unitDelta = 1 / camera.value.scale - 1 / next
  setPosition(camera.value.x + x * unitDelta, camera.value.y + y * unitDelta, next)
}

function coordinate(event: { clientX: number; clientY: number }) {
  const box = stage.value?.getBoundingClientRect()
  return { x: event.clientX - (box?.left ?? 0), y: event.clientY - (box?.top ?? 0) }
}

function handleWheel(event: WheelEvent) {
  if (!event.ctrlKey && !event.metaKey) return
  event.preventDefault()
  zoom(event.deltaY < 0 ? 1.24 : 1 / 1.24, coordinate(event))
}

function pointerDown(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0) return
  stage.value?.setPointerCapture(event.pointerId)
  gesture = { pointer: event.pointerId, clientX: event.clientX, clientY: event.clientY, camera: camera.value, moved: false }
}

function pointerMove(event: PointerEvent) {
  if (!gesture || gesture.pointer !== event.pointerId) return
  const dx = event.clientX - gesture.clientX
  const dy = event.clientY - gesture.clientY
  if (!gesture.moved && Math.hypot(dx, dy) < 5) return
  gesture.moved = true
  panning.value = true
  setPosition(gesture.camera.x - dx / gesture.camera.scale, gesture.camera.y - dy / gesture.camera.scale)
}

function pointerUp(event: PointerEvent) {
  if (!gesture || gesture.pointer !== event.pointerId) return
  const shouldPick = props.picking && !gesture.moved
  gesture = undefined
  panning.value = false
  if (!shouldPick) return
  const point = coordinate(event)
  const x = camera.value.x + (point.x - dimensions.value.width / 2) / camera.value.scale
  const y = camera.value.y + (point.y - dimensions.value.height / 2) / camera.value.scale
  const lng = ((origin[0] + (x - 560) / unitsPerLng + 540) % 360) - 180
  const picked = validPoint(lng, origin[1] - (y - 310) / unitsPerLat)
  if (picked) emit('pick', picked)
}

function cancelPointer() {
  gesture = undefined
  panning.value = false
}

function keys(event: KeyboardEvent) {
  if (event.key === 'Escape' && activeCluster.value) { activeCluster.value = undefined; return }
  if (event.target !== stage.value) return
  const offsets: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
  const offset = offsets[event.key]
  if (offset) setPosition(camera.value.x + offset[0] * 56 / camera.value.scale, camera.value.y + offset[1] * 56 / camera.value.scale)
  else if (event.key === '+' || event.key === '=') zoom(1.3)
  else if (event.key === '-') zoom(1 / 1.3)
  else if (event.key === 'Home') fit()
  else return
  event.preventDefault()
}

function select(group: MarkerCluster) {
  if (group.sites.length === 1) { activeCluster.value = undefined; emit('select', group.sites[0].id) }
  else activeCluster.value = activeCluster.value === group.key ? undefined : group.key
}

function fitFocus() { stage.value?.scrollIntoView({ block: 'nearest' }) }

watch([locationSignature, dimensions], ([location], [previous]) => {
  if (location !== previous || fitting) fit()
})
watch(() => props.selectedId, id => { if (id) locate(id, true) })
watch(() => props.picking, picking => { if (picking) activeCluster.value = undefined })
onMounted(() => {
  if (!stage.value) return
  observer = new ResizeObserver(([entry]) => {
    if (entry.contentRect.width && entry.contentRect.height) dimensions.value = { width: entry.contentRect.width, height: entry.contentRect.height }
  })
  observer.observe(stage.value)
  stage.value.addEventListener('wheel', handleWheel, { passive: false })
  fit()
})
onBeforeUnmount(() => { observer?.disconnect(); stage.value?.removeEventListener('wheel', handleWheel) })
defineExpose({ fit, locate, fitFocus })
</script>

<template>
  <div class="asset-map-viewport asset-sim-map">
    <div ref="stage" class="asset-map-canvas asset-sim-stage" :class="{ 'is-picking': picking, 'is-panning': panning }"
      role="region" aria-label="园区仿真地图" aria-description="方向键平移，加减键缩放，Home 键恢复全览" tabindex="0"
      :data-camera="landscapeTransform" @keydown="keys" @pointerdown="pointerDown" @pointermove="pointerMove"
      @pointerup="pointerUp" @pointercancel="cancelPointer" @lostpointercapture="cancelPointer">
      <svg :viewBox="`0 0 ${dimensions.width} ${dimensions.height}`" class="asset-sim-base" aria-hidden="true">
        <AssetSchematicLandscape :transform="landscapeTransform" :label-window="labelWindow" />
      </svg>
      <button v-for="group in clusters" :key="group.key" type="button" class="asset-map-marker asset-sim-marker"
        :style="{ left: clamp(group.pin.x, 55, dimensions.width - 55) + 'px', top: clamp(group.pin.y, 44, dimensions.height - 4) + 'px' }"
        :data-asset-map-site="group.sites.length === 1 ? group.sites[0].id : undefined" :data-asset-map-site-group="group.sites.length > 1 ? group.key : undefined"
        :data-status="group.sites.some(site => site.attentionCount > 0) ? 'attention' : 'normal'"
        :aria-pressed="group.sites.some(site => site.id === selectedId)" :aria-expanded="group.sites.length > 1 ? activeCluster === group.key : undefined"
        :aria-label="group.sites.length === 1 ? group.sites[0].name + ' · ' + group.sites[0].assetCount + ' 件资产' : group.sites.length + ' 个临近站点'"
        :title="group.sites.map(site => site.name + ' · ' + site.assetCount + ' 件资产').join('\n')"
        :disabled="picking" @pointerdown.stop @click="select(group)">
        <i class="asset-map-marker-dot" aria-hidden="true" />
        <strong>{{ group.sites.length === 1 ? group.sites[0].name : group.sites.length + ' 个站点' }}</strong>
        <small>{{ group.sites.reduce((sum, site) => sum + site.assetCount, 0) }}</small>
      </button>
      <div v-if="cluster" class="asset-sim-cluster" role="group" aria-label="临近站点" @pointerdown.stop>
        <button v-for="site in cluster.sites" :key="site.id" type="button" class="asset-map-text-button"
          @click="emit('select', site.id); activeCluster = undefined">
          {{ site.name }} · {{ site.assetCount }} 件资产
        </button>
      </div>
    </div>
    <span class="asset-sim-badge">仿真底图</span>
    <p v-if="picking" class="asset-map-pick-hint" role="status">点击底图填写示例坐标</p>
    <p v-else-if="!pins.length" class="asset-map-pick-hint" role="status">站点尚未登记坐标</p>
    <span class="asset-sim-north" aria-label="北向"><Navigation2 :size="14" aria-hidden="true" />北</span>
    <div class="asset-map-zoom asset-sim-zoom" role="group" aria-label="地图缩放">
      <button type="button" aria-label="放大地图" :disabled="camera.scale >= maximum" @click="zoom(1.32)"><Plus :size="17" aria-hidden="true" /></button>
      <button type="button" aria-label="缩小地图" :disabled="camera.scale <= minimum" @click="zoom(1 / 1.32)"><Minus :size="17" aria-hidden="true" /></button>
    </div>
    <div class="asset-sim-scale" aria-hidden="true"><span :style="{ width: scaleBar.width + 'px' }" />{{ scaleBar.label }}</div>
  </div>
</template>
