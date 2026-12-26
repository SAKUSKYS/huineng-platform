<script setup lang="ts">
import './asset-map.css'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { Crosshair, ExternalLink, LocateFixed, MapPin, Maximize, Minus, Plus, RefreshCw } from 'lucide-vue-next'
import AssetSchematicMap from './AssetSchematicMap.vue'
import type { AssetMapSite } from './assetManagement'
import { displayCoordinates, fetchMapConfig, loadAMap, validPoint, type AMapInstance, type AMapMarker, type AMapSdk, type MapPoint } from './assetMapSdk'

type Site = AssetMapSite & { coordinateSystem?: 'WGS84' | 'GCJ02' }
type Position = { siteId: string; latitude: number | null; longitude: number | null; coordinateSystem: 'GCJ02' }
type MarkerGroup = { key: string; point: MapPoint; sites: Site[] }
type MapStatus = 'loading' | 'unconfigured' | 'ready' | 'error'

const props = defineProps<{ sites: Site[]; selectedId?: string; demo?: boolean; editable?: boolean; saving?: boolean; positionError?: string }>()
const emit = defineEmits<{ select: [siteId: string]; savePosition: [position: Position] }>()

const mapTarget = ref<HTMLDivElement>()
const simulation = ref<InstanceType<typeof AssetSchematicMap>>()
const positionInput = ref<HTMLInputElement>()
const status = ref<MapStatus>('loading')
const showMap = ref(false)
const editingId = ref('')
const latitude = ref<string | number>('')
const longitude = ref<string | number>('')
const choosingPoint = ref(false)
const formError = ref('')
const request = ref<Position>()
const openGroup = ref<string>()
const pendingLocate = ref('')
const converted = shallowRef(new Map<string, MapPoint>())
const conversionFailures = shallowRef(new Set<string>())
const awaiting = new Set<string>()
const selected = computed(() => props.sites.find(site => site.id === props.selectedId))
const simulated = computed(() => props.demo === true && status.value === 'unconfigured')
const editingSite = computed(() => props.sites.find(site => site.id === editingId.value))
const sortedSites = computed(() => [...props.sites].sort((a, b) => Number(Boolean(position(b))) - Number(Boolean(position(a)))))
const customMarkers = new Map<string, { marker: AMapMarker; signature: string; element: HTMLButtonElement }>()
const initialCenter: MapPoint = [105, 35]
let sdk: AMapSdk | undefined
let map: AMapInstance | undefined
let configRequest: AbortController | undefined
let layout: ResizeObserver | undefined
let renderTimer = 0
let generation = 0
let fitOnLoad = true

function position(site: Site) {
  return validPoint(site.longitude, site.latitude)
}

function coordKey(point: MapPoint) {
  return point.join(',')
}

function mapPosition(site: Site) {
  const point = position(site)
  return point && (site.coordinateSystem === 'GCJ02' ? point : converted.value.get(coordKey(point)))
}

const groups = computed(() => {
  const result = new Map<string, MarkerGroup>()
  for (const site of props.sites) {
    const point = mapPosition(site)
    if (!point) continue
    const key = point.map(value => value.toFixed(6)).join(',')
    const group = result.get(key)
    if (group) group.sites.push(site)
    else result.set(key, { key, point, sites: [site] })
  }
  return [...result.values()]
})
const activeGroup = computed(() => groups.value.find(group => group.key === openGroup.value))
const selectedExternalLocation = computed(() => !simulated.value && selected.value &&
  (status.value !== 'ready' || !mapPosition(selected.value)) && externalLocation(selected.value))
const hasConversionFailure = computed(() => props.sites.some(site => {
  const point = position(site)
  return point && site.coordinateSystem !== 'GCJ02' && conversionFailures.value.has(coordKey(point))
}))

function externalLocation(site: Site) {
  const point = position(site)
  if (!point) return undefined
  const url = new URL('https://uri.amap.com/marker')
  url.search = new URLSearchParams({
    position: coordKey(point), coordinate: site.coordinateSystem === 'GCJ02' ? 'gaode' : 'wgs84', src: 'huineng', callnative: '0',
  }).toString()
  return url.href
}

function fitSites() {
  if (simulated.value) { simulation.value?.fit(); return }
  if (!map || status.value !== 'ready') return
  fitOnLoad = false
  const markers = [...customMarkers.values()].map(entry => entry.marker)
  if (markers.length) map.setFitView(markers, true, [48, 64, 64, 64], 14)
  else map.setZoomAndCenter(4, initialCenter, true)
}

function selectSite(site: Site) {
  emit('select', site.id)
}

function locateSite(site: Site, preserveVisible = false) {
  if (simulated.value) { simulation.value?.locate(site.id, preserveVisible); return }
  if (status.value !== 'ready' || !map) return
  const point = mapPosition(site)
  pendingLocate.value = ''
  if (point) map.setZoomAndCenter(14, point, true)
  else if (position(site)) pendingLocate.value = site.id
}

function chooseGroup(key: string) {
  const group = groups.value.find(entry => entry.key === key)
  if (!group) return
  if (group.sites.length === 1) selectSite(group.sites[0])
  else openGroup.value = openGroup.value === key ? undefined : key
}

function drawMarkers() {
  const instance = map
  if (!instance || !sdk || status.value !== 'ready') return
  const groupKeys = new Set(groups.value.map(group => group.key))
  for (const [key, entry] of customMarkers) {
    if (groupKeys.has(key)) continue
    instance.remove(entry.marker)
    customMarkers.delete(key)
  }
  for (const group of groups.value) {
    const label = group.sites.length === 1 ? group.sites[0].name : group.sites.length + ' 个同址站点'
    const assets = group.sites.reduce((sum, site) => sum + site.assetCount, 0)
    const attention = group.sites.reduce((sum, site) => sum + site.attentionCount, 0)
    const active = group.sites.some(site => site.id === props.selectedId)
    const isExample = group.sites.every(site => site.example)
    const signature = JSON.stringify([label, assets, attention, active, isExample, group.point, group.sites.map(site => site.id)])
    const existing = customMarkers.get(group.key)
    if (existing?.signature === signature) continue
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'asset-map-marker'
    button.dataset.status = attention ? 'attention' : 'normal'
    if (group.sites.length === 1) button.dataset.assetMapSite = group.sites[0].id
    else button.dataset.assetMapSiteGroup = group.key
    button.setAttribute('aria-label', label + '，' + assets + ' 件资产' + (attention ? '，' + attention + ' 件需关注' : '') +
      (isExample ? '，示例坐标' : ''))
    button.setAttribute('aria-pressed', String(active))
    const dot = document.createElement('i')
    dot.className = 'asset-map-marker-dot'
    dot.setAttribute('aria-hidden', 'true')
    const name = document.createElement('strong')
    name.textContent = label
    const count = document.createElement('small')
    count.textContent = String(assets)
    button.append(dot, name, count)
    button.addEventListener('click', event => { event.stopPropagation(); chooseGroup(group.key) })
    const marker = existing?.marker ?? new sdk.Marker({
      position: group.point, content: button, anchor: 'bottom-center', bubble: false, zIndex: active ? 130 : 110,
    })
    if (existing) {
      const focused = existing.element === document.activeElement
      marker.setPosition(group.point)
      marker.setContent(button)
      marker.setzIndex(active ? 130 : 110)
      if (focused) button.focus({ preventScroll: true })
    } else instance.add(marker)
    customMarkers.set(group.key, { marker, signature, element: button })
  }
}

async function convertSites() {
  if (!sdk || status.value !== 'ready') return
  const runtime = sdk
  const currentGeneration = generation
  const needed = new Map<string, MapPoint>()
  for (const site of props.sites) {
    const point = position(site)
    if (!point || site.coordinateSystem === 'GCJ02') continue
    const key = coordKey(point)
    if (!converted.value.has(key) && !awaiting.has(key) && !conversionFailures.value.has(key)) needed.set(key, point)
  }
  const entries = [...needed]
  entries.forEach(([key]) => awaiting.add(key))
  for (let offset = 0; offset < entries.length; offset += 40) {
    const batch = entries.slice(offset, offset + 40)
    const results = await displayCoordinates(runtime, batch.map(([, point]) => point))
    if (generation !== currentGeneration || status.value !== 'ready') return
    const next = new Map(converted.value)
    const failed = new Set(conversionFailures.value)
    batch.forEach(([key], index) => {
      awaiting.delete(key)
      const point = results[index]
      if (point) next.set(key, point)
      else failed.add(key)
    })
    converted.value = next
    conversionFailures.value = failed
  }
  if (generation !== currentGeneration || awaiting.size) return
  drawMarkers()
  if (fitOnLoad && customMarkers.size) fitSites()
  const target = props.sites.find(site => site.id === pendingLocate.value)
  if (target && mapPosition(target)) {
    pendingLocate.value = ''
    locateSite(target)
  }
}

function releaseMap() {
  window.clearTimeout(renderTimer)
  layout?.disconnect()
  const instance = map
  map = undefined
  instance?.destroy()
  customMarkers.clear()
  awaiting.clear()
  openGroup.value = undefined
  pendingLocate.value = ''
  choosingPoint.value = false
}

function failMap(run: number) {
  if (generation !== run) return
  releaseMap()
  status.value = 'error'
  showMap.value = false
}

async function initializeMap() {
  const run = ++generation
  configRequest?.abort()
  releaseMap()
  showMap.value = false
  status.value = 'loading'
  fitOnLoad = true
  conversionFailures.value = new Set()
  const config = new AbortController()
  configRequest = config
  const configTimeout = window.setTimeout(() => config.abort(), 8000)
  try {
    const settings = await fetchMapConfig(config.signal)
    window.clearTimeout(configTimeout)
    if (generation !== run) return
    if (!settings) { status.value = 'unconfigured'; return }
    const runtime = await loadAMap(settings)
    if (generation !== run) return
    sdk = runtime
    showMap.value = true
    await nextTick()
    const container = mapTarget.value
    if (generation !== run || !container) return
    const mount = () => {
      if (generation !== run || map || !container.clientWidth || !container.clientHeight) return
      layout?.disconnect()
      try {
        const instance = new runtime.Map(container, { viewMode: '2D', zoom: 4, center: initialCenter, resizeEnable: true, scrollWheel: false })
        map = instance
        instance.on('complete', () => {
          if (map !== instance || generation !== run || status.value !== 'loading') return
          window.clearTimeout(renderTimer)
          status.value = 'ready'
          drawMarkers()
          void convertSites()
        })
        instance.on('error', () => { if (map === instance) failMap(run) })
        instance.on('click', event => {
          if (!choosingPoint.value || !editingSite.value) return
          const point = validPoint(event.lnglat?.getLng(), event.lnglat?.getLat())
          if (!point) return
          fillFromMap(point)
        })
      } catch {
        failMap(run)
      }
    }
    renderTimer = window.setTimeout(() => failMap(run), 14_000)
    layout = new ResizeObserver(mount)
    layout.observe(container)
    mount()
  } catch {
    failMap(run)
  } finally {
    window.clearTimeout(configTimeout)
  }
}

function editPosition(site: Site) {
  selectSite(site)
  editingId.value = site.id
  latitude.value = site.coordinateSystem === 'GCJ02' ? site.latitude ?? '' : ''
  longitude.value = site.coordinateSystem === 'GCJ02' ? site.longitude ?? '' : ''
  choosingPoint.value = false
  formError.value = ''
  request.value = undefined
  void nextTick(() => positionInput.value?.focus({ preventScroll: true }))
}

function closeEditor() {
  editingId.value = ''
  choosingPoint.value = false
  formError.value = ''
  request.value = undefined
}

function pickPoint() {
  choosingPoint.value = !choosingPoint.value
  if (choosingPoint.value) {
    if (simulated.value) simulation.value?.fitFocus()
    else mapTarget.value?.scrollIntoView({ block: 'nearest' })
  }
}

function fillFromMap(point: MapPoint) {
  if (!choosingPoint.value || !editingSite.value) return
  longitude.value = point[0].toFixed(6)
  latitude.value = point[1].toFixed(6)
  choosingPoint.value = false
  formError.value = ''
  positionInput.value?.focus({ preventScroll: true })
}

function savePosition(clear = false) {
  const site = editingSite.value
  if (!site || !props.editable || props.saving) return
  const lat = String(latitude.value).trim()
  const lng = String(longitude.value).trim()
  const point = lat && lng ? validPoint(Number(lng), Number(lat)) : undefined
  if (!clear && !point) {
    formError.value = '请输入有效高德坐标，纬度为 −90° 至 90°，经度为 −180° 至 180°。'
    return
  }
  formError.value = ''
  choosingPoint.value = false
  const next: Position = {
    siteId: site.id, coordinateSystem: 'GCJ02', latitude: clear ? null : point![1], longitude: clear ? null : point![0],
  }
  if (site.coordinateSystem === 'GCJ02' && (site.latitude ?? null) === next.latitude && (site.longitude ?? null) === next.longitude) {
    closeEditor()
    return
  }
  request.value = next
  emit('savePosition', next)
}

watch([groups, () => props.selectedId], ([, id], [, previousId]) => {
  drawMarkers()
  if (id !== previousId) {
    if (editingId.value && editingId.value !== id) closeEditor()
    openGroup.value = undefined
    pendingLocate.value = ''
    const site = props.sites.find(item => item.id === id)
    if (site) locateSite(site, true)
  }
}, { flush: 'post' })
watch(() => props.sites, () => {
  const updated = editingSite.value
  const expected = request.value
  if (editingId.value && !updated) closeEditor()
  if (updated && expected && (updated.latitude ?? null) === expected.latitude && (updated.longitude ?? null) === expected.longitude &&
    (!position(updated) || updated.coordinateSystem === expected.coordinateSystem)) {
    closeEditor()
    locateSite(updated)
  }
  void convertSites()
}, { deep: true, flush: 'post' })
watch(() => props.editable, editable => { if (!editable) closeEditor() })
onMounted(initializeMap)
onBeforeUnmount(() => {
  generation++
  configRequest?.abort()
  releaseMap()
})
</script>

<template>
  <section class="asset-map-panel" aria-label="资产地图">
    <div class="asset-map-toolbar">
      <strong>{{ simulated ? '园区仿真地图' : '高德地图' }}</strong>
      <div v-if="status === 'ready' || simulated" class="asset-map-actions">
        <button type="button" class="asset-map-control" @click="fitSites"><Maximize :size="15" aria-hidden="true" />适应范围</button>
        <button v-if="simulated" type="button" class="asset-map-control" @click="initializeMap"><RefreshCw :size="14" aria-hidden="true" />连接高德</button>
      </div>
    </div>
    <div class="asset-map-layout" :data-status="status">
      <div class="asset-map-stage">
        <AssetSchematicMap v-if="simulated" ref="simulation" :sites="sites" :selected-id="selectedId" :picking="choosingPoint"
          @select="emit('select', $event)" @pick="fillFromMap" />
        <div v-else-if="showMap" class="asset-map-viewport">
          <div ref="mapTarget" class="asset-map-canvas" :class="{ 'asset-map-placement': choosingPoint }" aria-label="资产位置地图" role="region" />
          <div v-if="status === 'ready'" class="asset-map-zoom" role="group" aria-label="地图缩放">
            <button type="button" aria-label="放大地图" @click="map?.zoomIn()"><Plus :size="17" aria-hidden="true" /></button>
            <button type="button" aria-label="缩小地图" @click="map?.zoomOut()"><Minus :size="17" aria-hidden="true" /></button>
          </div>
          <p v-if="choosingPoint" class="asset-map-pick-hint" role="status">点击地图填写高德坐标</p>
          <p v-else-if="status === 'loading'" class="asset-map-pick-hint" role="status">正在加载高德地图</p>
        </div>
        <div v-else class="asset-map-availability" role="status">
          <MapPin :size="24" aria-hidden="true" />
          <div>
            <strong>{{ status === 'unconfigured' ? '高德地图尚未配置' : status === 'error' ? '高德地图暂时无法加载' : '正在读取高德地图配置' }}</strong>
            <p v-if="status === 'unconfigured'">地图未配置 · 可手动录入高德坐标</p>
            <p v-else-if="status === 'error'">可重试加载，或通过站点清单继续查看和管理资产。</p>
            <button v-if="status !== 'loading'" type="button" class="asset-map-control" @click="initializeMap">
              <RefreshCw :size="14" aria-hidden="true" />重试
            </button>
          </div>
        </div>
        <div v-if="status === 'ready' || simulated" class="asset-map-caption">
          <div class="asset-map-legend" aria-label="地图图例">
            <span><i></i>站点</span><span><i class="is-attention"></i>有资产需关注</span><span v-if="sites.some(site => site.example)">含示例坐标</span>
          </div>
          <span v-if="simulated">道路与场区为示意，站点按示例坐标投影。</span>
          <span v-else-if="hasConversionFailure" role="status">部分 GPS 坐标暂无法转换。<button type="button" class="asset-map-text-button"
            @click="conversionFailures = new Set(); convertSites()">重试转换</button></span>
        </div>
      </div>
      <aside class="asset-map-directory" aria-label="地图站点清单">
        <header><h3>站点清单</h3><span>{{ sites.length }} 个站点</span></header>
        <ul v-if="sites.length">
          <li v-for="site in sortedSites" :key="site.id">
            <button type="button" class="asset-map-site" :data-asset-map-site="site.id" :aria-pressed="site.id === selectedId"
              @click="site.id === selectedId ? locateSite(site) : selectSite(site)">
              <strong>{{ site.name }}</strong>
              <span>{{ site.assetCount }} 件资产<span v-if="site.attentionCount">，{{ site.attentionCount }} 件需关注</span></span>
              <small>{{ !position(site) ? '未定位' : site.example ? '示例坐标' : site.coordinateSystem === 'GCJ02' ? '高德坐标' : 'GPS 坐标' }}</small>
            </button>
          </li>
        </ul>
        <p v-else>当前范围没有可查看的站点。</p>
        <div v-if="activeGroup" class="asset-map-co-located" role="group" aria-label="同址站点">
          <strong>同址站点</strong>
          <button v-for="site in activeGroup.sites" :key="site.id" type="button" class="asset-map-text-button" @click="selectSite(site); openGroup = undefined">
            {{ site.name }} · {{ site.assetCount }} 件资产
          </button>
        </div>
      </aside>
    </div>
    <div v-if="selected" class="asset-map-selection">
      <MapPin :size="17" aria-hidden="true" />
      <div class="asset-map-selection-detail"><strong>{{ selected.name }}</strong><span>{{ selected.assetCount }} 件资产<span v-if="selected.attentionCount">，{{ selected.attentionCount }} 件需关注</span></span></div>
      <div class="asset-map-actions">
        <a v-if="selectedExternalLocation" :href="selectedExternalLocation" class="asset-map-control" target="_blank" rel="noopener noreferrer">
          <ExternalLink :size="15" aria-hidden="true" />在高德查看
        </a>
        <button v-else-if="(status === 'ready' && mapPosition(selected)) || (simulated && position(selected))" type="button" class="asset-map-control" @click="locateSite(selected)">
          <LocateFixed :size="15" aria-hidden="true" />定位站点
        </button>
        <button v-if="editable" type="button" class="asset-map-control" @click="editPosition(selected)">{{ position(selected) ? '编辑坐标' : '登记坐标' }}</button>
      </div>
    </div>
    <form v-if="editingSite && editable" class="asset-map-position" @submit.prevent="savePosition()">
      <div class="asset-map-position-heading">
        <strong>{{ editingSite.name }} · {{ simulated ? '示例坐标' : '高德坐标（GCJ-02）' }}</strong>
        <button v-if="status === 'ready' || simulated" type="button" class="asset-map-control" :aria-pressed="choosingPoint" @click="pickPoint">
          <Crosshair :size="15" aria-hidden="true" />{{ choosingPoint ? '取消取点' : simulated ? '仿真取点' : '地图取点' }}
        </button>
      </div>
      <p v-if="position(editingSite) && editingSite.coordinateSystem !== 'GCJ02'" class="asset-map-reference">
        现有 GPS（WGS84）坐标 {{ editingSite.longitude }}°，{{ editingSite.latitude }}°。请录入高德坐标后保存。
      </p>
      <div class="asset-map-coordinates">
        <label>纬度<input ref="positionInput" v-model="latitude" type="number" inputmode="decimal" step="any" min="-90" max="90" placeholder="−90 至 90" required /></label>
        <label>经度<input v-model="longitude" type="number" inputmode="decimal" step="any" min="-180" max="180" placeholder="−180 至 180" required /></label>
      </div>
      <p v-if="formError || positionError" class="asset-map-form-error" role="alert">{{ formError || positionError }}</p>
      <div class="asset-map-position-footer">
        <button v-if="position(editingSite)" type="button" class="asset-map-control" :disabled="saving" @click="savePosition(true)">移除坐标</button>
        <button type="button" class="asset-map-control" @click="closeEditor">取消</button>
        <button type="submit" class="asset-map-control asset-map-save" :disabled="saving">{{ saving ? '保存中' : '保存坐标' }}</button>
      </div>
    </form>
  </section>
</template>
