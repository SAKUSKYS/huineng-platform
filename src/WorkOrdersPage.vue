<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import './business-page.css'
import { computed, ref, watch } from 'vue'
import { ChevronLeft, ChevronRight, Download, Plus, RefreshCw, Search } from 'lucide-vue-next'
import OpsQueue from './OpsQueue.vue'
import { hoursText, opsSearch, workHours, workQueues } from './operationsQueue'
import { downloadReportCsv } from './energy'
import { siteDate, siteDateTime } from './energyCalendar'
import { alarmLevelNames } from './alarmLevels'
import { useAutomationStore } from './automationStore'
import OpsDialog from './OpsDialog.vue'
import ServiceTicketsPanel from './ServiceTicketsPanel.vue'
import WorkOrderDetails from './WorkOrderDetails.vue'
import WorkOrderForm from './WorkOrderForm.vue'
import { followLink, navigateTo, routeHref, updateRouteQuery } from './navigation'
import { allows } from './permissions'
import { session } from './session'
import { clockTime, stamp } from './useMonitoringFeed'
import { useWorkOrdersFeed } from './useOperationFeeds'
import { opsFilter, priorities, useOpsDetailRoute, workStates, type WorkDetails, type WorkFeed } from './useOperations'

const { query, detailHref, openDetail, closeDetail } = useOpsDetailRoute('workorders', 'order', 'new', 'automationDraft')
const { data, pending, error, updatedAt, refresh } = useWorkOrdersFeed()
const sourceLabels = { alarm: '告警创建', inspection: '巡检转单', manual: '手动创建' } as const
const device = opsFilter(query, 'device')
const status = opsFilter(query, 'status', Object.keys(workStates))
const priority = opsFilter(query, 'priority', Object.keys(priorities))
const source = opsFilter(query, 'source', Object.keys(sourceLabels))
const search = opsFilter(query, 'q')
const assignee = opsFilter(query, 'assignee')
const queue = opsFilter(query, 'queue', ['open','urgent','mine','aged','unassigned','done'])
const sort = opsFilter(query, 'sort', ['oldest','priority','longest'])
const page = ref(1)
const pageSize = 12
const orderId = computed(() => query.value.get('order') ?? '')
const creating = computed(() => allows('workorders.manage') && query.value.get('new') === '1')
const automation = useAutomationStore(session)
const automationDraftId = computed(() => query.value.get('automationDraft') ?? '')
const automationEntry = computed(() => creating.value && automationDraftId.value && allows('alarms.view')
  ? automation.history.value.executions.find(item => item.id === automationDraftId.value && item.draft) : undefined)
const serviceTab = computed(() => query.value.get('tab') === 'service' && !orderId.value && !creating.value)
const serviceNew = computed(() => query.value.get('serviceNew') === '1' && allows('workorders.manage'))
const internalHref = computed(() => tabHref(false))
const serviceHref = computed(() => tabHref(true))
const serviceNewHref = computed(() => tabHref(true, true))
defineOptions({ inheritAttrs: false })

function tabHref(service: boolean, newOrder = false) {
  const params = new URLSearchParams(query.value)
  for (const key of ['tab', 'serviceNew', 'order', 'new', 'automationDraft']) params.delete(key)
  if (service) params.set('tab', 'service')
  if (newOrder) params.set('serviceNew', '1')
  return routeHref('workorders', params)
}

const orders = computed(() => data.value?.orders ?? [])
const devices = computed(() => [...new Set([...(data.value?.devices ?? []), ...orders.value.map(order => order.device), device.value].filter(Boolean))])
const now = computed(() => updatedAt.value ?? Date.now())
const names = computed(() => [session.value?.user?.name, session.value?.user?.username].filter((x): x is string => Boolean(x)))
const assigned = computed(() => [...new Set([...orders.value.map(o => o.assignee.trim()),assignee.value].filter(Boolean))])
function counts(keys: string[]) {
  const result = new Map<string,number>()
  for (const key of keys) result.set(key,(result.get(key) ?? 0)+1)
  return result
}
const byDevice = computed(() => counts(orders.value.map(o => o.device)))
const byOwner = computed(() => counts(orders.value.map(o => o.assignee.trim())))
const matching = computed(() => {
  const matches = opsSearch(search.value)
  return orders.value.filter(order =>
    (!device.value || order.device === device.value) &&
    (!assignee.value || order.assignee.trim() === assignee.value) &&
    (!status.value || order.status === status.value) &&
    (!priority.value || order.priority === priority.value) &&
    (!source.value || source.value === orderSource(order)) &&
    matches(order.id, order.title, order.assignee || '未指派', order.device, order.alarmId, order.inspectionRecordId,
      sourceLabels[orderSource(order)], priorities[order.priority], workStates[order.status]),
  )
})
const groups = computed(() => workQueues(matching.value,now.value,names.value))
const summary = computed(() => groups.value.map(item => ({...item,count:item.rows.length})))
const activeQueue = computed(() => groups.value.find(g => g.key === queue.value) ?? groups.value[0])
const filtered = computed(() => {
  const result = [...activeQueue.value.rows]
  if (sort.value === 'oldest') return result.sort((a,b) => a.createdAt - b.createdAt)
  if (sort.value === 'priority') {
    const rank = { urgent:0, high:1, normal:2, low:3 }
    return result.sort((a,b) => rank[a.priority] - rank[b.priority] || a.createdAt - b.createdAt)
  }
  if (sort.value === 'longest') return result.sort((a,b) => (workHours(b,now.value) ?? -1) - (workHours(a,now.value) ?? -1))
  return result
})
const filters = [device, status, priority, source, search, assignee, queue, sort]
function reset() {
  updateRouteQuery({device:null,status:null,priority:null,source:null,q:null,assignee:null,queue:null,sort:null})
}
function download() {
  downloadReportCsv([
    ['工单编号','标题','设备','优先级','状态','负责人','来源','创建时间（北京时间）','完工时间','最近更新','历时 h','快照时间'],
    ...filtered.value.map(o => [o.id,o.title,o.device,priorities[o.priority],workStates[o.status],o.assignee,
      sourceLabels[orderSource(o)],siteDateTime(o.createdAt,true),o.completedAt ? siteDateTime(o.completedAt,true) : '',
      siteDateTime(o.updatedAt,true),workHours(o,now.value),siteDateTime(now.value,true)]),
  ],'内部工单-' + siteDate(now.value) + '.csv')
}
function orderSource(order: WorkDetails | WorkFeed['orders'][number]) {
  if (order.alarmId) return 'alarm'
  return order.inspectionRecordId ? 'inspection' : 'manual'
}
const pageCount = computed(() => Math.max(1, Math.ceil(filtered.value.length / pageSize)))
const rows = computed(() => filtered.value.slice((page.value - 1) * pageSize, page.value * pageSize))
watch(filters, () => { page.value = 1 })
watch(pageCount, count => { page.value = Math.min(page.value, count) })

function saved(order: WorkDetails) {
  void refresh()
  navigateTo(detailHref({ order: order.id }), { replace: true })
}
</script>

<template>
  <main class="business-page ops-list-page work-view" aria-labelledby="work-title">
    <header class="work-heading">
      <h1 id="work-title">工单中心</h1>
      <div v-if="!serviceTab" class="work-actions">
        <span class="work-sync" :class="{ failed: error }" aria-live="polite">
          {{ error ? (data ? '刷新失败 · 保留上次记录' : '同步失败') : updatedAt ? `更新于 ${clockTime(updatedAt)}` : '等待同步' }}
        </span>
        <button class="ops-button" type="button" :disabled="pending" @click="refresh"><RefreshCw :size="15" />刷新</button>
        <button class="ops-button" type="button" :disabled="!filtered.length" @click="download"><Download :size="15" />导出 CSV</button>
        <template v-if="allows('workorders.manage')">
          <a class="ops-button" :href="detailHref({ new: '1' })" @click="openDetail($event, { new: '1' })"><Plus :size="15" />新建工单</a>
          <a class="ops-button ops-primary" :href="serviceNewHref" @click="followLink($event, serviceNewHref)">向汇能提单</a>
        </template>
      </div>
    </header>

    <nav class="work-tabs" aria-label="工单类型">
      <a :href="internalHref" :aria-current="!serviceTab ? 'page' : undefined" @click="followLink($event, internalHref)">内部工单</a>
      <a :href="serviceHref" :aria-current="serviceTab ? 'page' : undefined" @click="followLink($event, serviceHref)">汇能服务工单</a>
    </nav>

    <ServiceTicketsPanel v-if="serviceTab" :start-new="serviceNew" :read-only="!allows('workorders.manage')" />
    <section v-else class="business-surface work-panel" aria-label="工单列表">
      <div class="work-filters" aria-label="工单筛选">
        <label class="work-search"><Search :size="16" /><input v-model="search" type="search" aria-label="搜索工单" placeholder="编号、设备、负责人，空格组合"></label>
        <select v-model="device" aria-label="设备筛选">
          <option value="">全部设备</option><option v-for="name in devices" :key="name" :value="name">{{ name }} ({{ byDevice.get(name) || 0 }})</option>
        </select>
        <select v-model="assignee" aria-label="负责人筛选">
          <option value="">全部负责人</option><option v-for="name in assigned" :key="name" :value="name">{{ name }} ({{ byOwner.get(name) || 0 }})</option>
        </select>
        <select v-model="status" aria-label="状态筛选">
          <option value="">全部状态</option><option v-for="(label, key) in workStates" :key="key" :value="key">{{ label }}</option>
        </select>
        <select v-model="priority" aria-label="优先级筛选">
          <option value="">全部优先级</option><option v-for="(label, key) in priorities" :key="key" :value="key">{{ label }}</option>
        </select>
        <select v-model="source" aria-label="来源筛选">
          <option value="">全部来源</option><option v-for="(label, key) in sourceLabels" :key="key" :value="key">{{ label }}</option>
        </select>
        <select v-model="sort" aria-label="工单排序">
          <option value="">默认排序</option><option value="oldest">最早创建</option><option value="priority">优先级最高</option><option value="longest">历时最长</option>
        </select>
        <button class="ops-button" :disabled="!filters.some(f => f.value)" @click="reset">清除筛选</button>
      </div>
      <OpsQueue v-if="data" title="内部工单队列" :items="summary" :active="activeQueue.key" @select="queue = $event" />
      <div v-if="rows.length" class="work-table-scroll" tabindex="0" role="region" aria-label="工单列表表格">
        <table class="work-table">
          <thead><tr><th scope="col">工单编号 / 标题</th><th scope="col">设备</th><th scope="col">优先级</th><th scope="col">状态</th><th scope="col">负责人</th><th scope="col">来源</th><th scope="col">最近更新</th><th scope="col">历时 h</th><th scope="col">操作</th></tr></thead>
          <tbody>
            <tr v-for="order in rows" :key="order.id" :data-work-order-id="order.id" :data-work-order-status="order.status">
              <td><strong><a class="detail-link" data-quiet :href="detailHref({ order: order.id })" @click="openDetail($event, { order: order.id })"><SearchHit :text="order.title" :query="search" /></a></strong><code><SearchHit :text="order.id" :query="search" /></code></td>
              <td><SearchHit :text="order.device" :query="search" /></td>
              <td><span class="work-tag" :class="order.priority"><SearchHit :text="priorities[order.priority]" :query="search" /></span></td>
              <td><span class="work-state" :class="order.status"><i /><span><SearchHit :text="workStates[order.status]" :query="search" /></span></span></td>
              <td><SearchHit :text="order.assignee || '未指派'" :query="search" /></td>
              <td><span class="work-alarm-source"><span><SearchHit :text="sourceLabels[orderSource(order)]" :query="search" /></span><span v-if="order.alarmLevel" class="alarm-level-tag" :data-alarm-level="order.alarmLevel">{{ alarmLevelNames[order.alarmLevel] }}</span></span></td>
              <td><time :datetime="new Date(order.updatedAt).toISOString()">{{ stamp(order.updatedAt) }}</time></td>
              <td :class="{aged:order.status !== 'completed' && (workHours(order,now) ?? 0)>24}" :title="'创建 ' + stamp(order.createdAt)">{{ hoursText(workHours(order,now)) }}</td>
              <td><a class="work-link" :href="detailHref({ order: order.id })" @click="openDetail($event, { order: order.id })">查看详情</a></td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="work-empty" role="status">
        {{ !data ? (error ? '无法读取工单' : '正在读取工单') : orders.length ? '没有符合筛选条件的工单' : '暂无工单' }}
      </div>
      <footer v-if="data" class="work-footer">
        <span aria-live="polite">共 {{ filtered.length }} 单</span>
        <div v-if="pageCount > 1" class="work-pagination">
          <button class="ops-button" type="button" aria-label="上一页" :disabled="page === 1" @click="page--"><ChevronLeft :size="15" /></button>
          <span>{{ page }} / {{ pageCount }}</span>
          <button class="ops-button" type="button" aria-label="下一页" :disabled="page === pageCount" @click="page++"><ChevronRight :size="15" /></button>
        </div>
      </footer>
    </section>

    <OpsDialog v-if="creating" title="新建工单" @close="closeDetail">
      <p v-if="error && !data" class="ops-error" role="alert">无法读取设备，刷新工单中心后重试。</p>
      <p v-if="automationEntry" class="ops-muted">已带入本机联动草稿，可编辑后自行保存。</p>
      <p v-else-if="automationDraftId" class="ops-muted">此联动草稿在当前账号与浏览器中不可用。</p>
      <WorkOrderForm :key="automationDraftId || 'new'" :devices="data?.devices" :initial-device="automationEntry?.draft?.device ?? device"
        :initial-title="automationEntry?.draft?.title" :initial-description="automationEntry?.draft?.description"
        :initial-priority="automationEntry?.level === 3 ? 'urgent' : automationEntry?.level === 2 ? 'high' : undefined" @saved="saved" @cancel="closeDetail" />
    </OpsDialog>
    <WorkOrderDetails v-else-if="orderId" :key="orderId" :order-id="orderId" @changed="refresh" @close="closeDetail" />
  </main>
</template>

<style scoped>
.work-tabs { display: flex; flex-wrap: wrap; gap: 4px 16px; margin-block-end: var(--business-section-gap); border-block-end: 1px solid var(--business-rule); }
.work-tabs a { display: inline-flex; align-items: center; min-height: 34px; padding-inline: 8px; border-block-end: 2px solid transparent; color: var(--theme-text-muted); }
.work-tabs a[aria-current] { border-color: var(--theme-link); color: var(--theme-link); font-weight: 650; }
.work-tabs a:hover { color: var(--theme-link); }
.work-view .work-table { min-width:910px }
.aged { color:var(--theme-warning) }
.work-table td:nth-child(8) { white-space:nowrap; text-align:right }
.work-view .work-search { flex-basis:200px }
</style>
<style scoped src="./opsQueueMobile.css"></style>
