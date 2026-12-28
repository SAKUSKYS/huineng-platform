<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import './business-page.css'
import { computed, shallowRef } from 'vue'
import { Network, Search } from 'lucide-vue-next'
import DeviceTopologyNode from './DeviceTopologyNode.vue'
import { buildDeviceTopology, filterDeviceTopology, indexTopology, publishedConnections, topologyMatches, type TopologyNode } from './deviceTopology'
import { type Doc, type Point } from './model'
import { routeHref, updateRouteQuery, useMonitorQuery } from './navigation'
import { canOpen } from './permissions'
import { session } from './session'
import { currentInventory, currentStation, modelById, parkSite } from './siteInventory'
import { currentDeviceGroupScope, useDeviceGroups } from './useDeviceGroups'
import { inventoryBridgeUrl, useInventoryBridge } from './useInventoryBridge'
import { useMonitoringFeed } from './useMonitoringFeed'
import { useRenewableAssets } from './useRenewableAssets'

const props = defineProps<{ points: Point[] }>()
const query = useMonitorQuery('device-topology')
const { demo, assets, pending: assetsPending, error: assetsError } = useRenewableAssets()
const station = computed(() => demo.value ? parkSite : currentStation)
const { frame, bridgeKey, snapshot, state, enabled, request, retry } = useInventoryBridge()
const { groups } = useDeviceGroups(computed(() => currentDeviceGroupScope(session.value)))
const inventory = computed(() => {
  const archive = currentInventory(demo.value, snapshot.value, props.points)
  const site = query.value.get('site')
  const project = query.value.get('project')
  if (!site && !project) return archive
  const sites = archive.sites.filter(row => (!site || row.id === site) && (!project || row.projectId === project))
  return { sites, projects: archive.projects.filter(row => sites.some(site => site.projectId === row.id)) }
})
const roots = computed(() => buildDeviceTopology(inventory.value, assets.value, groups.value, station.value))
const entries = computed(() => indexTopology(roots.value))
const search = computed(() => (query.value.get('q') ?? '').trim().toLocaleLowerCase('zh-CN'))
const visible = computed(() => search.value ? filterDeviceTopology(roots.value, search.value) : roots.value)
const visibleEntries = computed(() => search.value ? indexTopology(visible.value) : entries.value)
const opened = shallowRef<ReadonlySet<string>>(new Set())
const defaultOpen = computed(() => roots.value.flatMap(project => [project.key, ...project.children.map(site => site.key)]))
const closed = shallowRef<ReadonlySet<string>>(new Set())
const expanded = computed(() => new Set([...defaultOpen.value, ...opened.value].filter(key => !closed.value.has(key))))
const selected = computed(() => visibleEntries.value.get(query.value.get('node') ?? '') ??
  (search.value ? [...visibleEntries.value.values()].find(node => topologyMatches(node, search.value)) : undefined) ??
  visible.value[0]?.children[0] ?? visible.value[0])
const selectedGateway = computed(() => selected.value?.site?.devices.find(device => device.id === selected.value?.device?.gatewayId))
const selectedModel = computed(() => selected.value?.device?.modelId ? modelById.get(selected.value.device.modelId) : undefined)
const partSite = computed(() => selected.value?.site?.id ?? '')
const hasDiagrams = computed(() => canOpen('live') && partSite.value === station.value)
const { data: diagram, pending: diagramPending, error: diagramError } = useMonitoringFeed<{ doc: Doc }>(computed(() => hasDiagrams.value ? '/api/live' : ''), 45_000)
const diagramWires = computed(() => {
  if (!hasDiagrams.value || !selected.value || !['site', 'device', 'gateway'].includes(selected.value.kind)) return []
  const device = selected.value.device?.telemetryDeviceCode
  return selected.value.kind === 'site' || device ? publishedConnections(diagram.value?.doc, device) : []
})
const nodeLabels = { project: '项目', site: '站点', area: '区域', device: '设备', gateway: '网关', asset: '资产', group: '设备分组' }

function toggle(key: string) {
  if (expanded.value.has(key)) {
    closed.value = new Set([...closed.value, key])
    return
  }
  closed.value = new Set([...closed.value].filter(value => value !== key))
  opened.value = new Set([...opened.value, key])
}

function select(key: string) {
  const path = key.split('/').slice(1, -1).map((_, index, parts) => '/' + parts.slice(0, index + 1).join('/'))
  opened.value = new Set([...opened.value, ...path])
  closed.value = new Set([...closed.value].filter(value => !path.includes(value)))
  updateRouteQuery({ node: key })
}

function detailHref(record: TopologyNode) {
  if (record.asset && canOpen('asset-management')) return routeHref('asset-management', { site: record.site?.id, asset: record.asset.id })
  const code = record.device?.telemetryDeviceCode
  if (code && record.site?.id === station.value && canOpen('device')) {
    return routeHref('device', { device: code, from: routeHref('device-topology', query.value) })
  }
  if (record.site && record.device && canOpen('sites')) return routeHref('sites', { site: record.site.id, device: record.device.id })
  if (record.site && record.kind === 'site' && canOpen('sites')) return routeHref('sites', { site: record.site.id })
  if (record.group && canOpen('device-groups')) return routeHref('device-groups', { group: record.group.id })
  return ''
}
</script>

<template>
  <main class="business-page topology-page" aria-labelledby="topology-title">
    <header class="topology-header"><h1 id="topology-title">设备拓扑</h1>
      <div v-if="enabled" class="topology-state"><span role="status">{{ state === 'ready' ? '主平台站点档案已同步' : state === 'loading' ? '正在同步站点档案' : '显示本机档案' }}</span>
        <button v-if="state === 'unavailable'" type="button" class="button outline" @click="retry">重新同步</button></div>
    </header>
    <iframe v-if="enabled" :key="bridgeKey" ref="frame" hidden tabindex="-1" aria-hidden="true" title="站点档案同步"
      :src="inventoryBridgeUrl" sandbox="allow-scripts allow-same-origin" referrerpolicy="no-referrer" @load="request" />
    <div class="topology-layout">
      <section class="business-surface topology-directory" aria-labelledby="topology-tree-title">
        <header><h2 id="topology-tree-title">登记关系</h2></header>
        <label class="topology-search"><Search :size="16" aria-hidden="true" /><input type="search" aria-label="搜索拓扑节点" placeholder="项目、站点、设备或资产" :value="query.get('q') ?? ''"
          @input="updateRouteQuery({ q: ($event.target as HTMLInputElement).value || null })" /></label>
        <nav v-if="visible.length" aria-label="项目与设备关系树" class="topology-tree">
          <ul><DeviceTopologyNode v-for="node in visible" :key="node.key" :node="node" :selected="selected?.key ?? ''" :expanded="expanded"
            :search="search" :forced="!!search" @select="select" @toggle="toggle" /></ul>
        </nav>
        <p v-else class="topology-note" role="status">{{ search ? '未找到匹配节点。' : '当前范围没有可查看的站点。' }}</p>
        <p v-if="assetsPending || assetsError" class="topology-note" role="status">{{ assetsError || '正在读取资产绑定' }}</p>
      </section>

      <div v-if="selected" :key="selected.key" class="topology-content">
        <section class="business-surface" aria-labelledby="topology-node-title">
          <header><div><small>{{ nodeLabels[selected.kind] }}</small><h2 id="topology-node-title"><SearchHit :text="selected.title" :query="search" /></h2></div>
            <a v-if="detailHref(selected)" class="button outline" :href="detailHref(selected)">查看详情</a>
          </header>
          <dl class="topology-facts">
            <div><dt>档案标识</dt><dd><SearchHit :text="selected.id" :query="search" /></dd></div>
            <div v-if="selected.site"><dt>站点</dt><dd><SearchHit :text="selected.site.name" :query="search" /></dd></div>
            <div v-if="selectedModel"><dt>产品型号</dt><dd><SearchHit :text="selectedModel.id" :query="search" /></dd></div>
            <div v-if="selected.device || selected.kind === 'device'"><dt>采集绑定</dt><dd><SearchHit :text="selected.device?.telemetryDeviceCode || '未绑定'" :query="search" /></dd></div>
            <div v-if="selectedGateway"><dt>采集网关</dt><dd><SearchHit :text="selectedGateway.name" :query="search" /></dd></div>
            <div v-if="selected.asset"><dt>关联设备</dt><dd><SearchHit :text="selected.asset.deviceId || '未绑定'" :query="search" /></dd></div>
          </dl>
          <ul v-if="selected.children.length" class="topology-children-list">
            <li v-for="child in selected.children" :key="child.key"><button type="button" class="business-option" @click="select(child.key)"><span><SearchHit :text="child.title" :query="search" /></span><small>{{ nodeLabels[child.kind] }}</small></button></li>
          </ul>
        </section>
        <section v-if="canOpen('live')" class="business-surface topology-electrical" aria-labelledby="topology-electrical-title">
          <header><h2 id="topology-electrical-title"><Network :size="17" aria-hidden="true" />电气连线</h2>
            <a v-if="hasDiagrams" class="button outline" :href="routeHref('live')">一次接线图</a></header>
          <p class="topology-note">以已发布图纸的明确连线为准。</p>
          <ul v-if="diagramWires.length" class="topology-wires">
            <li v-for="wire in diagramWires" :key="wire.id"><span>{{ wire.from.label || wire.from.id }}</span><span aria-hidden="true">—</span><span>{{ wire.to.label || wire.to.id }}</span></li>
          </ul>
          <p v-else class="topology-note" role="status">{{ !hasDiagrams ? '当前节点没有可查看的本站图纸。' : diagramPending ? '正在读取已发布图纸…' : diagramError ? '暂无可读图纸。' : '当前节点没有可核实的图纸连线。' }}</p>
        </section>
      </div>
    </div>
  </main>
</template>

<style>
.topology-page { min-width: 0; min-height: 0; overflow: auto; }
.topology-header, .topology-state, .topology-directory > header, .topology-content section > header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.topology-header { margin-block-end: var(--business-section-gap); }
.topology-state, .topology-note { color: var(--theme-text-muted); }
.topology-layout { display: grid; grid-template-columns: minmax(240px, 29%) minmax(0, 1fr); gap: var(--business-section-gap); align-items: start; }
.topology-directory > header, .topology-content section > header { padding: var(--business-header-space); border-block-end: 1px solid var(--business-rule); }
.topology-content h2, .topology-directory h2 { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 16px; }
.topology-content header small, .topology-node small, .topology-children-list small { color: var(--theme-text-muted); font-size: 12px; }
.topology-content { display: grid; min-width: 0; gap: var(--business-section-gap); }
.topology-search { display: flex; align-items: center; gap: 8px; margin: 8px; padding-inline: 8px; color: var(--theme-text-muted); border: 1px solid var(--theme-input-border); border-radius: var(--business-control-radius); }
.topology-search:focus-within { outline: 2px solid var(--theme-focus); }
.topology-search input { width: 100%; min-width: 0; min-height: 36px; border: 0; color: var(--theme-text); background: transparent; outline: none; }
.topology-tree { overflow: auto; padding: 0 8px 8px; }
.topology-tree ul { margin: 0; padding: 0; list-style: none; }
.topology-tree .topology-children { margin-inline-start: 11px; padding-inline-start: 7px; border-inline-start: 1px solid var(--business-rule); }
.topology-row { display: flex; align-items: center; min-width: 0; border-inline-start: 2px solid transparent; }
.topology-row:hover, .topology-row.is-selected { background: var(--theme-surface-muted); }
.topology-row.is-selected { border-inline-start-color: var(--theme-link); }
.topology-node, .topology-toggle { border: 0; background: transparent; color: var(--theme-text); }
.topology-toggle, .topology-spacer { display: grid; flex: 0 0 24px; width: 24px; min-height: 30px; place-items: center; padding: 0; }
.topology-toggle svg { color: var(--theme-text-muted); }
.topology-toggle[aria-expanded="true"] svg { transform: rotate(90deg); }
.topology-node { display: flex; flex: 1; min-width: 0; min-height: 34px; align-items: center; justify-content: space-between; gap: 4px 8px; padding: 4px 8px 4px 3px; text-align: left; overflow-wrap: anywhere; }
.topology-node small { flex: none; }
.topology-facts { display: flex; flex-wrap: wrap; gap: 8px 24px; padding: 8px 16px; margin: 0; }
.topology-facts dt { color: var(--theme-text-muted); font-size: 12px; }
.topology-facts dd { margin: 4px 0 0; overflow-wrap: anywhere; }
.topology-note { padding: 4px 16px 8px; margin: 0; font-size: 13px; }
.topology-children-list, .topology-wires { margin: 0; padding: 0 16px 8px; list-style: none; }
.topology-children-list li, .topology-wires li { border-block-start: 1px solid var(--business-rule); }
.topology-children-list button { display: flex; justify-content: space-between; gap: 8px; width: 100%; min-height: 36px; padding: 4px 8px; border: 0; text-align: left; }
.topology-wires li { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); gap: 8px; padding: 8px 0; overflow-wrap: anywhere; }
@media (min-width: 761px) {
  .topology-page, .topology-directory { display: flex; flex-direction: column; }
  .topology-layout { flex: 1; min-height: 360px; grid-template-rows: minmax(0, 1fr); align-items: stretch; }
  .topology-content { grid-template-rows: minmax(0, 1fr); }
  .topology-content > section { overflow: auto; }
  .topology-electrical { max-height: 35dvh; }
}
@media (max-width: 760px) {
  .topology-layout { grid-template-columns: minmax(0, 1fr); }
  .topology-tree { max-height: min(68dvh, 650px); }
}
</style>
