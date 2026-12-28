<script setup lang="ts">
import { vRowSelection } from './rowSelection'
import SearchHit from './SearchHit.vue'
import './business-page.css'
import './site-inventory.css'
import { computed, nextTick, ref } from 'vue'
import { Building2, MapPin, Search } from 'lucide-vue-next'
import AssetSiteWeather from './AssetSiteWeather.vue'
import { demoSiteScope, demoSnapshot } from './customerDemo'
import { deviceCode } from './deviceData'
import type { Point } from './model'
import { followLink, routeHref, updateRouteQuery, useMonitorQuery } from './navigation'
import { canOpen } from './permissions'
import { isEnergyProject } from './projectProfile'
import { powerQualityModels } from './powerQuality'
import { session } from './session'
import { currentInventory, currentStation, modelById, parkSite } from './siteInventory'
import { hasCurrentStationAccess } from './siteScope'
import { formatTime, formatValue } from './useWorkbench'
import { inventoryBridgeUrl, useInventoryBridge } from './useInventoryBridge'

const props = defineProps<{ points: Point[]; timestamp?: number; telemetryError: boolean }>()
const areaLabel = isEnergyProject ? '设备区域' : '配电房或区域'
const { frame, bridgeKey, snapshot, state, enabled, request, retry } = useInventoryBridge()
const query = useMonitorQuery('sites')
const directorySearch = ref('')
const detailHeading = ref<HTMLElement>()
const demo = computed(() => session.value?.mode === 'demo')
const previewId = computed(() => demo.value ? query.value.get('demoAccount') : null)
const preview = computed(() => previewId.value !== null)
const previewAccount = computed(() => previewId.value === null ? undefined : demoSnapshot().accounts.find(account => account.id === previewId.value))
const scope = computed(() => {
  if (previewId.value === null) return hasCurrentStationAccess() ? null : []
  const result = demoSiteScope(previewId.value)
  return result === undefined ? [] : result
})
const syncDirectory = computed(() => enabled.value && (scope.value === null || scope.value.length > 0))
const directory = computed(() => {
  const permitted = scope.value
  if (permitted?.length === 0) return { projects: [], sites: [] }
  const points = permitted === null || permitted.includes(parkSite) ? props.points : []
  const inventory = currentInventory(demo.value, snapshot.value, points)
  if (permitted === null) return inventory
  const sites = inventory.sites.filter(site => permitted.includes(site.id))
  return { sites, projects: inventory.projects.filter(project => sites.some(site => site.projectId === project.id)) }
})
const projectFilter = computed(() => directory.value.projects.find(project => project.id === query.value.get('project'))?.id ?? '')
const projectSites = computed(() => projectFilter.value
  ? directory.value.sites.filter(site => site.projectId === projectFilter.value) : directory.value.sites)
const requestedSite = computed(() => query.value.get('site'))
const active = computed(() => requestedSite.value === null ? projectSites.value[0]
  : projectSites.value.find(site => site.id === requestedSite.value))
const liveSite = computed(() => active.value?.id === (demo.value ? parkSite : currentStation))
const project = computed(() => directory.value.projects.find(row => row.id === active.value?.projectId))
const noSiteReason = computed(() => {
  if (scope.value?.length === 0) return preview.value ? '该本机账号没有可访问的站点。' : '本站尚未分配给当前账号。请联系本站管理员。'
  if (syncDirectory.value && state.value === 'loading') return '正在查找可访问的站点。'
  if (syncDirectory.value && state.value === 'unavailable' && (scope.value === null || requestedSite.value === null || scope.value.includes(requestedSite.value))) {
    return '暂时无法读取该站点档案，请重新连接后重试。'
  }
  return '此链接中的站点不在当前可访问范围。请从站点目录选择。'
})
const projects = computed(() => {
  const needle = directorySearch.value.trim().toLocaleLowerCase('zh-CN')
  return directory.value.projects.filter(project => !projectFilter.value || project.id === projectFilter.value)
    .map(project => ({ ...project, sites: projectSites.value.filter(site =>
    site.projectId === project.id && `${project.name} ${site.name} ${site.id}`.toLocaleLowerCase('zh-CN').includes(needle)) }))
    .filter(project => project.sites.length || (!needle && !directory.value.sites.some(site => site.projectId === project.id)))
})
const siteHref = computed(() => routeHref('sites', query.value))
const text = computed({ get: () => query.value.get('q') ?? '', set: value => updateRouteQuery({ q: value || null, device: null }) })
const area = computed({
  get: () => active.value?.areas.find(area => area.id === query.value.get('area'))?.id ?? '',
  set: value => updateRouteQuery({ area: value || null, device: null }),
})
const pointsByDevice = computed(() => {
  const result = new Map<string, Point[]>()
  for (const point of props.points) {
    const code = deviceCode(point)
    const group = result.get(code)
    if (group) group.push(point)
    else result.set(code, [point])
  }
  return result
})
const hasValue = (point: Point) => !props.telemetryError && point.quality !== 'stale' && point.value !== null && Number.isFinite(point.value)
const statusLabels = { online: '在线', offline: '离线', waiting: '等待采集', pending: '待接入' }
const rows = computed(() => {
  const site = active.value
  if (!site) return []
  return site.devices.map(device => {
    const code = liveSite.value && device.role === 'device' ? device.telemetryDeviceCode : undefined
    const points = code ? pointsByDevice.value.get(code) ?? [] : []
    const byMeasure = new Map(points.map(point => [point.id.split('.').at(-1), point]))
    const highlighted = [byMeasure.get('p'), byMeasure.get('i') ?? byMeasure.get('ia'), byMeasure.get('u') ?? byMeasure.get('uab')]
      .filter((point): point is Point => Boolean(point && hasValue(point)))
    const status: keyof typeof statusLabels = !code ? 'pending' : props.telemetryError ? 'offline' : !props.timestamp ? 'waiting'
      : points.some(hasValue) ? 'online' : 'offline'
    return { ...device, code, points, highlighted, status, area: site.areas.find(row => row.id === device.areaId)?.name,
      model: device.modelId ? modelById.get(device.modelId) : undefined,
      gateway: site.devices.find(row => row.id === device.gatewayId)?.name }
  })
})
const filtered = computed(() => {
  const needle = text.value.trim().toLocaleLowerCase('zh-CN')
  return rows.value.filter(row => (!area.value || row.areaId === area.value) &&
    `${row.name} ${row.id} ${row.code ?? ''} ${row.modelId ?? ''} ${row.model?.name ?? ''}`.toLocaleLowerCase('zh-CN').includes(needle))
})
const selected = computed(() => filtered.value.find(row => row.id === query.value.get('device')))
const realDeviceHref = computed(() => !preview.value && selected.value?.code && selected.value.points.length
  ? routeHref('device', { device: selected.value.code, from: siteHref.value }) : '')
const productHref = computed(() => !preview.value && selected.value?.model ? routeHref('product-models', { model: selected.value.model.id, from: siteHref.value }) : '')
const qualityHref = computed(() => {
  const row = selected.value
  if (preview.value || !active.value || !row || row.role !== 'device' || !canOpen('power-quality') || !powerQualityModels.some(model => model === row.model?.id)) return ''
  return routeHref('power-quality', { mode: 'site', site: active.value.id, device: row.id, model: row.modelId, from: siteHref.value })
})
const online = computed(() => rows.value.filter(row => row.status === 'online').length)
const pending = computed(() => rows.value.filter(row => row.status === 'pending').length)
const siteStatus = computed(() => !liveSite.value ? { kind: 'pending', text: '待接入' }
  : props.telemetryError ? { kind: 'offline', text: '采集连接中断' }
    : !props.timestamp ? { kind: 'waiting', text: '等待采集' }
      : online.value ? { kind: 'online', text: '本机采集源' } : { kind: 'offline', text: '没有有效采集数据' })

function chooseSite(id: string) {
  updateRouteQuery({ site: id, area: null, device: null, q: null })
}

function chooseProject(id: string) {
  const keepSite = active.value && (!id || active.value.projectId === id)
  updateRouteQuery(keepSite ? { project: id || null } : { project: id || null, site: null, area: null, device: null, q: null })
}

async function inspect(id: string) {
  updateRouteQuery({ device: id })
  await nextTick()
  detailHeading.value?.focus()
}
</script>

<template>
  <main class="business-page inventory-page" aria-labelledby="sites-title">
    <header class="inventory-heading">
      <h1 id="sites-title">站点总览</h1>
      <div v-if="demo" class="inventory-sync">
        <span class="inventory-preview-label">
          {{ preview ? '账号权限预览' : '本机档案' }}
          <span v-if="previewAccount" class="inventory-preview-name" :title="previewAccount.username">{{ previewAccount.name }}</span>
        </span>
        <span v-if="syncDirectory" role="status">{{ state === 'ready' ? '主平台档案已同步' : state === 'loading' ? '正在读取主平台档案' : '主平台档案暂不可用' }}</span>
        <a v-if="preview" class="button outline" href="#/accounts">退出预览</a>
        <button v-if="syncDirectory && state === 'unavailable'" type="button" class="button outline" @click="retry">重新连接</button>
      </div>
    </header>
    <iframe v-if="syncDirectory" :key="bridgeKey" ref="frame" hidden tabindex="-1" aria-hidden="true" title="站点档案同步"
      :src="inventoryBridgeUrl" sandbox="allow-scripts allow-same-origin" referrerpolicy="no-referrer" @load="request" />

    <div class="inventory-layout">
      <section class="business-surface inventory-directory" aria-labelledby="site-directory-heading">
        <header class="inventory-section-head"><h2 id="site-directory-heading">项目与站点</h2></header>
        <label v-if="directory.projects.length > 1" class="inventory-project-filter">
          <span class="sr-only">按项目筛选站点</span>
          <select :value="projectFilter" @change="chooseProject(($event.target as HTMLSelectElement).value)">
            <option value="">全部项目</option>
            <option v-for="entry in directory.projects" :key="entry.id" :value="entry.id">{{ entry.name }}</option>
          </select>
        </label>
        <label class="inventory-search"><Search :size="15" aria-hidden="true" /><input v-model="directorySearch" type="search" aria-label="搜索项目或站点" placeholder="搜索项目或站点" /></label>
        <div class="inventory-directory-list">
          <section v-for="group in projects" :key="group.id" :aria-label="group.name" class="inventory-site-group">
            <h3><Building2 :size="15" aria-hidden="true" /><span><SearchHit :text="group.name" :query="directorySearch" /></span></h3>
            <button v-for="site in group.sites" :key="site.id" type="button" class="business-option inventory-choice" :aria-pressed="active?.id === site.id" @click="chooseSite(site.id)">
              <MapPin :size="15" aria-hidden="true" /><span><SearchHit :text="site.name" :query="directorySearch" /></span>
            </button>
            <p v-if="!group.sites.length" class="inventory-muted">暂无站点</p>
          </section>
          <p v-if="!projects.length" class="inventory-muted">{{ directory.sites.length ? '未找到匹配的项目或站点。' : '暂无可访问站点。' }}</p>
        </div>
      </section>

      <div v-if="!active" class="inventory-content">
        <section class="business-surface" aria-labelledby="site-scope-heading">
          <header class="inventory-section-head"><h2 id="site-scope-heading">暂无站点可显示</h2></header>
          <p class="inventory-boundary" role="status">{{ noSiteReason }}</p>
        </section>
      </div>
      <div v-else class="inventory-content">
        <section class="business-surface" aria-labelledby="active-site-heading" :data-inventory-site="active.id">
          <header class="inventory-section-head inventory-section-head-wrap">
            <div><div class="inventory-muted">{{ project?.name }}</div><h2 id="active-site-heading">{{ active.name }}</h2></div>
            <span class="inventory-status" :data-status="siteStatus.kind">{{ siteStatus.text }}</span>
          </header>
          <div class="inventory-summary"><span>区域 <b>{{ active.areas.length }}</b></span><span>设备与网关 <b>{{ rows.length }}</b></span><span>在线 <b>{{ online }}</b></span><span>待接入 <b>{{ pending }}</b></span></div>
          <p v-if="!liveSite || !demo" class="inventory-boundary">{{ liveSite ? '本机采集服务' : '设备已建档 · 采集待接入' }}</p>
          <AssetSiteWeather v-if="!preview" :site-id="active.id" :demo="demo" />
        </section>

        <section v-if="selected" class="business-surface inventory-detail" aria-labelledby="inventory-device-title">
          <header class="inventory-section-head inventory-section-head-wrap">
            <div><div class="inventory-muted">设备详情</div><h2 id="inventory-device-title" ref="detailHeading" tabindex="-1">{{ selected.name }}</h2></div>
            <div class="inventory-actions"><a v-if="realDeviceHref" :href="realDeviceHref" class="button outline" @click="followLink($event, realDeviceHref, { returnTo: siteHref })">查看设备详情</a>
              <a v-if="productHref" :href="productHref" class="button outline" @click="followLink($event, productHref, { returnTo: siteHref })">查看产品模型</a>
              <a v-if="qualityHref" :href="qualityHref" class="button outline" @click="followLink($event, qualityHref, { returnTo: siteHref })">电能质量</a>
              <button type="button" class="button outline" @click="updateRouteQuery({ device: null })">关闭详情</button></div>
          </header>
          <dl class="inventory-device-properties"><div><dt>区域</dt><dd>{{ selected.area ?? '—' }}</dd></div><div><dt>型号</dt><dd>{{ selected.model?.id ?? selected.modelId ?? '未登记' }}</dd></div>
            <div><dt>接入状态</dt><dd>{{ statusLabels[selected.status] }}</dd></div><div v-if="selected.gateway"><dt>关联采集网关</dt><dd>{{ selected.gateway }}</dd></div></dl>
          <div v-if="selected.points.length" class="inventory-table-scroll">
            <table class="inventory-table inventory-point-table"><thead><tr><th scope="col">测点</th><th scope="col">编号</th><th scope="col">实际读数</th><th scope="col">有效采样</th></tr></thead><tbody>
              <tr v-for="point in selected.points" :key="point.id"><th scope="row">{{ point.name }}</th><td><code>{{ point.id }}</code></td>
                <td>{{ hasValue(point) ? formatValue(point) : '—' }}</td><td>{{ hasValue(point) && point.time ? formatTime(point.time) : '—' }}</td></tr>
            </tbody></table>
          </div>
          <p v-else class="inventory-empty">{{ selected.code ? '当前没有可显示的采集测点。' : '设备待接入，暂无采集测点。' }}</p>
        </section>

        <section class="business-surface inventory-device-list" aria-labelledby="inventory-list-title">
          <header class="inventory-section-head inventory-section-head-wrap">
            <h2 id="inventory-list-title">站内设备</h2>
            <div class="inventory-actions" aria-label="站内设备筛选">
              <label class="inventory-search"><Search :size="15" aria-hidden="true" /><input v-model="text" type="search" aria-label="搜索站内设备" placeholder="搜索设备或型号" /></label>
              <label><span class="sr-only">{{ areaLabel }}</span><select v-model="area"><option value="">全部区域</option><option v-for="item in active.areas" :key="item.id" :value="item.id">{{ item.name }}</option></select></label>
            </div>
          </header>
          <div v-if="filtered.length" class="inventory-table-scroll" role="region" aria-label="站内设备表" tabindex="0">
            <table class="inventory-table inventory-device-table">
              <thead><tr><th scope="col">设备</th><th scope="col">{{ areaLabel }}</th><th scope="col">型号</th><th scope="col">接入状态</th><th scope="col">关键测点</th></tr></thead>
              <tbody><tr v-row-selection v-for="row in filtered" :key="row.id" :data-site-device="row.id">
                <th scope="row"><button data-row-select type="button" class="inventory-table-link" :aria-pressed="selected?.id === row.id" @click="inspect(row.id)"><SearchHit :text="row.name" :query="text" /></button><small v-if="row.role === 'gateway'">网关</small></th>
                <td>{{ row.area ?? '—' }}</td><td><SearchHit :text="row.model?.id ?? row.modelId ?? '未登记'" :query="text" /></td>
                <td><span class="inventory-status" :data-status="row.status">{{ statusLabels[row.status] }}</span></td>
                <td><div v-if="row.highlighted.length" class="inventory-readings"><span v-for="reading in row.highlighted" :key="reading.id">{{ reading.name }} <b>{{ formatValue(reading) }}</b></span></div><span v-else>—</span></td>
              </tr></tbody>
            </table>
          </div>
          <p v-else class="inventory-empty" role="status">{{ rows.length ? '未找到匹配的设备。' : '本站点暂无设备档案。' }}</p>
        </section>
      </div>
    </div>
  </main>
</template>

<style scoped>
.inventory-preview-label { display: inline-flex; align-items: center; gap: 6px; min-width: 0; max-width: 100%; white-space: nowrap; }
.inventory-preview-name { min-width: 0; max-width: min(26ch, 43vw); overflow: hidden; text-overflow: ellipsis; color: var(--business-muted); }
</style>
