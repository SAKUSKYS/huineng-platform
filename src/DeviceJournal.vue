<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import { computed, ref, watch } from 'vue'
import { siteDateTime } from './energyCalendar'
import { deviceJournal, filterJournal, type JournalEntry } from './deviceJournal'
import { demoOperations } from './operationsHandover'
import { allows, canOpen, canReadHistory } from './permissions'
import { session } from './session'
import { parkSite } from './siteInventory'
import { routeHref, updateRouteQuery, useMonitorQuery } from './navigation'
import { useAlarmFeed } from './useMonitoringFeed'
import { useInspectionRecordsFeed, useWorkOrdersFeed } from './useOperationFeeds'
import { opsFilter, workStates, type WorkDetails } from './useOperations'
import DeviceTrace from './DeviceTrace.vue'
import WorkOrderDetails from './WorkOrderDetails.vue'

const props = defineProps<{ device: string; lifecycle: boolean }>()
const emit = defineEmits<{ replay: [time: number, point?: string | null] }>()
const query = useMonitorQuery()
const alarmsAllowed = computed(() => allows('alarms.view'))
const workAllowed = computed(() => allows('workorders.view'))
const visitsAllowed = computed(() => props.lifecycle && allows('inspections.view'))
const withDefects = computed(() => props.lifecycle && workAllowed.value && canOpen('defects') && session.value?.mode === 'demo')
const alarms = useAlarmFeed()
const work = useWorkOrdersFeed(workAllowed)
const visits = useInspectionRecordsFeed(visitsAllowed)
const sources = computed(() => [
  ...(alarmsAllowed.value ? [{ name: '告警', ...alarms }] : []),
  ...(workAllowed.value ? [{ name: '工单', ...work }] : []),
  ...(visitsAllowed.value ? [{ name: '巡检', ...visits }] : []),
])
const errors = computed(() => sources.value.filter(feed => feed.error.value || (!feed.pending.value && !feed.data.value)).map(feed => feed.name))
const loading = computed(() => sources.value.some(feed => feed.pending.value && !feed.data.value))
function refresh() { sources.value.forEach(feed => feed.invalidate()) }

defineExpose({ refresh })

const types = computed(() => [
  ...(alarmsAllowed.value ? [{ value: 'alarm', label: '告警' }] : []),
  ...(workAllowed.value ? [{ value: 'work', label: '工单' }] : []),
  ...(visitsAllowed.value ? [{ value: 'inspection', label: '巡检' }] : []),
  ...(withDefects.value ? [{ value: 'defect', label: '缺陷' }] : []),
])
const entries = computed(() => deviceJournal(props.device, props.lifecycle,
  alarmsAllowed.value ? alarms.data.value?.events ?? [] : [],
  workAllowed.value ? work.data.value?.orders ?? [] : [],
  visitsAllowed.value ? visits.data.value?.records ?? [] : [],
  withDefects.value ? demoOperations(parkSite).defects : []))
const kind = opsFilter(query, 'kind')
const status = opsFilter(query, 'focus')
const keyword = opsFilter(query, 'keyword')
const start = opsFilter(query, 'since')
const end = opsFilter(query, 'until')
const filtered = computed(() => filterJournal(entries.value, kind.value, status.value, keyword.value, start.value, end.value))
const pageSize = 12
const total = computed(() => filtered.value?.length ?? 0)
const pages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)))
const page = computed(() => Math.max(1, Math.min(pages.value, Math.trunc(Number(query.value.get('page'))) || 1)))
const rows = computed(() => filtered.value?.slice((page.value - 1) * pageSize, page.value * pageSize))
const expanded = computed(() => query.value.get('trace'))
const opened = ref('')
watch([kind, status, keyword, start, end], () => updateRouteQuery({ page: null, trace: null }))
function toggle(row: JournalEntry) { updateRouteQuery({ trace: expanded.value === row.key ? null : row.key }) }
function reset() { updateRouteQuery({ kind: null, focus: null, keyword: null, since: null, until: null, page: null, trace: null }) }
function saved(order: WorkDetails) {
  if (order.device === props.device && workAllowed.value) opened.value = order.id
  refresh()
}
const format = (time: number) => siteDateTime(time, true)
</script>

<template>
  <section class="business-surface journal" :aria-label="lifecycle ? '运维履历' : '告警与工单'">
    <div class="journal-filters">
      <input v-model="keyword" type="search" aria-label="搜索设备记录" placeholder="名称、编号、测点或人员" />
      <select v-model="kind" aria-label="记录类型">
        <option value="">全部类型</option>
        <option v-for="item in types" :key="item.value" :value="item.value">{{ item.label }}</option>
      </select>
      <select v-model="status" aria-label="处置进度">
        <option value="">全部进度</option>
        <option value="pending">仍需跟进</option>
        <option v-if="alarmsAllowed" value="ack">告警待确认</option>
        <option v-if="alarmsAllowed" value="active">告警未恢复</option>
        <option v-if="workAllowed" value="open">工单未完工</option>
        <option v-if="workAllowed && alarmsAllowed" value="review">完工后未恢复</option>
      </select>
      <label>起 <input v-model="start" aria-label="记录起始日期" type="date" /></label>
      <label>止 <input v-model="end" aria-label="记录截止日期" type="date" /></label>
      <button type="button" @click="reset">重置</button>
      <button type="button" @click="refresh">刷新</button>
    </div>
    <div class="journal-meta">
      <span>{{ lifecycle ? '按发生时间列出各环节，进度为当前状态' : '按告警发生或工单创建时间排序' }} · 北京时间</span>
      <span v-if="withDefects">缺陷取自本机演示记录</span>
      <span v-if="alarmsAllowed && alarms.data.value?.source === 'simulation'">仿真告警</span>
    </div>
    <p v-if="errors.length" role="status">{{ errors.join('、') }}读取失败，关联信息可能不完整或已过期。</p>
    <p v-if="!filtered" role="alert">请检查起止日期，截止日不能早于起始日。</p>
    <p v-else-if="!rows?.length" role="status">{{ loading ? '正在读取设备记录…' : errors.length ? '暂无可显示的记录' : '没有符合条件的记录' }}</p>
    <template v-else>
      <div class="journal-head journal-grid"><span>发生时间</span><span>事件</span><span>内容</span><span>当前进度</span><span>工单</span><span>操作</span></div>
      <article v-for="row in rows" :key="row.key" :data-entry="row.key" :class="{ expanded: expanded === row.key }">
        <button type="button" class="journal-grid journal-entry" :aria-expanded="expanded === row.key" @click="toggle(row)">
          <time>{{ format(row.time) }}</time><span>{{ row.action }}</span>
          <strong><SearchHit :text="row.title" :query="keyword" /><small><SearchHit :text="(row.kind === 'work' ? row.order?.assignee || '未指派' : row.alarm?.pointId || row.visit?.actor || row.defect?.assignee) ?? ''" :query="keyword" /></small></strong>
          <span :class="{ unresolved: row.pending }">{{ row.state }}</span>
          <span v-if="row.order"><SearchHit :text="row.order.id" :query="keyword" /><small v-if="row.kind !== 'work'">{{ workStates[row.order.status] }}</small></span>
          <span v-else>{{ workAllowed && (row.alarm?.workOrderId || row.visit?.workOrderId || row.defect?.workOrderId) ? '关联单未载入' : '—' }}</span>
          <span class="journal-action">{{ expanded === row.key ? '收起' : '追溯' }}</span>
        </button>
        <DeviceTrace v-if="expanded === row.key" :row="row" :can-create="workAllowed && allows('workorders.manage') && !loading && !errors.includes('工单')"
          @changed="refresh" @saved="saved" @open="opened = $event">
          <button v-if="canReadHistory()" type="button" @click="emit('replay', row.time, row.alarm?.pointId)">回看此时测点</button>
          <a v-if="row.defect && withDefects" :href="routeHref('defects', { site: parkSite, defect: row.defect.id })">缺陷详情</a>
        </DeviceTrace>
      </article>
      <footer class="journal-meta">
        <span>共 {{ total }} 条</span>
        <template v-if="pages > 1">
          <button type="button" :disabled="page === 1" @click="updateRouteQuery({ page: page - 1, trace: null })">上一页</button>
          <span>{{ page }} / {{ pages }}</span>
          <button type="button" :disabled="page === pages" @click="updateRouteQuery({ page: page + 1, trace: null })">下一页</button>
        </template>
      </footer>
    </template>
    <WorkOrderDetails v-if="opened && workAllowed" :order-id="opened" @changed="refresh" @close="opened = ''" />
  </section>
</template>

<style scoped>
.journal { min-width: 0; font-size: 13px; container: journal / inline-size; }
.journal :is(p, .journal-meta, .journal-filters, .journal-grid) { padding: var(--business-header-space); margin: 0; }
.journal-filters, .journal-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; color: var(--business-muted); }
.journal :is(input, select, button:not(.journal-entry):not(.ops-button)) { max-width: 100%; min-height: 34px; border: 1px solid var(--theme-border); border-radius: var(--business-control-radius); padding-inline: 8px; background: var(--theme-row); color: var(--business-ink); font: inherit; }
.journal button:disabled { opacity: .5; }
.journal-filters input[type=search] { width: 190px; }
.journal .journal-meta { font-size: 12px; padding-block: 6px 10px; }
.journal-meta span:first-child { margin-right: auto; }
.journal-grid { display: grid; grid-template-columns: 144px 100px minmax(135px,1fr) 128px 122px 42px; gap: 10px; align-items: center; }
.journal-head { color: var(--business-muted); background: var(--theme-surface-muted); }
.journal-entry { width: 100%; border: 0; border-top: 1px solid var(--business-rule); background: transparent; color: inherit; font: inherit; text-align: start; overflow-wrap: anywhere; }
.journal-entry:hover, .expanded .journal-entry { background: var(--business-hover); }
.journal-entry small { display: block; font-size: 12px; color: var(--business-muted); font-weight: 400; }
.journal-action, .unresolved { color: var(--business-blue); }
footer { border-top: 1px solid var(--business-rule); }
@container journal (max-width: 770px) {
  .journal-head { display: none; }
  .journal-entry { grid-template-columns: 1fr 1fr auto; gap: 6px; }
  .journal-entry time { grid-column: span 2; }
  .journal-entry strong { grid-column: 1 / -1; }
}
</style>
