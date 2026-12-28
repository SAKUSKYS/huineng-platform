<script setup lang="ts">
import { vRowSelection } from './rowSelection'
import SearchHit from './SearchHit.vue'
import './business-page.css'
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { ArrowDown, ArrowUp, ArrowUpDown, QrCode, Search, Star } from 'lucide-vue-next'
import GatewayScope from './GatewayScope.vue'
import type { Delivery, Point } from './model'
import { formatValue } from './useWorkbench'
import { energyHighlights, highlightName } from './pointDisplay'
import { deviceCode } from './deviceData'
import { deviceHealth, healthLabel, isLivePoint, lastReading, reasonLabel, sourceBadge, type DeviceHealth } from './readingEvidence'
import { reasonCounts, useReadingRows } from './useReadingRows'
import { siteDateTime } from './energyCalendar'
import { followLink, routeHref, updateRouteQuery, useMonitorQuery } from './navigation'
import { allows } from './permissions'
import { useAlarmFeed } from './useMonitoringFeed'
import { session } from './session'
import ReadingDock from './ReadingDock.vue'
import { useReadingInspection } from './useReadingInspection'
import { readingGroups } from './readingInspection'
import { currentStation } from './siteScope'

const props = defineProps<{ points: Point[]; timestamp?: number; telemetryError: boolean; delivery?: Delivery; source?: string }>()
const { rows, origin } = useReadingRows(props)
const DeviceLabels = defineAsyncComponent(() => import('./DeviceLabels.vue'))
const labelsOpen = shallowRef(false)
const states = Object.keys(healthLabel) as DeviceHealth[]
const statuses = [{ id: 'all', name: '全部状态' }, ...states.map(id => ({ id, name: healthLabel[id] }))]
const query = useMonitorQuery()
const gateway = computed(() => props.delivery?.channels?.find(c => c.gatewayId === query.value.get('gateway')))
const channelRows = computed(() => gateway.value ? rows.value.filter(p => p.gatewayId === gateway.value!.gatewayId) : rows.value)
const status = computed({
  get: () => statuses.find(s => s.id === query.value.get('status'))?.id ?? 'all',
  set: value => updateRouteQuery({ status: value === 'all' ? null : value }),
})
const search = computed({ get: () => query.value.get('q') ?? '', set: value => updateRouteQuery({ q: value || null }) })
const favoritesOnly = computed(() => query.value.get('starred') === '1')
const favoriteStorage = computed(() => {
  const current = session.value
  const scope = current?.mode === 'demo' ? 'demo' : current?.user ? `account:${current.user.id}` : ''
  return scope ? `huineng.device-favorites.v1:${scope}:${currentStation}` : ''
})
const favorites = shallowRef(new Set<string>())

function storedFavorites(key: string, fallback = new Set<string>()) {
  if (!key) return fallback
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(key) ?? 'null')
    return Array.isArray(saved) ? new Set(saved.filter((entry): entry is string => typeof entry === 'string')) : fallback
  } catch { return fallback }
}

watch(favoriteStorage, key => { favorites.value = storedFavorites(key) }, { immediate: true, flush: 'sync' })

function syncFavorites(event: StorageEvent) {
  if (event.storageArea === window.localStorage && (event.key === favoriteStorage.value || event.key === null)) {
    favorites.value = storedFavorites(favoriteStorage.value)
  }
}

onMounted(() => window.addEventListener('storage', syncFavorites))
onBeforeUnmount(() => window.removeEventListener('storage', syncFavorites))

function toggleFavorite(code: string) {
  const key = favoriteStorage.value
  if (!key) return
  const next = new Set(storedFavorites(key, favorites.value))
  if (next.has(code)) next.delete(code)
  else next.add(code)
  favorites.value = next
  try { window.localStorage.setItem(key, JSON.stringify([...next])) } catch { /* Keep this page usable when browser storage is unavailable. */ }
}

const sortKey = computed(() => query.value.get('sort') === 'status' ? 'status' : query.value.get('sort') === 'lastValid' ? 'lastValid' : 'name')
const sortDirection = computed(() => query.value.get('dir') === 'desc' ? -1 : 1)
const listHref = computed(() => routeHref('devices', query.value))
const detailHref = (device: string, tab?: string) => routeHref('device', { device, from: listHref.value, tab })
const alarmFeed = useAlarmFeed()
const alarmCounts = computed(() => {
  if (!allows('alarms.view') || !alarmFeed.data.value || alarmFeed.error.value) return
  const result = new Map<string, { active: number; ack: number }>()
  for (const event of alarmFeed.data.value.events) {
    const value = result.get(event.device) ?? { active: 0, ack: 0 }
    if (event.end === null) value.active++
    if (event.acknowledgedAt == null) value.ack++
    result.set(event.device, value)
  }
  return result
})
const focus = computed({ get: () => query.value.get('focus') ?? '', set: value => updateRouteQuery({ focus: value || null }) })
function matches(device: string) {
  if (!allows('alarms.view') || !focus.value) return true
  const counts = alarmCounts.value?.get(device)
  return focus.value === 'ack' ? Boolean(counts?.ack) : Boolean(counts?.active)
}
const devices = computed(() => {
  const byDevice = new Map<string, Point[]>()
  for (const point of channelRows.value) {
    const code = deviceCode(point)
    const points = byDevice.get(code)
    if (points) points.push(point)
    else byDevice.set(code, [point])
  }
  return [...byDevice].map(([code, points]) => {
    const byMeasure = new Map(points.map(point => [point.id.split('.').at(-1), point]))
    const name = points[0]!.device
    const keys = energyHighlights(code)?.slice(0, 3) ?? ['p', byMeasure.has('i') ? 'i' : 'ia', byMeasure.has('u') ? 'u' : 'uab']
    const readouts = keys.flatMap(key => byMeasure.get(key) ?? [])
    const reasons = [...reasonCounts(points)]
    return {
      name,
      code, gatewayId: points[0]?.gatewayId,
      status: deviceHealth(points, props.delivery, props.telemetryError),
      valid: points.filter(isLivePoint).length,
      reasons: reasons.map(([reason,n]) => reasonLabel(reason) + ' ' + n).join(' · '),
      statePoint: byMeasure.get('s'),
      points,
      readouts,
      lastValid: Math.max(0, ...points.map(point => lastReading(point)?.time ?? 0)),
    }
  })
})
const summary = computed(() => states.map(id => ({id, count:devices.value.filter(d => d.status === id).length}))
  .filter(s => s.count || s.id === 'online'))
const alarmCount = computed(() => channelRows.value.filter(point => point.quality === 'alarm').length)
const visibleDevices = computed(() => {
  const needle = search.value.trim().toLowerCase()
  return devices.value.filter(device =>
    (status.value === 'all' || status.value === device.status) &&
    matches(device.name) && (!favoritesOnly.value || favorites.value.has(device.code)) &&
    `${device.name} ${device.code} ${device.gatewayId ?? ''}`.toLowerCase().includes(needle))
    .sort((a, b) => {
      const key = sortKey.value
      const order = key === 'lastValid' ? a.lastValid - b.lastValid : a[key].localeCompare(b[key], 'zh-CN', { numeric: true })
      return order * sortDirection.value
    })
})
const reviewRows = computed(() => visibleDevices.value.flatMap(d => d.points))
const { current, showing, open, narrow, inspect } = useReadingInspection(reviewRows, () => {
  const first = visibleDevices.value[0]
  return reviewRows.value.find(p => p.quality === 'alarm') ?? first?.readouts[0] ?? first?.points[0]
})
const selectedGroups = computed(() => visibleDevices.value.length === 1 ? readingGroups(reviewRows.value) : [])
const sorts = [{ key: 'name', label: '设备' }, { key: 'status', label: '采集状态' }, { key: 'lastValid', label: '最近有效采样' }] as const

function setSort(key: typeof sortKey.value) {
  updateRouteQuery({ sort: key === 'name' ? null : key, dir: sortKey.value === key && sortDirection.value === 1 ? 'desc' : null })
}

</script>

<template>
  <main class="business-page device-page" aria-labelledby="device-title">
    <header class="device-page-heading">
      <h1 id="device-title">设备台账</h1>
      <div v-if="timestamp" class="device-summary" aria-label="设备状态统计">
        <span v-for="s of summary" :key="s.id"><i :class="s.id + '-dot'" />{{ healthLabel[s.id] }} <b>{{ s.count }}</b></span>
        <span v-if="alarmCount"><i class="alarm-dot" />越限测点 <b>{{ alarmCount }}</b></span>
        <span v-if="sourceBadge(origin)" :title="gateway?.gatewayId ?? (delivery?.channels?.length ? undefined : delivery?.gatewayId)">{{ origin }}</span>
        <button type="button" class="device-action" aria-haspopup="dialog" :disabled="!visibleDevices.length" @click="labelsOpen = true"><QrCode :size="15" aria-hidden="true" />设备标签</button>
      </div>
    </header>

    <DeviceLabels v-if="labelsOpen" :devices="visibleDevices" :points="rows" @close="labelsOpen = false" />
    <div class="device-workspace" :class="{ inspecting: showing && !narrow }">
    <section class="business-surface device-list" aria-label="设备清单">
      <GatewayScope :delivery="delivery" :points="rows" :error="telemetryError" :selected="gateway?.gatewayId ?? ''"
                    @select="id => updateRouteQuery({ gateway: id || null })" />
      <header class="device-list-heading">
        <div class="device-filters">
          <label class="device-search"><Search :size="16" /><input v-model="search" type="search" aria-label="搜索设备" placeholder="搜索设备名称或编号" /></label>
          <label class="device-filter"><span class="sr-only">设备状态筛选</span><select v-model="status"><option v-for="option in statuses" :key="option.id" :value="option.id">{{ option.name }}</option></select></label>
          <label v-if="allows('alarms.view')" class="device-filter"><select v-model="focus" aria-label="告警进度筛选">
            <option value="">全部告警进度</option><option value="ack">有待确认</option><option value="active">有未恢复</option>
          </select></label>
          <button type="button" class="device-action device-star-filter" :aria-pressed="favoritesOnly" @click="updateRouteQuery({ starred: favoritesOnly ? null : 1 })">
            <Star :size="15" aria-hidden="true" />仅看星标
          </button>
        </div>
        <button v-if="current && !showing" type="button" class="device-action" @click="inspect(current)">测点速览</button>
        <span class="device-update">{{ telemetryError ? '采集连接中断' : gateway && !gateway.sentAt ? '等待首帧' : timestamp ? '快照 ' + siteDateTime(gateway?.sentAt ?? timestamp,true).slice(11) : '正在连接采集服务' }}</span>
      </header>

      <div class="device-table-scroll" role="region" tabindex="0" aria-label="设备台账表格">
      <table class="device-table">
        <thead><tr>
          <template v-for="column in sorts" :key="column.key">
            <th v-if="column.key === 'lastValid'" scope="col">开关状态</th>
            <th v-if="column.key === 'lastValid'" scope="col">关键测点</th>
            <th v-if="column.key === 'lastValid' && allows('alarms.view')" scope="col">未恢复 / 待确认</th>
            <th scope="col" :aria-sort="sortKey === column.key ? (sortDirection === 1 ? 'ascending' : 'descending') : undefined">
              <button type="button" @click="setSort(column.key)">{{ column.label }}<component :is="sortKey === column.key ? (sortDirection === 1 ? ArrowUp : ArrowDown) : ArrowUpDown" :size="13" /></button>
            </th>
          </template>
        </tr></thead>
        <tbody>
          <tr v-row-selection v-for="device in visibleDevices" :key="device.code" :data-device="device.code" :class="{ focused: showing && current && deviceCode(current)===device.code }">
            <th scope="row">
              <div class="device-identity">
                <button type="button" class="device-star" :aria-label="`星标设备 ${device.name}`" :aria-pressed="favorites.has(device.code)" @click="toggleFavorite(device.code)">
                  <Star :size="17" aria-hidden="true" />
                </button>
                <div>
                  <a class="detail-link" :href="detailHref(device.code)" @click="followLink($event, detailHref(device.code), { returnTo: listHref })"><strong><SearchHit :text="device.name" :query="search" /></strong></a>
                  <small><SearchHit :text="device.code" :query="search" /> · {{ device.points.length }} 项测点<template v-if="device.gatewayId"> · <SearchHit :text="device.gatewayId" :query="search" /></template></small>
                </div>
              </div>
            </th>
            <td class="device-quality">
              <span class="device-status" :class="device.status"><i />{{ healthLabel[device.status] }}</span>
              <small :title="device.reasons">有效 {{ device.valid }}/{{ device.points.length }}</small>
              <small v-if="device.reasons && device.status !== 'disconnected'">{{ device.reasons }}</small>
            </td>
            <td class="device-switch"><button v-if="device.statePoint" type="button" class="reading" :aria-label="'速览 ' + device.name + ' 开关状态'" @click="inspect(device.statePoint)">{{ isLivePoint(device.statePoint) ? formatValue(device.statePoint) : '—' }}</button><span v-else>—</span></td>
            <td class="device-values">
              <div v-if="device.readouts.length" class="quick-values">
                <button v-for="(point, index) in device.readouts" :key="point.id" :data-row-select="index === 0 ? '' : undefined" class="reading" type="button"
                  :aria-label="'速览 ' + device.name + ' ' + highlightName(point)" :aria-pressed="showing && current?.id===point.id" @click="inspect(point)">
                  <span>{{ highlightName(point) }}</span><b :class="point.quality">{{ isLivePoint(point) ? formatValue(point) : '—' }}</b>
                </button>
              </div>
              <button v-else type="button" class="reading" data-row-select :aria-label="'速览 ' + device.name + ' ' + device.points[0].name" @click="inspect(device.points[0])">速览</button>
            </td>
            <td v-if="allows('alarms.view')" class="device-switch">
              <a v-if="alarmCounts && (alarmCounts.get(device.name)?.active || alarmCounts.get(device.name)?.ack)" class="detail-link" :href="detailHref(device.code, 'issues')" @click="followLink($event, detailHref(device.code, 'issues'), { returnTo: listHref })">{{ alarmCounts.get(device.name)?.active ?? 0 }} / {{ alarmCounts.get(device.name)?.ack ?? 0 }}</a>
              <span v-else-if="alarmCounts" class="device-sample">0 / 0</span>
              <span v-else>{{ alarmFeed.error.value ? '读取失败' : '—' }}</span>
            </td>
            <td class="device-sample"><template v-if="device.lastValid"><span>{{ siteDateTime(device.lastValid).slice(0,10) }}</span> {{ siteDateTime(device.lastValid,true).slice(11) }}</template><template v-else>—</template></td>
          </tr>
        </tbody>
      </table>
      </div>
      <div v-if="!visibleDevices.length" class="device-empty" role="status">
        <p>{{ focus && allows('alarms.view') && !alarmCounts ? (alarmFeed.error.value ? '无法读取告警进度' : '正在读取告警进度…') : telemetryError ? '连接中断，暂时无法读取设备状态' : devices.length ? (favoritesOnly ? '没有匹配的星标设备' : '没有匹配的设备') : timestamp ? '暂无设备数据' : '正在获取设备数据…' }}</p>
        <button v-if="devices.length" type="button" @click="updateRouteQuery({ q: null, status: null, starred: null, focus: null })">重置筛选</button>
      </div>
      <div v-if="selectedGroups.length" class="device-channels">
        <section v-for="group in selectedGroups" :key="group.name">
          <h2>{{ group.name }}</h2>
          <div>
            <button v-for="point in group.rows" :key="point.id" type="button" class="reading" :aria-pressed="showing && current?.id===point.id" @click="inspect(point)">
              <span>{{ highlightName(point) }}</span>
              <b :class="point.quality">{{ isLivePoint(point) ? formatValue(point) : '—' }}</b>
              <span v-if="point.staleReason">{{ reasonLabel(point.staleReason) }}</span>
            </button>
          </div>
        </section>
      </div>
      <footer class="device-list-footer"><span>显示 {{ visibleDevices.length }} / {{ devices.length }} 台</span></footer>
    </section>
    <ReadingDock v-if="current && showing" :point="current" :points="reviewRows" :narrow="narrow" source="devices"
      :telemetry-error="telemetryError" @choose="inspect" @close="open=false" />
    </div>
  </main>
</template>

<style scoped>
.device-page { min-width: 0; min-height: 0; overflow: auto; color: var(--business-ink); background: var(--business-bg); }
.device-page-heading { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 16px; margin-bottom: var(--business-section-gap); }
.device-summary { display: flex; flex-wrap: wrap; gap: 8px 16px; color: var(--business-muted); font-size: 13px; }
.device-summary span { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
.device-summary b { color: var(--business-ink); font-weight: 650; }
.device-summary i { width: 6px; height: 6px; margin-right: 2px; border-radius: 50%; background: var(--theme-text-subtle); }
.device-summary .online-dot { background: var(--business-good); }
.device-summary :is(.partial-dot,.disconnected-dot,.offline-dot) { background:var(--theme-warning) }
.device-summary .alarm-dot { background: var(--business-error); }
.device-page{display:flex;flex-direction:column}
.device-workspace{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr);gap:var(--business-section-gap)}
.device-workspace.inspecting{grid-template-columns:minmax(0,1fr) clamp(334px,26vw,510px)}
.device-list{min-width:0;min-height:0;display:flex;flex-direction:column;align-self:start;max-height:100%;overflow:auto}
.device-list{container:ledger / inline-size}
.device-workspace.inspecting .device-list{align-self:stretch}
.device-workspace.inspecting .device-list-footer{margin-block-start:auto}
.device-table-scroll{flex-shrink:0}
.device-table thead{position:sticky;top:0;z-index:1}
.device-list:has(.device-table tbody tr:nth-child(2)) .device-table-scroll{flex-shrink:1;min-height:150px}
.device-table tr.focused{background:color-mix(in srgb,var(--business-blue) 7%, transparent);box-shadow:inset 3px 0 var(--business-blue)}
.device-channels{border-top:1px solid var(--business-line);padding:6px 14px 12px}
.device-channels section{display:grid;grid-template-columns:95px minmax(0,1fr);align-items:start;padding-block:10px;border-bottom:1px solid var(--business-rule)}
.device-channels section:last-child{border-bottom:0}
.device-channels h2{font-size:14px;line-height:1.8;margin:5px 0 0}
.device-channels section>div{display:grid;grid-template-columns:repeat(auto-fit,minmax(122px,1fr));gap:5px}
.device-channels button{padding:7px 10px;background:var(--theme-row)}
.device-channels b{font-size:20px;line-height:1.45}
.reading{display:grid;gap:1px;text-align:left;min-width:0;padding:3px 5px;border:0;border-radius:var(--business-control-radius);color:inherit;background:none;font:inherit}
.reading>span{font-size:12px;color:var(--business-muted)}
.reading b{white-space:nowrap;font-weight:600}
.reading b.good{color:inherit}.reading .alarm{color:var(--business-error)}.reading .stale{color:var(--business-muted)}
.reading:is(:hover,[aria-pressed=true]){background:var(--theme-accent-soft);color:var(--business-blue)}
.reading:focus-visible{outline:2px solid var(--theme-focus);outline-offset:-2px}
.device-table .quick-values{display:flex;gap:4px;flex-wrap:wrap}
.device-table .quick-values .reading{min-width:62px}
.device-sample>span{display:block;font-size:12px}
@media(max-width:1680px){
 .device-workspace.inspecting .device-table :is(th,td){padding:6px}
 .device-workspace.inspecting .device-table{font-size:13px}
 .device-workspace.inspecting .device-update{display:none}
 .device-workspace.inspecting .device-identity{gap:0}
 .device-workspace.inspecting .device-star{width:28px}
 .device-workspace.inspecting .device-search input{width:148px}
}
@media(max-width:600px){.device-channels section{grid-template-columns:1fr;gap:5px}.device-channels b{font-size:16px}}
.device-list-heading, .device-filters, .device-list-footer { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.device-list-heading, .device-list-footer { justify-content: space-between; padding: var(--business-header-space); }
.device-list-footer { border-top: 1px solid var(--business-line); color: var(--business-muted); font-size: 13px; }
.device-update { color: var(--business-muted); font-size: 13px; white-space: nowrap; }
.device-search, .device-filter select { display: flex; align-items: center; gap: 6px; min-height: 36px; padding: 0 8px; border: 1px solid var(--theme-border); border-radius: var(--business-control-radius); color: var(--business-ink); background: var(--theme-row); }
.device-search:focus-within { outline: 2px solid var(--theme-focus); outline-offset: 1px; }
.device-search svg { color: var(--business-muted); }
.device-search input { min-width: 0; width: clamp(125px, 17vw, 215px); border: 0; background: transparent; color: inherit; outline: 0; }
.device-filter select { font: inherit; }
.device-action { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 36px; padding: 0 9px; border: 1px solid var(--theme-border); border-radius: var(--business-control-radius); background: var(--theme-row); color: var(--business-ink); font: inherit; white-space: nowrap; }
.device-action:enabled:is(:hover, :focus-visible) { background: var(--theme-accent-soft); border-color: var(--business-blue); color: var(--business-blue); }
.device-action:disabled { opacity: .55; }
.device-star-filter[aria-pressed="true"] { border-color: var(--business-blue); color: var(--business-blue); }
.device-star-filter[aria-pressed="true"] svg, .device-star[aria-pressed="true"] svg { fill: currentColor; }
.device-table-scroll { overflow: auto; }
.device-table { width: 100%; min-width: 645px; border-spacing: 0; text-align: left; font-size: 14px; line-height: 1.3; }
.device-table :is(th, td) { padding: 8px 16px; border-bottom: 1px solid var(--business-rule); }
.device-table thead { color: var(--theme-text-muted); background: var(--theme-surface-muted); white-space: nowrap; font-size: 12px; }
.device-table thead button { display: inline-flex; align-items: center; gap: 6px; padding: 0; border: 0; background: transparent; color: inherit; font-weight: 600; }
.device-table thead button:hover { color: var(--business-blue); }
.device-table tbody tr:last-child :is(th, td) { border-bottom: 0; }
.device-table tbody tr:hover { background: var(--business-hover); }
.device-table tbody th small { display: block; margin-top: 2px; color: var(--business-muted); font-size: 12px; font-weight: 400; }
.device-identity { display: flex; align-items: center; gap: 7px; }
@media (min-width:761px) {
  .device-identity > div { min-width:9em; overflow-wrap:anywhere }
}
.device-star { display: grid; flex: none; place-items: center; width: 36px; height: 36px; padding: 0; border: 0; border-radius: var(--business-control-radius); background: transparent; color: var(--business-muted); }
.device-star:hover { color: var(--business-blue); }
.device-star[aria-pressed="true"] { color: var(--business-warning, var(--business-blue)); }
.device-quality, .device-switch, .device-sample { white-space: nowrap; }
.device-status { display: inline-flex; align-items: center; gap: 5px; font-size: 13px; color: var(--business-good); }
.device-status i { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.device-status.offline, .device-status.unknown { color: var(--business-muted); }
.device-status.partial,.device-status.disconnected { color:var(--theme-warning) }
.device-quality small { display:block; font-size:12px; margin-top:3px; color:var(--business-muted); overflow-wrap:anywhere; white-space:normal }
.device-sample { color: var(--business-muted); }
.device-sample { font-variant-numeric: tabular-nums; }
.device-empty { min-height: 95px; display: grid; align-content: center; justify-items: center; color: var(--business-muted); }
.device-empty button { border: 1px solid var(--business-input); border-radius: var(--business-control-radius); background: var(--theme-row); color: var(--business-blue); padding: 8px; }
@container ledger (max-width: 740px) {
  .device-table :is(th, td), .device-list-heading, .device-list-footer { padding-inline: 8px; }
  .device-filters { width:100%; display:grid; grid-template-columns:repeat(2,minmax(0,1fr)) }
  .device-filters .device-search { grid-column:1/-1; min-height:40px }
  .device-search input,.device-filter :deep(.select-enhancer-trigger),.device-filter select { width:100%; min-width:0; min-height:38px }
  .device-action { min-height:40px }
  .device-table,.device-table thead,.device-table tbody { display:block; min-width:0 }
  .device-table thead tr { display:flex; align-items:center; justify-content:space-between }
  .device-table thead th:not(:has(button)) { display:none }
  .device-table thead th:has(button) { padding-block:0 }
  .device-table thead button { min-height:40px; gap:4px }
  .device-table tbody tr { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); align-items:center; gap:8px;
    padding:8px; border-bottom:1px solid var(--business-rule) }
  .device-table tbody tr :is(th,td) { min-width:0; border:none; padding:0 }
  .device-table tbody th { grid-column:1/3 }
  .device-identity { gap:4px; overflow-wrap:anywhere }
  .device-identity > div { min-width:0; flex:1 }
  .device-star { width:40px; height:40px }
  .device-quality { text-align:right }
  .device-table .device-values { grid-column:1/-1; grid-row:2 }
  .device-table .quick-values { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)) }
  .device-table .quick-values .reading { padding:4px; min-width:0; overflow-wrap:anywhere; min-height:44px }
  .device-table .quick-values b { white-space:normal }
  .device-table .device-switch { display:flex; gap:4px; align-items:center; font-size:13px; flex-wrap:wrap }
  .device-table .device-values + .device-switch { grid-column:2/-1; justify-content:end }
  .device-table .device-switch::before { content:'开关'; color:var(--business-muted) }
  .device-table .device-values + .device-switch::before { content:'未恢复 / 待确认' }
  .device-table td.device-sample { grid-column:1/-1; display:flex; gap:4px; font-size:12px }
  .device-table td.device-sample::before { content:'最近有效' }
}
</style>
