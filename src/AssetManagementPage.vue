<script setup lang="ts">
import { sourceBadge } from './readingEvidence'
import SearchHit from './SearchHit.vue'
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import { ArrowRight, ArrowUpRight, Download, Plus, Search, Sun, X } from 'lucide-vue-next'
import AssetLedgerSummary from './AssetLedgerSummary.vue'
import AssetMap from './AssetMap.vue'
import AssetSiteWeather from './AssetSiteWeather.vue'
import OpsDialog from './OpsDialog.vue'
import SiteSolarForecast from './SiteSolarForecast.vue'
import { renewablesDemoPlant, renewablesDemoSiteId } from './renewablesDemo'
import { assetCategories, assetScenario, assetScenarios, assetStatuses, assetWarranty, demoAssetDirectory, loadAssets, projectAssetCategory, saveDemoAsset, saveDemoAssetPosition,
  writeAsset, writeAssetPosition, type Asset, type AssetDirectory, type AssetInput, type AssetMapSite, type AssetSite, type SitePositionInput } from './assetManagement'
import { customerError } from './customerAccess'
import { downloadReportCsv } from './energy'
import { isReadable, monitorDevices } from './deviceGroups'
import { siteDateTime } from './energyCalendar'
import type { Point, Telemetry } from './model'
import { canOpen, canReadTelemetry } from './permissions'
import { pointNumber } from './pointDisplay'
import { isPlainClick, navigateTo, returnHref, returnToRoute, routeHref, updateRouteQuery, useMonitorQuery } from './navigation'
import { session } from './session'
import { liveStationName } from './projectProfile'
import { currentInventory, currentStation, parkSite } from './siteInventory'
import { hasCurrentStationAccess } from './siteScope'
import { inventoryBridgeUrl, useInventoryBridge } from './useInventoryBridge'
import './business-page.css'
import './asset-management.css'

const props = defineProps<{ points: Point[]; telemetryError?: boolean }>()
const telemetry = inject<Ref<Telemetry | undefined>>('receivedTelemetry')
const query = useMonitorQuery('asset-management')
const { frame, bridgeKey, snapshot, enabled: bridgeEnabled, request } = useInventoryBridge()
const demo = computed(() => session.value?.mode === 'demo')
const editable = computed(() => demo.value || (session.value?.user?.administrator === true && hasCurrentStationAccess()))
const live = ref<AssetDirectory>()
const local = computed(() => demo.value ? demoAssetDirectory() : undefined)
const source = computed(() => demo.value ? local.value : hasCurrentStationAccess() ? live.value : undefined)
const archive = computed(() => currentInventory(demo.value, snapshot.value, demo.value ? props.points : []))
const sites = computed<AssetSite[]>(() => {
  if (!demo.value) return hasCurrentStationAccess() && live.value ? [
    { id: currentStation, name: liveStationName, areas: live.value.areas, devices: live.value.devices },
  ] : []
  return archive.value.sites.map(site => ({
    id: site.id, name: site.name, areas: site.areas,
    devices: site.devices.map(device => ({
      id: device.telemetryDeviceCode ?? device.id.replace(/^@/, ''), name: device.name, areaId: device.areaId,
    })),
  }))
})
const siteIndex = computed(() => new Map(sites.value.map(site => [site.id, site])))
const assets = computed(() => (source.value?.assets ?? []).filter(asset => demo.value || siteIndex.value.has(asset.siteId)))
const categories = computed(() => [...new Set([...assetCategories, ...assets.value.map(asset => asset.category)])].filter(projectAssetCategory))
const categoryGroups = computed(() => Object.entries(assetScenarios).map(([id, name]) =>
  ({ id, name, categories: categories.value.filter(category => assetScenario(category) === id) })).filter(group => group.categories.length))
const availableSites = computed(() => {
  if (!demo.value) return sites.value
  return [...sites.value, ...[...new Set(assets.value.map(asset => asset.siteId))].filter(id => !siteIndex.value.has(id))
    .map(id => ({ id, name: `未同步 · ${id}`, areas: [], devices: [] }))]
})
const loading = ref(false)
const pageError = ref('')
const feedback = ref('')
const saving = ref(false)
const positionError = ref('')
const controller = new AbortController()

const workspace = ref<HTMLElement>()
const tabList = ref<HTMLElement>()
const solarEntry = ref<HTMLElement>()
let ledgerOrigin: { href: string; scrollTop: number; trigger: HTMLElement } | undefined
const tab = computed<'ledger' | 'map'>(() => query.value.get('tab') === 'map' ? 'map' : 'ledger')
const filterSites = computed(() => tab.value === 'map' ? sites.value : availableSites.value)
const selectedSite = computed(() => filterSites.value.find(site => site.id === query.value.get('site'))?.id ?? '')
const keyword = computed({
  get: () => query.value.get('q') ?? '',
  set: value => updateRouteQuery({ q: value || null }, { replace: true }),
})
const classification = computed({
  get: () => query.value.has('scenario') ? 'scene:' + query.value.get('scenario') : query.value.get('category') ?? '',
  set: value => updateRouteQuery({ scenario: value.startsWith('scene:') ? value.slice(6) : null,
    category: !value.startsWith('scene:') && value ? value : null }, { replace: true }),
})
const status = computed({
  get: () => query.value.get('status') ?? '',
  set: value => updateRouteQuery({ status: value || null }, { replace: true }),
})
const checks = [
  { id: 'linked', label: '已关联', test: (asset: Asset) => !!asset.deviceId },
  { id: 'unlinked', label: '未关联', test: (asset: Asset) => !asset.deviceId },
  { id: 'warranty', label: '质保临期或过期', test: (asset: Asset) => !!assetWarranty(asset) },
  { id: 'unassigned', label: '无责任人', test: (asset: Asset) => !asset.owner },
]
type Filter = 'site' | 'category' | 'owner' | 'status' | 'check'
const check = computed(() => checks.find(item => item.id === query.value.get('check')))
const owner = computed(() => query.value.get('owner'))
const hasFilters = computed(() => !!(keyword.value || classification.value || status.value ||
  selectedSite.value || owner.value !== null || check.value))
function filterValue(key: Filter) {
  if (key === 'site') return selectedSite.value || null
  return query.value.get(key)
}
function applyFilter(key: Filter, value: string | null) {
  if (key === 'site') selectSite(value ?? '')
  else if (key === 'category') classification.value = value ?? ''
  else updateRouteQuery({ [key]: value })
}
function clearFilters() {
  updateRouteQuery({ site: null, q: null, category: null, scenario: null, status: null, owner: null, check: null, focus: null })
}
function rowsExcept(omit?: Filter) {
  const term = keyword.value.trim().toLowerCase()
  const choice = classification.value
  return assets.value.filter(asset => (omit === 'category' || !choice || choice === asset.category || choice === 'scene:' + assetScenario(asset.category)) &&
    (omit === 'site' || !selectedSite.value || asset.siteId === selectedSite.value) &&
    (omit === 'owner' || owner.value === null || asset.owner === owner.value) &&
    (omit === 'check' || !check.value || check.value.test(asset)) &&
    (omit === 'status' || !status.value || asset.status === status.value) &&
    (!term || [asset.code, asset.name, asset.owner, siteName(asset.siteId), deviceName(asset)].some(value => value.toLowerCase().includes(term))))
}
const matched = computed(() => rowsExcept('site'))
const filtered = computed(() => rowsExcept())
const mapSites = computed<AssetMapSite[]>(() => sites.value.map(site => {
  const position = source.value?.positions.find(item => item.siteId === site.id)
  const rows = matched.value.filter(asset => asset.siteId === site.id)
  return { id: site.id, name: site.name, latitude: position?.latitude, longitude: position?.longitude,
    coordinateSystem: position ? position.coordinateSystem ?? 'WGS84' : undefined,
    example: demo.value, assetCount: rows.length, attentionCount: rows.filter(asset => asset.status === 'maintenance' || assetWarranty(asset)).length }
}))
const selectedMapSite = computed(() => mapSites.value.find(site => site.id === selectedSite.value))
const selectedLocationRevision = computed(() => source.value?.positions.find(item => item.siteId === selectedSite.value)?.revision)
const solarSites = computed(() => new Set(assets.value.filter(asset =>
  asset.status !== 'retired' && assetScenario(asset.category) === 'solar').map(asset => asset.siteId)))
const forecastSites = computed(() => {
  const visibleSites = new Set(filtered.value.map(asset => asset.siteId))
  if (selectedSite.value) visibleSites.add(selectedSite.value)
  return sites.value.filter(site => visibleSites.has(site.id) && solarSites.value.has(site.id))
})
const focusedSolarSite = computed(() => tab.value === 'map' && query.value.get('focus') === 'solar' &&
  solarSites.value.has(selectedSite.value) ? selectedSite.value : '')

watch(focusedSolarSite, async site => {
  if (!site) return
  await nextTick()
  if (site !== focusedSolarSite.value) return
  const summary = solarEntry.value?.querySelector('summary')
  summary?.focus({ preventScroll: true })
  summary?.scrollIntoView({ block: 'nearest' })
}, { flush: 'post' })

watch(tab, async value => {
  const origin = ledgerOrigin
  if (value !== 'ledger' || origin?.href !== routeHref('asset-management', query.value)) return
  await nextTick()
  if (tab.value !== 'ledger') return
  if (workspace.value) workspace.value.scrollTop = origin.scrollTop
  const target = origin.trigger.isConnected ? origin.trigger : tabList.value?.querySelector<HTMLButtonElement>('#asset-tab-ledger')
  target?.focus({ preventScroll: true })
}, { flush: 'post' })

const dialogMode = ref<'view' | 'edit' | 'create'>()
const selectedAsset = ref<Asset>()
const formError = ref('')
const blank = (): AssetInput => ({ code: '', name: '', category: assetCategories[0], siteId: '',
  areaId: null, deviceId: null, owner: '', commissionedOn: null, warrantyUntil: null, status: 'active', notes: '' })
const draft = ref<AssetInput>(blank())
const draftSite = computed(() => siteIndex.value.get(draft.value.siteId))
const draftAreas = computed(() => [
  ...draftSite.value?.areas ?? [],
  ...(draft.value.areaId && !draftSite.value?.areas.some(area => area.id === draft.value.areaId)
    ? [{ id: draft.value.areaId, name: `未同步 · ${draft.value.areaId}` }] : []),
])
const draftDevices = computed(() => [
  ...draftSite.value?.devices.filter(device => !draft.value.areaId || device.areaId === draft.value.areaId) ?? [],
  ...(draft.value.deviceId && !draftSite.value?.devices.some(device => device.id === draft.value.deviceId)
    ? [{ id: draft.value.deviceId, name: `未同步 · ${draft.value.deviceId}`, areaId: draft.value.areaId ?? '' }] : []),
])
function deviceHref(asset: Asset) {
  if (!canOpen('sites') || !asset.deviceId || !siteIndex.value.get(asset.siteId)?.devices.some(device => device.id === asset.deviceId)) return ''
  const saved = archive.value.sites.find(site => site.id === asset.siteId)?.devices.find(device =>
    device.telemetryDeviceCode === asset.deviceId || device.id.replace(/^@/, '') === asset.deviceId)
  return routeHref('sites', { site: asset.siteId, device: saved?.id ?? '@' + asset.deviceId })
}

function siteName(id: string) { return siteIndex.value.get(id)?.name ?? `未同步 · ${id}` }
function areaName(asset: Asset) {
  return asset.areaId ? siteIndex.value.get(asset.siteId)?.areas.find(area => area.id === asset.areaId)?.name ?? `未同步 · ${asset.areaId}` : '—'
}
function deviceName(asset: Asset) {
  return asset.deviceId ? siteIndex.value.get(asset.siteId)?.devices.find(device => device.id === asset.deviceId)?.name ?? `未同步 · ${asset.deviceId}` : '未关联'
}

const stale = computed(() => !!props.telemetryError || telemetry?.value?.scenario === 'offline' ||
  telemetry?.value?.delivery?.connected === false)
const readingSource = computed(() => telemetry?.value?.delivery?.mode === 'ingest' ? '设备上报' :
  telemetry?.value?.delivery ? '网关生成' : '本地推算')
const associations = computed(() => {
  const devices = new Map(monitorDevices(canReadTelemetry() ? props.points : [], stale.value).map(item => [item.code, item]))
  const localSite = demo.value ? parkSite : currentStation
  // Only an explicit binding in the current station may resolve into live points.
  const bound = new Set(demo.value
    ? archive.value.sites.find(site => site.id === localSite)?.devices.map(device => device.telemetryDeviceCode)
    : live.value?.devices.map(device => device.id))
  return new Map(assets.value.flatMap(asset => {
    if (!asset.deviceId || asset.siteId !== localSite || !bound.has(asset.deviceId)) return []
    const device = devices.get(asset.deviceId)
    if (!device) return []
    const valid = stale.value ? [] : device.points.filter(isReadable)
    const href = canOpen('device') ? routeHref('device', { device: device.code }) : undefined
    return [[asset.id, { ...device, valid, href }]] as const
  }))
})
const selectedDevice = computed(() => selectedAsset.value && associations.value.get(selectedAsset.value.id))
function pointText(point?: Point) {
  if (stale.value || !isReadable(point)) return '—'
  if (point.id.endsWith('.s')) return point.value === 1 ? '合位' : point.value === 0 ? '分位' : '—'
  return pointNumber(point.id, point.value) + ' ' + point.unit
}

async function load() {
  if (demo.value || !hasCurrentStationAccess() || loading.value) return
  loading.value = true
  pageError.value = ''
  try { live.value = await loadAssets(controller.signal) }
  catch (cause) { if (!controller.signal.aborted) pageError.value = customerError(cause) }
  finally { loading.value = false }
}

function selectTab(value: 'ledger' | 'map', focus = false) {
  if (value === tab.value) return
  const back = value === 'ledger' && returnHref(window.history.state?.huinengReturnTo, 'asset-management')
  if (back) {
    returnToRoute(back)
    return
  }
  updateRouteQuery({ tab: value === 'map' ? 'map' : null, focus: null })
  if (focus) void nextTick(() => tabList.value?.querySelector<HTMLButtonElement>(`#asset-tab-${value}`)?.focus())
}

function tabKeys(event: KeyboardEvent) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  selectTab(event.key === 'Home' ? 'ledger' : event.key === 'End' || tab.value === 'ledger' ? 'map' : 'ledger', true)
}

function selectSite(id: string) {
  if (id === selectedSite.value) return
  positionError.value = ''
  updateRouteQuery({ site: id || null, focus: null })
}

function open(mode: NonNullable<typeof dialogMode.value>, asset?: Asset) {
  selectedAsset.value = asset
  draft.value = asset ? { code: asset.code, name: asset.name, category: asset.category, siteId: asset.siteId,
    areaId: asset.areaId, deviceId: asset.deviceId, owner: asset.owner, commissionedOn: asset.commissionedOn,
    warrantyUntil: asset.warrantyUntil, status: asset.status, notes: asset.notes }
    : { ...blank(), siteId: sites.value.find(site => site.id === selectedSite.value)?.id ?? sites.value[0]?.id ?? '' }
  dialogMode.value = mode
  formError.value = ''
  feedback.value = ''
}

watch([() => query.value.get('asset'), assets, selectedSite], ([id, available, site]) => {
  if (!id || selectedAsset.value?.id === id) return
  const linked = available.find(asset => asset.id === id && (!site || asset.siteId === site))
  if (linked) open('view', linked)
}, { immediate: true })

function closeRecord() {
  dialogMode.value = undefined
  if (query.value.get('asset')) updateRouteQuery({ asset: null })
}

function changeSite() {
  draft.value.areaId = null
  draft.value.deviceId = null
}

function changeArea() {
  const areaId = draft.value.areaId
  if (areaId && draftSite.value?.devices.some(device => device.id === draft.value.deviceId && device.areaId !== areaId)) draft.value.deviceId = null
}

function changeDevice() {
  const linked = draftSite.value?.devices.find(device => device.id === draft.value.deviceId)
  if (linked) draft.value.areaId = linked.areaId
}

async function submit() {
  if (!editable.value || saving.value || (dialogMode.value !== 'create' && dialogMode.value !== 'edit')) return
  const row = draft.value
  const fields: AssetInput = { ...row, code: row.code.trim(), name: row.name.trim(), owner: row.owner.trim(), notes: row.notes.trim(),
    commissionedOn: row.commissionedOn || null, warrantyUntil: row.warrantyUntil || null }
  if (!fields.code || !fields.name) { formError.value = '请输入资产编号和名称。'; return }
  saving.value = true
  formError.value = ''
  try {
    const previous = dialogMode.value === 'edit' ? selectedAsset.value : undefined
    const result = demo.value ? saveDemoAsset(fields, previous) : await writeAsset(fields, previous)
    if (live.value && !demo.value) live.value.assets = previous
      ? live.value.assets.map(asset => asset.id === result.id ? result : asset)
      : [...live.value.assets, result]
    dialogMode.value = undefined
    feedback.value = previous ? '资产已更新。' : '资产已登记。'
  } catch (cause) { formError.value = customerError(cause) }
  finally { saving.value = false }
}

async function reloadDraft() {
  const id = selectedAsset.value?.id
  if (!id) return
  await load()
  if (pageError.value) { formError.value = pageError.value; return }
  const latest = assets.value.find(item => item.id === id)
  if (latest) open('edit', latest)
  else formError.value = '该资产已不在当前范围。'
}

async function savePosition(location: SitePositionInput) {
  if (!editable.value || saving.value || !siteIndex.value.has(location.siteId)) return
  saving.value = true
  positionError.value = ''
  try {
    const previous = source.value?.positions.find(item => item.siteId === location.siteId)
    const input = { ...location, revision: previous?.revision ?? 0 }
    const result = demo.value ? saveDemoAssetPosition(input, siteName(location.siteId)) : await writeAssetPosition(input)
    if (live.value && !demo.value) live.value.positions = [...live.value.positions.filter(site => site.siteId !== result.siteId), result]
    feedback.value = '站点位置已更新。'
  } catch (cause) { positionError.value = customerError(cause) }
  finally { saving.value = false }
}

function mapHref(siteId: string, solar = false) {
  const params = new URLSearchParams(query.value)
  params.set('tab', 'map')
  params.set('site', siteId)
  if (solar) params.set('focus', 'solar')
  else params.delete('focus')
  return routeHref('asset-management', params)
}

function openMap(event: MouseEvent, siteId: string, solar = false) {
  if (!isPlainClick(event)) return
  event.preventDefault()
  const href = routeHref('asset-management', query.value)
  ledgerOrigin = { href, scrollTop: workspace.value?.scrollTop ?? 0, trigger: event.currentTarget as HTMLElement }
  dialogMode.value = undefined
  navigateTo(mapHref(siteId, solar), { returnTo: href })
  if (!solar) void nextTick(() => tabList.value?.querySelector<HTMLButtonElement>('#asset-tab-map')?.focus({ preventScroll: true }))
}

function openSiteLedger() {
  updateRouteQuery({ tab: null, focus: null }, { replace: !window.history.state?.huinengReturnTo })
}

function exportAssets() {
  if (!filtered.value.length) return
  downloadReportCsv([
    ['资产编号', '资产名称', '类别', '站点', '区域', '关联设备', '责任人', '投运日期', '质保到期', '状态', '备注'],
    ...filtered.value.map(asset => [asset.code, asset.name, asset.category, siteName(asset.siteId), areaName(asset), deviceName(asset),
      asset.owner, asset.commissionedOn, asset.warrantyUntil, assetStatuses[asset.status], asset.notes]),
  ], '资产台账.csv')
}

onMounted(load)
onBeforeUnmount(() => controller.abort())
</script>

<template>
  <main ref="workspace" class="business-page asset-workspace" aria-labelledby="asset-workspace-title">
    <header class="asset-workspace-heading">
      <h1 id="asset-workspace-title">资产管理</h1>
      <button v-if="editable" type="button" class="button primary" :disabled="loading || !sites.length" @click="open('create')">
        <Plus :size="16" :stroke-width="1.5" aria-hidden="true" />登记资产
      </button>
    </header>
    <iframe v-if="bridgeEnabled" :key="bridgeKey" ref="frame" hidden tabindex="-1" aria-hidden="true" title="资产站点目录同步"
      :src="inventoryBridgeUrl" sandbox="allow-scripts allow-same-origin" referrerpolicy="no-referrer" @load="request" />
    <section class="business-surface asset-workspace-surface" aria-label="资产工作区">
      <div class="asset-workspace-navigation">
        <div ref="tabList" class="asset-workspace-tabs" role="tablist" aria-label="资产视图" @keydown="tabKeys">
          <button id="asset-tab-ledger" type="button" role="tab" aria-controls="asset-panel-ledger" :aria-selected="tab === 'ledger'" :tabindex="tab === 'ledger' ? 0 : -1" @click="selectTab('ledger')">资产台账</button>
          <button id="asset-tab-map" type="button" role="tab" aria-controls="asset-panel-map" :aria-selected="tab === 'map'" :tabindex="tab === 'map' ? 0 : -1" @click="selectTab('map')">资产地图</button>
        </div>
        <p v-if="demo" class="asset-workspace-mode"><strong>本机台账</strong> 当前浏览器保存</p>
        <p v-else-if="!editable" class="asset-workspace-mode">只读</p>
      </div>

      <AssetLedgerSummary v-if="tab === 'ledger' && assets.length" :count="assets.length"
        :rows-except="rowsExcept" :value="filterValue" :site-name="siteName" :checks="checks" @filter="applyFilter" />
      <div class="asset-workspace-filters" role="search" aria-label="筛选资产">
        <label class="asset-workspace-search"><Search :size="15" :stroke-width="1.5" aria-hidden="true" />
          <input v-model="keyword" type="search" aria-label="搜索资产" placeholder="编号、名称或责任人" />
        </label>
        <select aria-label="按站点筛选资产" :value="selectedSite" @change="selectSite(($event.target as HTMLSelectElement).value)">
          <option value="">全部站点</option><option v-for="site in filterSites" :key="site.id" :value="site.id">{{ site.name }}</option>
        </select>
        <select v-model="classification" aria-label="按场景或类别筛选资产">
          <option value="">全部场景</option>
          <optgroup label="按场景"><option v-for="group in categoryGroups" :key="group.id" :value="'scene:' + group.id">{{ group.name }}</option></optgroup>
          <optgroup v-for="group in categoryGroups" :key="group.id" :label="group.name + '类别'">
            <option v-for="item in group.categories" :key="item">{{ item }}</option>
          </optgroup>
        </select>
        <select v-model="status" aria-label="按状态筛选资产">
          <option value="">全部状态</option><option v-for="(name, value) in assetStatuses" :key="value" :value="value">{{ name }}</option>
        </select>
        <button v-if="owner !== null" class="asset-workspace-link asset-tag" type="button" @click="applyFilter('owner', null)">
          {{ owner || '未指定' }}<X :size="14" aria-label="清除责任人" />
        </button>
        <button v-if="check" class="asset-workspace-link asset-tag" type="button" @click="applyFilter('check', null)">
          {{ check.label }}<X :size="14" aria-label="清除条件" />
        </button>
        <button v-if="hasFilters" class="asset-workspace-link" type="button" @click="clearFilters">重置筛选</button>
        <span class="asset-workspace-count">{{ filtered.length }} 项资产</span>
        <button v-if="tab === 'ledger'" type="button" class="button outline" :disabled="!filtered.length" @click="exportAssets">
          <Download :size="15" :stroke-width="1.5" aria-hidden="true" />导出 CSV
        </button>
        <button v-else-if="selectedMapSite" type="button" class="button outline" @click="openSiteLedger">查看站点台账<ArrowRight :size="14" aria-hidden="true" /></button>
      </div>

      <p v-if="pageError" class="asset-workspace-message is-error" role="alert">{{ pageError }} <button type="button" class="asset-workspace-link" @click="load">重新加载</button></p>
      <p v-else-if="feedback" class="asset-workspace-message" role="status">{{ feedback }}</p>
      <p v-if="loading && !source" class="asset-workspace-message" role="status">正在读取资产台账…</p>

      <div v-show="tab === 'ledger'" id="asset-panel-ledger" role="tabpanel" aria-labelledby="asset-tab-ledger">
        <nav v-if="forecastSites.length" class="asset-solar-sites" aria-label="光伏预报">
          <span><Sun :size="15" aria-hidden="true" />光伏预报</span>
          <a v-for="site in forecastSites" :key="site.id" class="detail-link" :href="mapHref(site.id, true)" @click="openMap($event, site.id, true)">
            {{ site.name }}<ArrowRight :size="13" aria-hidden="true" />
          </a>
        </nav>
        <div v-if="filtered.length" class="asset-workspace-scroll" role="region" aria-label="资产台账列表" tabindex="0">
          <table class="asset-register-table">
            <thead><tr><th scope="col">资产名称 / 编号</th><th scope="col">位置 / 关联设备</th><th scope="col">责任人</th><th scope="col">状态 / 质保</th><th scope="col">操作</th></tr></thead>
            <tbody>
              <tr v-for="asset in filtered" :key="asset.id" :data-asset-id="asset.id">
                <td><strong><SearchHit :text="asset.name" :query="keyword" /></strong><small><SearchHit :text="asset.code" :query="keyword" /> · {{ asset.category }}</small></td>
                <td><span><SearchHit :text="siteName(asset.siteId)" :query="keyword" /><template v-if="asset.areaId"> / {{ areaName(asset) }}</template></span>
                  <small v-if="associations.has(asset.id)" class="asset-reading">
                    <component :is="associations.get(asset.id)?.href ? 'a' : 'span'" :href="associations.get(asset.id)?.href">
                      <span><SearchHit :text="deviceName(asset)" :query="keyword" /></span><ArrowUpRight v-if="associations.get(asset.id)?.href" :size="12" />
                    </component>
                    <span v-if="!associations.get(asset.id)?.valid.length">采集不可用</span>
                    <span v-else-if="associations.get(asset.id)?.alarms.length" class="asset-workspace-attention">越限 {{ associations.get(asset.id)?.alarms.length }} 点</span>
                    <span v-else><template v-if="sourceBadge(readingSource)">{{ readingSource }} · </template>{{ associations.get(asset.id)?.valid.length }} 点有效</span>
                  </small>
                  <small v-else><span><SearchHit :text="deviceName(asset)" :query="keyword" /></span></small>
                </td>
                <td><span class="asset-mobile-label">责任人</span><SearchHit :text="asset.owner || '—'" :query="keyword" /></td>
                <td><span class="asset-workspace-state" :data-state="asset.status">{{ assetStatuses[asset.status] }}</span>
                  <small v-if="assetWarranty(asset)" class="asset-workspace-attention">{{ assetWarranty(asset) }}</small>
                  <small v-else-if="asset.warrantyUntil">{{ asset.warrantyUntil }}</small>
                </td>
                <td><div class="asset-workspace-actions"><button type="button" class="asset-workspace-link" @click="open('view', asset)">详情 <ArrowRight :size="12" aria-hidden="true" /></button>
                  <button v-if="editable" type="button" class="asset-workspace-link" @click="open('edit', asset)">编辑</button></div></td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else-if="!pageError && !loading" class="asset-workspace-message" role="status">{{ assets.length ? '没有符合筛选条件的资产。' : '当前范围还没有资产档案。' }}</p>
      </div>

      <div v-show="tab === 'map'" id="asset-panel-map" role="tabpanel" aria-labelledby="asset-tab-map">
        <AssetSiteWeather v-if="tab === 'map' && selectedMapSite" :site-id="selectedMapSite.id" :demo="demo" :location-revision="selectedLocationRevision" />
        <div v-if="tab === 'map' && selectedMapSite && solarSites.has(selectedMapSite.id)" ref="solarEntry">
          <SiteSolarForecast :key="selectedMapSite.id" :site="selectedMapSite" :demo="demo" :initially-open="!!focusedSolarSite"
            :plant="demo && selectedMapSite.id === renewablesDemoSiteId ? renewablesDemoPlant : undefined" />
        </div>
        <AssetMap v-if="tab === 'map' && mapSites.length" :sites="mapSites" :selected-id="selectedSite || undefined" :demo="demo" :editable="editable"
          :saving="saving" :position-error="positionError" @select="selectSite" @save-position="savePosition" />
        <div v-if="positionError && !demo" class="asset-workspace-message"><button type="button" class="asset-workspace-link" @click="load">重新读取站点位置</button></div>
        <p v-if="!mapSites.length && !pageError && !loading" class="asset-workspace-message" role="status">当前范围没有可在地图中查看的站点。</p>
      </div>
    </section>

    <OpsDialog v-if="dialogMode" :key="dialogMode" :title="dialogMode === 'view' ? '资产详情' : dialogMode === 'edit' ? '编辑资产' : '登记资产'"
      :subtitle="selectedAsset ? selectedAsset.code + ' · ' + selectedAsset.name : undefined" v-slot="{ close: dismissDialog }" @close="closeRecord">
      <template v-if="dialogMode === 'view' && selectedAsset">
        <dl class="ops-grid asset-record-details">
          <div><dt>资产类别</dt><dd>{{ selectedAsset.category }}</dd></div>
          <div><dt>状态</dt><dd><span class="asset-workspace-state" :data-state="selectedAsset.status">{{ assetStatuses[selectedAsset.status] }}</span></dd></div>
          <div><dt>站点</dt><dd>{{ siteName(selectedAsset.siteId) }}</dd></div>
          <div><dt>区域</dt><dd>{{ areaName(selectedAsset) }}</dd></div>
          <div><dt>关联设备</dt><dd><a v-if="deviceHref(selectedAsset)" class="detail-link" :href="deviceHref(selectedAsset)">{{ deviceName(selectedAsset) }}</a><span v-else>{{ deviceName(selectedAsset) }}</span></dd></div>
          <div><dt>责任人</dt><dd>{{ selectedAsset.owner || '—' }}</dd></div>
          <div><dt>投运日期</dt><dd>{{ selectedAsset.commissionedOn || '—' }}</dd></div>
          <div><dt>质保到期</dt><dd>{{ selectedAsset.warrantyUntil || '—' }}</dd></div>
          <div v-if="selectedAsset.notes" class="ops-full"><dt>备注</dt><dd>{{ selectedAsset.notes }}</dd></div>
        </dl>
        <section v-if="selectedDevice" class="asset-device" aria-label="已关联设备读数">
          <header>
            <strong>{{ selectedDevice.name }}</strong>
            <span>{{ readingSource }} · {{ selectedDevice.valid.length }} / {{ selectedDevice.points.length }} 点有效</span>
            <a v-if="selectedDevice.href" class="asset-workspace-link" :href="selectedDevice.href">设备详情<ArrowUpRight :size="13" /></a>
          </header>
          <dl class="ops-grid">
            <div v-for="point in [selectedDevice.power,selectedDevice.current,selectedDevice.voltage,selectedDevice.switchPoint].filter(Boolean)" :key="point!.id">
              <dt>{{ point!.name }}</dt><dd :class="{ 'asset-alert': !stale && point!.quality === 'alarm' }">{{ pointText(point) }}</dd>
            </div>
          </dl>
          <p v-if="selectedDevice.lastValid">最近采样 {{ siteDateTime(selectedDevice.lastValid, true) }}</p>
          <p v-if="selectedDevice.alarms.length" class="asset-alert">越限 · {{ selectedDevice.alarms.map(point => point.name).join('、') }}</p>
        </section>
        <div class="ops-form-actions asset-record-footer">
          <button v-if="siteIndex.has(selectedAsset.siteId)" type="button" class="ops-button" @click="openMap($event, selectedAsset.siteId)">在地图查看站点<ArrowRight :size="14" aria-hidden="true" /></button>
          <button v-if="editable" type="button" class="ops-button ops-primary" @click="open('edit', selectedAsset)">编辑资产</button>
        </div>
      </template>
      <form v-else class="ops-form asset-record-form" @submit.prevent="submit">
        <label class="ops-field"><span>资产编号</span><input v-model="draft.code" required maxlength="64" autocomplete="off" /></label>
        <label class="ops-field"><span>资产名称</span><input v-model="draft.name" required maxlength="96" autocomplete="off" /></label>
        <label class="ops-field"><span>类别</span><select v-model="draft.category" aria-label="资产类别"><option v-for="item in categories" :key="item">{{ item }}</option></select></label>
        <label class="ops-field"><span>状态</span><select v-model="draft.status" aria-label="资产状态"><option v-for="(name, value) in assetStatuses" :key="value" :value="value">{{ name }}</option></select></label>
        <label class="ops-field"><span>站点</span><select v-model="draft.siteId" aria-label="资产站点" required @change="changeSite"><option v-for="site in availableSites" :key="site.id" :value="site.id">{{ site.name }}</option></select></label>
        <label class="ops-field"><span>区域</span><select v-model="draft.areaId" aria-label="资产区域" @change="changeArea"><option :value="null">未分配区域</option><option v-for="area in draftAreas" :key="area.id" :value="area.id">{{ area.name }}</option></select></label>
        <label class="ops-field"><span>关联设备</span><select v-model="draft.deviceId" aria-label="关联设备" @change="changeDevice"><option :value="null">未关联</option><option v-for="device in draftDevices" :key="device.id" :value="device.id">{{ device.name }} · {{ device.id }}</option></select></label>
        <label class="ops-field"><span>责任人</span><input v-model="draft.owner" maxlength="48" /></label>
        <label class="ops-field"><span>投运日期</span><input v-model="draft.commissionedOn" type="date" /></label>
        <label class="ops-field"><span>质保到期</span><input v-model="draft.warrantyUntil" type="date" /></label>
        <label class="ops-field ops-full"><span>备注</span><textarea v-model="draft.notes" rows="2" maxlength="1000" /></label>
        <p v-if="formError" class="ops-error ops-full" role="alert">{{ formError }}</p>
        <div class="ops-form-actions ops-full">
          <button v-if="formError && selectedAsset" type="button" class="ops-button asset-reload-button" :disabled="loading || saving" @click="reloadDraft">载入最新版本</button>
          <button class="ops-button" type="button" :disabled="saving" @click="dismissDialog">取消</button>
          <button class="ops-button ops-primary" type="submit" :disabled="saving">{{ saving ? '正在保存…' : '保存资产' }}</button>
        </div>
      </form>
    </OpsDialog>
  </main>
</template>
