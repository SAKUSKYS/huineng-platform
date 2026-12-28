<script setup lang="ts">
import { vRowSelection } from './rowSelection'
import './business-page.css'
import GatewayScope from './GatewayScope.vue'
import { defineAsyncPage } from './asyncPage'
import ReadingDock from './ReadingDock.vue'
import PointWindow, { type WindowStats } from './PointWindow.vue'
import SearchHit from './SearchHit.vue'
import { canReadHistory } from './permissions'
import { useCalculatedAccess } from './useCalculatedReadings'
import { useMonitoringFeed } from './useMonitoringFeed'
import { readingGroups } from './readingInspection'
import { useReadingInspection } from './useReadingInspection'
import { readingChange, readingChanged } from './readingInspection'
import { downloadReportCsv } from './energy'
import { siteDateTime } from './energyCalendar'
import { computed, ref, shallowRef, watch } from 'vue'
import { ArrowDown, ArrowUp, ArrowUpDown, Boxes, ChevronDown, ChevronRight, Crosshair, PanelLeftClose, PanelLeftOpen, Search, Server, Sigma } from 'lucide-vue-next'
import { pointOrder, readPreferences } from './observingPreferences'
import type { Delivery, Doc, Point, StaleReason } from './model'
import { lastReading, pointDelivery, reasonLabel, sourceBadge } from './readingEvidence'
import { reasonCounts, useReadingRows } from './useReadingRows'
import ReadingSample from './ReadingSample.vue'
import { findPointItem, formatValue, qualityText } from './useWorkbench'
import { deviceCode } from './deviceData'
import { isValidPoint, isAnalog, pointNumber } from './pointDisplay'
import { followLink, routeHref, updateRouteQuery, useMonitorQuery } from './navigation'

const props = defineProps<{ pushed?: boolean; delivery?: Delivery; source?: string; points: Point[]; timestamp?: number; telemetryError: boolean; doc?: Doc }>()
const { rows, origin } = useReadingRows(props)
const prefs = readPreferences()
const params = useMonitorQuery()
const CalculatedPoints = defineAsyncPage(() => import('./CalculatedPoints.vue'))
const access = useCalculatedAccess()
const calculated = computed(() => access.value && params.value.get('tab') === 'calculated')
const windowUrl = computed(() => !calculated.value && props.pushed && canReadHistory() ? '/api/point-window' : '')
const { data: observations, error: windowError } = useMonitoringFeed<{ end:number; points:Record<string,WindowStats> }>(windowUrl, 10_000)
const windowRows = computed(() => !windowError.value && observations.value?.points)
const stats = (p:Point) => windowRows.value ? windowRows.value[p.id] : undefined
const category = ref('')
const gateway = computed(() => props.delivery?.channels?.find(c => c.gatewayId === params.value.get('gateway')))
const channelPoints = computed(() => gateway.value ? rows.value.filter(p => p.gatewayId === gateway.value!.gatewayId) : rows.value)
const groups = computed(() => readingGroups(channelPoints.value.filter(p => !device.value || deviceCode(p)===device.value)))
const grouped = computed(() => groups.value.find(g => g.name===category.value)?.rows)
const normalize = (v:string) => v.normalize('NFKC').toLowerCase()
const treeVisible = ref(prefs.tree !== 'hidden' && !window.matchMedia('(max-width: 560px)').matches)
const devicesOpen = ref(prefs.tree !== 'closed')
const customOrder = prefs.order !== 'original' || prefs.priority !== 'normal'
const isPinned = (point:Point) => prefs.priority==='pinned' && prefs.pins.includes(point.id)
const device = computed(() => {
  const value = params.value.get('device') ?? ''
  const match = props.points.find(p => deviceCode(p) === value) ?? props.points.find(p => p.device === value)
  return match ? deviceCode(match) : value
})
const exactPoint = computed(() => params.value.get('point') ?? '')
const query = computed({
  get: () => params.value.get('q') ?? '',
  set: value => updateRouteQuery({ q: value || null, point: null }),
})
const quality = computed({
  get: () => filters.find(filter => filter.id === params.value.get('quality'))?.id ?? 'all',
  set: value => updateRouteQuery({ quality: value === 'all' ? null : value }),
})
const pointSort = computed(() => {
  const key = params.value.get('sort')
  return key === 'name' || key === 'device' || key === 'time' ? { key, direction: params.value.get('dir') === 'desc' ? -1 : 1 } as const : undefined
})
const pointsHref = computed(() => routeHref('points', params.value))
const liveHref = (point: string) => routeHref('live', { point, from: pointsHref.value })
const filters = [
  { id: 'all', name: '全部质量' },
  { id: 'good', name: '正常' },
  { id: 'alarm', name: '越限' },
  { id: 'stale', name: '失效' },
] as const
const devices = computed(() => {
  const counts = new Map<string, {code:string;name:string;count:number;alarm:number;stale:number}>()
  for (const p of channelPoints.value) {
    const code = deviceCode(p)
    const item = counts.get(code) ?? {code,name:p.device,count:0,alarm:0,stale:0}
    item.count++
    if(p.quality==='stale') item.stale++
    if(p.quality==='alarm') item.alarm++
    counts.set(code,item)
  }
  return [...counts.values()]
})
const snapshot = shallowRef<{ time: number; rows: Map<string,Point> }>()
const changedOnly = ref(false)
function capture() {
  if (!props.timestamp || props.telemetryError || !props.points.length) return
  snapshot.value = { time: props.timestamp, rows: new Map(rows.value.map(p => [p.id, { ...p }])) }
  changedOnly.value = false
}
function discard() { snapshot.value = undefined; changedOnly.value = false }
const reference = (p: Point) => snapshot.value?.rows.get(p.id)
const differs = (p: Point) => readingChanged(reference(p),p)
const scopedPoints = computed(() => {
  const words = normalize(query.value).split(/\s+/).filter(Boolean)
  return (grouped.value ?? channelPoints.value).filter(point =>
    (!device.value || device.value === deviceCode(point)) &&
    (!exactPoint.value || exactPoint.value === point.id) &&
    words.every(word => normalize([point.device,point.name,point.id,point.gatewayId].join(' ')).includes(word)))
})
const qualityCounts = computed(() => filters.map(option => ({ ...option,
  count: option.id === 'all' ? scopedPoints.value.length : scopedPoints.value.filter(p => p.quality === option.id).length,
})))
const reason = ref<StaleReason | ''>('')
const reasons = computed(() => reasonCounts(scopedPoints.value))
watch([quality, device, category], () => { reason.value = '' })
const filtered = computed(() => scopedPoints.value.filter(point =>
  (quality.value === 'all' || point.quality === quality.value) &&
  (quality.value !== 'stale' || !reason.value || reason.value === point.staleReason)))
const sampleTime = (p: Point) => lastReading(p)?.time ?? 0
const changed = computed(() => snapshot.value && !props.telemetryError ? filtered.value.filter(differs) : [])
const visiblePoints = computed(() => {
  const rows = [...(snapshot.value && changedOnly.value ? changed.value : filtered.value)]
  const sort = pointSort.value
  if (sort) rows.sort((a, b) => sort.direction * (sort.key === 'time' ? sampleTime(a) - sampleTime(b) : a[sort.key].localeCompare(b[sort.key], 'zh-CN', { numeric: true })))
  else if (customOrder) rows.sort((a,b) => pointOrder(a,b,prefs))
  return rows
})
const { current, open, showing, narrow, inspect } = useReadingInspection(visiblePoints,
  () => visiblePoints.value.find(p => p.quality==='alarm') ?? visiblePoints.value[0])
// Keep the inspector's three-phase comparison independent of the text filter.
const relatedId = ref('')
const reviewed = computed(() => rows.value.find(p => p.id === relatedId.value) ?? current.value)
watch([query, quality, reason, device, exactPoint, () => gateway.value?.gatewayId, category, changedOnly, open], () => { relatedId.value = '' })
function chooseReading(point:Point) {
  if(visiblePoints.value.some(p => p.id === point.id)) {
    relatedId.value = ''
    inspect(point)
  } else relatedId.value = point.id
}
function exportSnapshot() {
  if (!visiblePoints.value.length || !props.timestamp || props.telemetryError) return
  const date = (p?: Point) => p && isValidPoint(p) ? siteDateTime(p.time,true) : ''
  const value = (p?: Point) => p && isValidPoint(p) ? p.value : null
  const base = snapshot.value
  const historyHeader = windowRows.value ? ['统计截止（北京）','5分钟样本数','最小值','最大值','均值','开关变位次数'] : []
  downloadReportCsv([
    ['设备','测点','编号','单位','采样时间（北京）','实测值','质量', ...historyHeader, ...(base ? ['基准采样时间（北京）','基准值','基准质量','变化量 / 变位'] : []),
      '采集来源','网关编号','失效原因','最近有效采样（北京）','最近有效实测值'],
    ...visiblePoints.value.map(p => {
      const previous = reference(p), w = stats(p), last = lastReading(p)
      const extra = windowRows.value ? [siteDateTime(observations.value!.end,true),w?.count ?? 0,
        isAnalog(p) ? w?.min ?? null : null,isAnalog(p) ? w?.max ?? null : null,isAnalog(p) ? w?.mean ?? null : null,
        !isAnalog(p) ? w?.changes ?? null : null] : []
      return [p.device,p.name,p.id,p.unit,date(p),value(p),qualityText(p),...extra,...(base ?
        [date(previous),value(previous),previous ? qualityText(previous) : '',readingChange(previous,p) ?? ''] : []),
        origin.value, p.gatewayId ?? pointDelivery(p, props.delivery)?.gatewayId ?? '', p.quality === 'stale' ? reasonLabel(p.staleReason ?? null) : '',
        last ? siteDateTime(last.time,true) : '', last?.value ?? null]
    }),
  ], '实时测点-' + props.timestamp + '.csv')
}
const pointDirectoryMessage = computed(() => props.telemetryError ? '连接中断，暂时无法读取测点' :
  props.timestamp ? '暂无测点数据' : '正在获取测点数据…')

function sortBy(key: 'name' | 'device' | 'time') {
  updateRouteQuery({ sort: key, dir: pointSort.value?.key === key && pointSort.value.direction === 1 ? 'desc' : null })
}

function chooseGateway(id: string) {
  category.value = ''
  reason.value = ''
  updateRouteQuery({ gateway: id || null, device: null, point: null })
}

function resetFilters() {
  changedOnly.value = false
  category.value = ''
  reason.value = ''
  updateRouteQuery({ q:null, quality:null, device:null, point:null, gateway:null })
}

function chooseDevice(name: string) {
  category.value = ''
  updateRouteQuery({ device: name || null, point: null })
  if (window.matchMedia('(max-width: 560px)').matches) treeVisible.value = false
}

function canLocate(point: Point) {
  return Boolean(props.doc && findPointItem(props.doc, point.id))
}

</script>

<template>
  <CalculatedPoints v-if="calculated" :points="rows" :telemetry-error="telemetryError" />
  <main v-else class="business-page points-layout" :class="{ 'tree-hidden': !treeVisible, inspecting: showing && !narrow }">
    <aside v-if="treeVisible" class="business-surface device-tree" id="point-device-tree" aria-label="测点设备树">
      <div class="tree-title">
        <Boxes :size="17" /><h2>设备目录</h2>
        <button type="button" class="icon-button" title="收起设备目录" aria-label="收起设备目录" aria-expanded="true" aria-controls="point-device-tree" @click="treeVisible = false"><PanelLeftClose :size="16" /></button>
      </div>
      <div class="tree-body">
        <div class="tree-root">
          <button type="button" class="icon-button branch-toggle" :title="devicesOpen ? '折叠设备' : '展开设备'" :aria-label="devicesOpen ? '折叠设备' : '展开设备'" :aria-expanded="devicesOpen" aria-controls="point-device-list" @click="devicesOpen = !devicesOpen">
            <ChevronDown v-if="devicesOpen" :size="15" /><ChevronRight v-else :size="15" />
          </button>
          <button type="button" class="all-devices business-option" :aria-pressed="!device && !exactPoint" @click="chooseDevice('')"><Server :size="16" />全部设备 <small>{{ channelPoints.length }}</small></button>
        </div>
        <div v-show="devicesOpen" id="point-device-list" class="tree-branches">
          <button v-for="entry in devices" :key="entry.code" :title="entry.name + ' · ' + entry.code" type="button" class="business-option" :aria-pressed="device === entry.code" @click="chooseDevice(entry.code)">
            <Server :size="15" /><span><SearchHit :text="entry.name" :query="query" /></span>
            <small :class="{alarm:entry.alarm,stale:entry.stale&&!entry.alarm}" :title="entry.count+' 个测点，越限 '+entry.alarm+'，失效 '+entry.stale">
              <i v-if="entry.alarm || entry.stale" class="quality-dot" :class="entry.alarm?'alarm':'stale'" />{{ entry.count }}
            </small>
          </button>
          <p v-if="!devices.length" class="empty-panel">{{ pointDirectoryMessage }}</p>
        </div>
      </div>
    </aside>

    <section class="business-surface points-main" aria-labelledby="points-title">
      <header class="points-header">
        <div class="points-heading">
          <button v-if="!treeVisible" type="button" class="icon-button" title="展开设备目录" aria-label="展开设备目录" aria-expanded="false" aria-controls="point-device-tree" @click="treeVisible = true"><PanelLeftOpen :size="17" /></button>
          <h1 id="points-title">实时测点</h1>
          <button v-if="access" type="button" class="calculated-link" @click="updateRouteQuery({tab:'calculated'}, {replace:false})"><Sigma :size="15" />虚拟测点</button>
        </div>
        <div class="points-control">
          <select class="measure-filter" v-model="category" aria-label="测量类型">
            <option value="">全部类型</option>
            <option v-for="group in groups" :value="group.name" :key="group.name">{{ group.name }} · {{ group.rows.length }}</option>
          </select>
          <label class="search-field"><Search :size="16" /><input v-model="query" type="search" aria-label="搜索设备或测点" placeholder="搜索设备、测点或编号" /></label>
          <button type="button" class="point-action" :disabled="telemetryError || !timestamp || !points.length" @click="capture">{{ snapshot ? '重设基准' : '记录基准' }}</button>
          <button type="button" class="point-action" :disabled="telemetryError || !timestamp || !visiblePoints.length" @click="exportSnapshot">导出 CSV</button>
        </div>
      </header>
      <GatewayScope :points="rows" :delivery="delivery" :error="telemetryError" :selected="gateway?.gatewayId ?? ''" @select="chooseGateway" />
      <div class="points-context">
        <div class="quality-options business-segments" role="group" aria-label="质量筛选">
          <button v-for="option in qualityCounts" :key="option.id" type="button" :aria-pressed="quality===option.id" :class="option.id" @click="quality=option.id">
            {{ option.id === 'all' ? '全部' : option.name }} <b :class="{abnormal:option.count>0}">{{ option.count }}</b>
          </button>
        </div>
        <select v-if="quality === 'stale' && (reasons.size || reason)" v-model="reason" class="measure-filter" aria-label="失效原因筛选">
          <option value="">全部失效原因</option>
          <option v-if="reason && !reasons.has(reason)" :value="reason">{{ reasonLabel(reason) }} · 0</option>
          <option v-for="[key, n] in reasons" :key="key" :value="key">{{ reasonLabel(key) }} · {{ n }}</option>
        </select>
        <span v-if="device || exactPoint">{{ devices.find(entry => entry.code === device)?.name || device || exactPoint }}</span>
        <button v-if="pointSort && customOrder" type="button" @click="updateRouteQuery({ sort:null, dir:null })">恢复偏好排序</button>
        <span v-if="!pointSort && prefs.priority==='abnormal'">异常优先</span>
        <span v-if="!pointSort && prefs.priority==='pinned'">关注置顶 · {{ visiblePoints.filter(isPinned).length }}</span>
        <span v-if="telemetryError" role="status">{{ timestamp && sourceBadge(origin) ? origin + ' · ' : '' }}采集连接中断</span>
        <span v-else-if="timestamp" :title="gateway?.gatewayId ?? (delivery?.channels?.length ? undefined : delivery?.gatewayId)"><template v-if="sourceBadge(origin)">{{ origin }} · </template>快照 {{ gateway ? gateway.sentAt ? siteDateTime(gateway.sentAt, true).slice(11) : '—' : siteDateTime(timestamp, true).slice(11) }}</span>
        <button v-if="current && !showing && !narrow" type="button" @click="inspect(current)">测点速览</button>
        <button v-if="exactPoint" type="button" @click="updateRouteQuery({ point: null })">取消测点筛选</button>
      </div>
      <div v-if="snapshot" class="baseline">
        <span>基准 {{ siteDateTime(snapshot.time,true).slice(11) }}</span>
        <button type="button" :disabled="telemetryError" :aria-pressed="changedOnly" @click="changedOnly=!changedOnly">只看变化 {{ changed.length }} / {{ filtered.length }}</button>
        <button type="button" @click="discard">清除基准</button>
      </div>
      <div class="point-table-wrap" tabindex="0" aria-label="测点列表">
        <table class="point-table" :class="{comparing: snapshot}">
          <thead><tr>
            <th v-for="column in [{key: 'name', label: '测点名称'}, {key: 'device', label: '设备'}] as const" :key="column.key" scope="col" :aria-sort="pointSort?.key === column.key ? (pointSort.direction === 1 ? 'ascending' : 'descending') : undefined">
              <button type="button" @click="sortBy(column.key)">{{ column.label }} <component :is="pointSort?.key === column.key ? (pointSort.direction === 1 ? ArrowUp : ArrowDown) : ArrowUpDown" :size="13" /></button>
            </th>
            <th scope="col">实时值</th><template v-if="snapshot"><th class="ref-reading" scope="col">基准值</th><th class="diff-reading" scope="col">变化量</th></template><th scope="col">质量</th>
            <th v-if="windowRows" scope="col" class="stats-range">5 分钟趋势<span> / 范围</span></th>
            <th v-if="windowRows" scope="col" class="stats-mean">均值 / 样本</th>
            <th scope="col" class="point-time" :aria-sort="pointSort?.key === 'time' ? (pointSort.direction === 1 ? 'ascending' : 'descending') : undefined">
              <button type="button" @click="sortBy('time')"><span><i class="time-prefix">有效</i>采样时间</span><component :is="pointSort?.key === 'time' ? (pointSort.direction === 1 ? ArrowUp : ArrowDown) : ArrowUpDown" :size="13" /></button>
            </th>
            <th scope="col" class="drawing">运行图</th>
          </tr></thead>
          <tbody>
            <tr v-row-selection v-for="point in visiblePoints" :key="point.id" :data-runtime-point="point.id" :class="{focused:showing && current?.id===point.id}">
              <th scope="row"><button type="button" data-row-select class="pick-point" :aria-pressed="showing && current?.id===point.id" @click="chooseReading(point)"><strong><SearchHit :text="point.name" :query="query" /></strong><small><SearchHit :text="point.id" :query="query" /></small></button></th>
              <td class="point-device"><SearchHit :text="point.device" :query="query" /><small v-if="!gateway && point.gatewayId && delivery?.channels?.length"><SearchHit :text="point.gatewayId" :query="query" /></small></td>
              <td class="measure-value" :class="point.quality">{{ isValidPoint(point) ? formatValue(point) : '—' }}</td>
              <template v-if="snapshot">
                <td class="baseline-reading ref-reading">{{ reference(point) ? formatValue(reference(point)!) : '—' }}<small v-if="reference(point) && reference(point)!.quality!==point.quality">{{ qualityText(reference(point)!) }}</small></td>
                <td class="baseline-reading diff-reading" :class="{changed:differs(point)}">{{ telemetryError ? '—' : readingChange(reference(point),point) ?? '—' }}</td>
              </template>
              <td class="point-quality"><span class="point-badge" :class="point.quality"><i class="quality-dot" :class="point.quality" />{{ qualityText(point) }}</span>
                <small v-if="point.quality === 'stale'">{{ reasonLabel(point.staleReason ?? null) }}</small>
              </td>
              <td v-if="windowRows" class="stats-range"><PointWindow :point="point" :stats="stats(point)" /></td>
              <td v-if="windowRows" class="stats-mean">
                {{ isAnalog(point) && stats(point) ? pointNumber(point.id, stats(point)!.mean) : '—' }}
                <small>{{ stats(point)?.count ?? 0 }} 次</small>
              </td>
              <td class="point-time"><ReadingSample :point="point" :timestamp="timestamp" /></td>
              <td class="drawing">
                <a v-if="canLocate(point)" class="locate-link" :href="liveHref(point.id)" :aria-label="`定位${point.device} ${point.name}`" @click="followLink($event, liveHref(point.id), { returnTo: pointsHref })"><Crosshair :size="15" />定位</a>
                <span v-else class="no-location">{{ doc ? '未绑定图元' : '画面不可用' }}</span>
              </td>
            </tr>
          </tbody>
        </table>
        <div v-if="!visiblePoints.length" class="point-empty" role="status">
          <Search v-if="props.points.length" :size="21" aria-hidden="true" />
          <p>{{ telemetryError ? pointDirectoryMessage : snapshot && changedOnly && filtered.length ? '暂无变化' : props.points.length ? '没有匹配的测点' : pointDirectoryMessage }}</p>
          <button v-if="props.points.length" type="button" class="button outline" @click="resetFilters">重置筛选</button>
        </div>
      </div>
    </section>
    <ReadingDock v-if="showing && reviewed" source="points" :point="reviewed" :points="rows" :narrow="narrow" :telemetry-error="telemetryError" @choose="chooseReading" @close="open=false" />
  </main>
</template>

<style scoped>
.point-device small { display: block; font-size: 12px; color: var(--theme-text-muted); }
.points-layout { display: grid; grid-template-columns: 192px minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); gap: var(--business-section-gap); min-height: 0; overflow: hidden; color: var(--business-ink); background: var(--business-bg); }
.points-layout.tree-hidden { grid-template-columns: minmax(0, 1fr); }
.device-tree, .points-main { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
.tree-title { display: flex; align-items: center; gap: 7px; min-height: 48px; padding: 0 12px; border-bottom: 1px solid var(--business-line); color: var(--business-muted); }
.tree-title h2 { flex: 1; margin: 0; font-size: 14px; color: var(--business-ink); }
.tree-body { overflow: auto; scrollbar-width: thin; padding: 8px; }
.tree-root { display: flex; align-items: center; gap: 2px; }
.tree-root .branch-toggle { flex: none; width: 23px; }
.tree-root .all-devices, .tree-branches button { display: flex; align-items: center; gap: 6px; width: 100%; min-height: 32px; padding: 0 8px; border: 0; text-align: left; }
.tree-root small, .tree-branches small { color: var(--business-muted); margin-left: auto; font-size: 12px; }
.tree-branches { display: grid; grid-template-columns: minmax(0,1fr); gap: 4px; margin: 4px 0 4px 12px; padding-left: 4px; border-left: 1px solid var(--business-line); }
.tree-branches button, .tree-root .all-devices { min-width: 0; }
.tree-branches small, .tree-branches svg { flex: none; }
.tree-branches button span { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.points-header, .points-heading, .points-control, .points-context { display: flex; align-items: center; gap: 8px; }
.points-header { justify-content: space-between; flex-wrap: wrap; padding: var(--business-header-space); }
.points-heading, .points-heading h1 { align-self: start; }
.calculated-link { display: inline-flex; align-items: center; gap: 4px; min-height: 32px; white-space: nowrap; font-size: 13px; border: 0; color: var(--business-blue); background: transparent; }
.calculated-link:hover { text-decoration: underline; text-underline-offset: 3px; }
.points-control { flex-wrap: wrap; }
.search-field, .quality-filter select { display: flex; align-items: center; gap: 6px; min-height: 36px; padding: 0 8px; border: 1px solid var(--theme-border); border-radius: var(--business-control-radius); color: var(--business-ink); background: var(--theme-row); }
.search-field input { width: clamp(145px, 18vw, 215px); padding: 3px 0; border: 0; background: none; color: inherit; }
.quality-filter select { font: inherit; }
.points-context { padding: 0 12px 8px; color: var(--business-muted); min-height: 31px; font-size: 13px; }
.points-context{flex-wrap:wrap}
.points-context>button{border:0;background:none;color:var(--business-blue)}
.points-context>span:last-of-type{margin-left:auto}
.points-layout.inspecting { grid-template-columns:clamp(158px,12vw,235px) minmax(0,1fr) clamp(334px,25vw,500px) }
.points-layout.tree-hidden.inspecting { grid-template-columns:minmax(0,1fr) clamp(334px,25vw,500px) }
.quality-options button.alarm:has(.abnormal) b{color:var(--business-error)}
.baseline{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 12px;border-top:1px solid var(--business-line);font-size:13px}
.baseline button,.point-action{padding:6px 9px;color:var(--business-ink);border:1px solid var(--theme-border);background:var(--theme-row);border-radius:var(--business-control-radius);white-space:nowrap}
.point-action{min-height:36px}
.point-action:disabled{opacity:.5}
.baseline button[aria-pressed=true],.point-action:enabled:hover,.baseline button:hover{color:var(--business-blue);border-color:var(--business-blue)}
.baseline button:last-of-type{margin-left:auto}
.baseline-reading{white-space:nowrap;color:var(--business-muted)}
.baseline-reading small{display:block}
.baseline-reading.changed{color:var(--business-blue);font-weight:600}
.point-table .pick-point{border:0;background:none;color:inherit;text-align:left;padding:0;font:inherit;display:block;width:100%}
.pick-point:is(:hover,[aria-pressed=true]) strong{color:var(--business-blue);text-decoration:underline;text-underline-offset:2px}
.point-table .focused{background:var(--theme-accent-soft);box-shadow:inset 3px 0 var(--business-blue)}
@media(max-width:1650px){.inspecting .point-table :is(th,td){padding-inline:7px;font-size:13px}.inspecting .search-field input{width:155px}.points-layout.inspecting{gap:7px}.inspecting .tree-body{padding-inline:3px}.inspecting .tree-branches{margin-left:5px}.inspecting .tree-branches button{padding-inline:3px}}
@media(max-width:620px){.points-control{gap:4px}.points-control .point-action{padding-inline:6px;font-size:12px}.points-context{gap:4px}.points-control .search-field input{width:95px}.points-control .search-field{flex:1;min-width:95px}}
.point-table-wrap { min-height: 0; overflow: auto; }
.point-table { width: 100%; min-width: 530px; border-spacing: 0; text-align: left; }
.point-table :is(th, td) { padding: 8px 16px; border-bottom: 1px solid var(--business-rule); }
.point-table thead { position: sticky; top: 0; z-index: 1; background: var(--theme-surface-muted); color: var(--theme-text-muted); white-space: nowrap; font-size: 12px; }
.point-table thead button { display: inline-flex; align-items: center; gap: 4px; padding: 0; border: 0; background: transparent; color: inherit; font-weight: 600; }
.point-table thead button:hover { color: var(--business-blue); }
.point-table tbody tr:hover { background: var(--business-hover); }
.point-table tbody th small { display: block; margin-top: 3px; color: var(--business-muted); font-weight: 400; font-size: 12px; }
.measure-value, .point-time { font-variant-numeric: tabular-nums; white-space: nowrap; }
.point-table :is(th,td):nth-child(3) { text-align: right; }
.measure-value.good { color: var(--business-ink); }
.measure-value.alarm, .point-badge.alarm { color: var(--business-error); }
.point-badge { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
.point-badge.good { color: var(--business-good); }
.point-quality small { display:block; font-size:12px; color:var(--theme-warning); overflow-wrap:anywhere }
.point-badge.stale, .measure-value.stale, .no-location, .point-time { color: var(--business-muted); }
.locate-link { display: inline-flex; align-items: center; gap: 5px; color: var(--business-blue); white-space: nowrap; }
.locate-link:hover { text-decoration: underline; }
.point-empty { min-height: 100px; display: grid; align-content: center; justify-items: center; color: var(--business-muted); }
@media (max-width: 1150px) { .points-layout { grid-template-columns: 150px minmax(0, 1fr); } }
@media (max-width: 760px) { .points-layout { gap: 8px; } }
@media (max-width: 560px) {
  .points-layout { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
  .points-layout.tree-hidden { grid-template-rows: minmax(0, 1fr); }
  .device-tree { max-height: min(205px, 30dvh); }
  .points-header { padding: 8px; }
  .points-context, .point-table :is(th, td) { padding-inline: 8px; }
  .points-control { width: 100%; }
  .search-field { flex: 1; min-width: 0; }
  .search-field input { width: 100%; min-width: 0; }
}
</style>
<style scoped src="./point-window.css"></style>
