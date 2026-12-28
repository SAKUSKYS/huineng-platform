<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import './business-page.css'
import { computed, ref, watch } from 'vue'
import { ChevronLeft, ChevronRight, Download, Plus, RefreshCw, Search } from 'lucide-vue-next'
import OpsDateRange from './OpsDateRange.vue'
import OpsQueue from './OpsQueue.vue'
import { opsSearch } from './operationsQueue'
import { inPeriod, inspectionReview, lateVisit } from './inspectionReview'
import { downloadReportCsv } from './energy'
import OpsDialog from './OpsDialog.vue'
import { navigateTo, routeHref, updateRouteQuery } from './navigation'
import { clockTime, useMonitoringFeed } from './useMonitoringFeed'
import { useInspectionRecordsFeed } from './useOperationFeeds'
import { opsFilter, useOpsDetailRoute, useOpsMutation, workOrderHref, type WorkDetails } from './useOperations'
import { allows } from './permissions'
import { dateInput, inspectionDate, inspectionTime, paginate, resultLabels, type InspectionRecord } from './useInspections'

defineOptions({ inheritAttrs: false })
const { query, detailHref, openDetail, closeDetail } = useOpsDetailRoute('inspection-records', 'record')
const device = opsFilter(query, 'device')
const result = opsFilter(query, 'result', Object.keys(resultLabels))
const search = opsFilter(query, 'q')
const planId = computed(() => query.value.get('plan') ?? '')
const recordId = computed(() => query.value.get('record') ?? '')
const { data, pending, error, updatedAt, refresh } = useInspectionRecordsFeed()
const detailUrl = computed(() => recordId.value ? `/api/inspection-records?id=${encodeURIComponent(recordId.value)}` : '')
const { data: record, error: detailError } = useMonitoringFeed<InspectionRecord>(detailUrl)
const { busy, error: mutationError, submit } = useOpsMutation()
const records = computed(() => data.value?.records ?? [])
const ink = computed(() => {
  const strokes = record.value?.signature
  if (!Array.isArray(strokes) || !strokes.length || strokes.length > 48) return []
  let count = 0
  for (const stroke of strokes) {
    if (!Array.isArray(stroke) || stroke.length < 4 || stroke.length % 2) return []
    count += stroke.length / 2
    if (count > 1024 || stroke.some((n, i) => !Number.isInteger(n) || n < 0 || n >= (i % 2 ? 256 : 768))) return []
  }
  return strokes.map(stroke => stroke.join(' '))
})
const from = opsFilter(query,'from')
const to = opsFilter(query,'to')
const actor = opsFilter(query,'actor')
const actors = computed(() => [...new Set(records.value.map(r => r.actor).filter(Boolean))])
const queue = opsFilter(query,'queue',['late','abnormal','unlinked','repeat','last'])
const review = computed(() => inspectionReview(records.value))
const nearby = computed(() => review.value.get(recordId.value))
const matching = computed(() => {
  const matches = opsSearch(search.value)
  return records.value.filter(entry =>
    (!planId.value || entry.planId === planId.value) &&
    (!device.value || entry.device === device.value) &&
    (!result.value || entry.result === result.value) &&
    (!actor.value || entry.actor === actor.value) &&
    inPeriod(dateInput(entry.executedAt),from.value,to.value) &&
    matches(entry.planName, entry.id, entry.note, entry.device, entry.actor, entry.checklist, entry.planId,
      entry.workOrderId, resultLabels[entry.result]),
  )
})
const groups = computed(() => {
  const abnormal = matching.value.filter(e => e.result === 'abnormal')
  const repeats = inspectionReview(abnormal)
  return [
    { key:'',label:'全部',rows:matching.value },
    { key:'late',label:'跨日补检',rows:matching.value.filter(lateVisit) },
    { key:'abnormal',label:'异常',warning:true,rows:abnormal },
    { key:'unlinked',label:'异常未转单',rows:abnormal.filter(r => !r.workOrderId) },
    { key:'repeat',label:'同计划重复异常',rows:abnormal.filter(r => (repeats.get(r.id)?.abnormal ?? 0)>1) },
    { key:'last',label:'异常后无新记录',rows:abnormal.filter(r => !review.value.get(r.id)?.next) },
  ]
})
const filtered = computed(() => groups.value.find(g => g.key === queue.value)!.rows)
const { page, pageCount, rows } = paginate(filtered, computed(() => {
  const params = new URLSearchParams(query.value)
  params.delete('record')
  return params.toString()
}))
function download() {
  downloadReportCsv([['记录编号','计划','设备','计划日期','执行时间','记录人','巡检结果','检查内容','说明','关联工单','同计划下次记录'], ...filtered.value.map(r=>[
    r.id,r.planName,r.device,inspectionDate(r.dueAt),inspectionTime(r.executedAt),r.actor,resultLabels[r.result],r.checklist,
    r.note,r.workOrderId,review.value.get(r.id)?.next?.id ?? ''])], '巡检记录-' + dateInput(updatedAt.value ?? Date.now()) + '.csv')
}

watch(recordId, () => { mutationError.value = '' })

function close() {
  if (!busy.value) closeDetail()
}

async function createOrder(entry: InspectionRecord) {
  const source = location.hash
  const order = await submit<WorkDetails>('/api/workorders', {
    inspectionRecordId: entry.id, title: `巡检异常 · ${entry.planName}`.slice(0, 100), description: entry.note, priority: 'high',
  })
  if (!order) return
  void refresh()
  if (location.hash === source) navigateTo(workOrderHref(order.id, order.device))
}
</script>

<template>
  <main class="business-page ops-list-page inspection-view" aria-labelledby="records-title">
    <header class="inspection-heading">
      <h1 id="records-title">巡检记录</h1>
      <button v-if="filtered.length" class="ops-button" @click="download"><Download :size="15" />导出 CSV</button>
    </header>

    <section class="business-surface inspection-panel" aria-label="巡检记录列表">
      <div class="inspection-filters">
        <label class="inspection-search"><Search :size="15" /><input v-model="search" type="search" aria-label="搜索巡检记录" placeholder="编号、计划或巡检说明"></label>
        <select v-model="device" aria-label="设备筛选">
          <option value="">全部设备</option><option v-if="device && !data?.devices.includes(device)" :value="device">{{ device }}</option><option v-for="name in data?.devices" :key="name" :value="name">{{ name }}</option>
        </select>
        <select v-model="result" aria-label="结果筛选">
          <option value="">全部结果</option><option value="normal">正常</option><option value="abnormal">异常</option>
        </select>
        <button v-if="planId" type="button" class="inspection-link" aria-label="清除计划筛选" @click="updateRouteQuery({ plan: null })">{{ planId }} ×</button>
        <select v-if="actors.length || actor" v-model="actor" aria-label="记录人筛选">
          <option value="">全部记录人</option><option v-for="name in actors" :key="name" :value="name">{{ name }}</option>
        </select>
        <OpsDateRange v-if="records.length || from || to" label="执行" :from="from" :to="to" />
        <button v-if="device || result || search || actor || queue || from || to" class="inspection-link" @click="updateRouteQuery({device:null,result:null,actor:null,q:null,queue:null,from:null,to:null,plan:null})">清除筛选</button>
        <span class="inspection-sync" :class="{ failed: error }" role="status">{{ error ? '读取失败' : updatedAt ? `更新于 ${clockTime(updatedAt)}` : '正在读取' }}</span>
        <button class="ops-button inspection-refresh" type="button" :disabled="pending" @click="refresh"><RefreshCw :size="14" />刷新</button>
      </div>
      <OpsQueue v-if="records.length" title="巡检结果筛选" :active="queue" :items="groups.map(g=>({...g,count:g.rows.length}))" @select="queue = $event" />
      <div v-if="rows.length" class="inspection-table-scroll" tabindex="0" role="region" aria-label="巡检记录表格">
        <table class="inspection-table">
          <thead><tr><th scope="col">记录编号 / 计划</th><th scope="col">设备</th><th scope="col">计划日期</th><th scope="col">执行时间</th><th scope="col">记录人</th><th scope="col">结果</th><th scope="col">关联工单</th><th scope="col">操作</th></tr></thead>
          <tbody>
            <tr v-for="entry in rows" :key="entry.id" :data-inspection-record-id="entry.id">
              <td><strong><a class="detail-link" data-quiet :href="detailHref({ record: entry.id })" @click="openDetail($event, { record: entry.id })"><SearchHit :text="entry.planName" :query="search" /></a></strong><code><SearchHit :text="entry.id" :query="search" /></code></td>
              <td><SearchHit :text="entry.device" :query="search" /></td>
              <td><time :datetime="new Date(entry.dueAt).toISOString()">{{ inspectionDate(entry.dueAt) }}</time></td>
              <td><time :datetime="new Date(entry.executedAt).toISOString()">{{ inspectionTime(entry.executedAt) }}</time></td>
              <td><SearchHit :text="entry.actor || '—'" :query="search" /></td>
              <td><span class="inspection-state" :class="entry.result"><SearchHit :text="resultLabels[entry.result]" :query="search" /></span></td>
              <td><a v-if="entry.workOrderId && allows('workorders.view')" class="detail-link" :href="workOrderHref(entry.workOrderId, entry.device)"><SearchHit :text="entry.workOrderId" :query="search" /></a>
                <span v-else><SearchHit :text="entry.workOrderId || '—'" :query="search" /></span></td>
              <td><a class="inspection-link" :href="detailHref({ record: entry.id })" @click="openDetail($event, { record: entry.id })">查看详情</a></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="inspection-empty" role="status">{{ !data ? (error ? '无法读取巡检记录' : '正在读取巡检记录') : records.length ? '没有符合条件的记录' : '暂无巡检记录' }}</p>
      <footer v-if="records.length" class="inspection-footer">
        <span>共 {{ filtered.length }} 条</span>
        <div v-if="pageCount > 1" class="inspection-pagination">
          <button type="button" class="ops-button" aria-label="上一页" :disabled="page === 1" @click="page--"><ChevronLeft :size="15" /></button>
          <span>{{ page }} / {{ pageCount }}</span>
          <button type="button" class="ops-button" aria-label="下一页" :disabled="page === pageCount" @click="page++"><ChevronRight :size="15" /></button>
        </div>
      </footer>
    </section>

    <OpsDialog v-if="recordId" :key="recordId" title="巡检记录详情" :subtitle="recordId" :busy="busy" @close="close">
      <p v-if="!record" class="ops-loading" role="status">{{ detailError ? '无法读取此巡检记录' : '正在读取巡检记录' }}</p>
      <section v-else class="ops-section">
        <h3>{{ record.planName }}</h3>
        <dl class="ops-grid">
          <div><dt>设备</dt><dd>{{ record.device }}</dd></div>
          <div><dt>计划</dt><dd><a class="detail-link" :href="routeHref('inspections', { plan: record.planId, device: record.device })">{{ record.planId }}</a></dd></div>
          <div><dt>计划日期</dt><dd>{{ inspectionDate(record.dueAt) }}</dd></div>
          <div><dt>执行时间</dt><dd>{{ inspectionTime(record.executedAt) }}</dd></div>
          <div><dt>巡检结果</dt><dd>{{ resultLabels[record.result] }}</dd></div>
          <div><dt>记录人</dt><dd>{{ record.actor }}</dd></div>
          <div class="ops-full"><dt>检查内容</dt><dd class="ops-paragraph">{{ record.checklist }}</dd></div>
          <div class="ops-full"><dt>巡检说明</dt><dd class="ops-paragraph">{{ record.note || '—' }}</dd></div>
          <div v-if="record.signed" class="ops-full">
            <dt>现场签名</dt>
            <dd>
              <svg v-if="ink.length" class="inspection-signature" role="img" aria-label="现场签名" viewBox="0 0 768 256">
                <polyline v-for="(points, index) in ink" :key="index" :points="points" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
              <span v-else>签名暂不可用</span>
            </dd>
          </div>
          <div v-if="nearby?.previous"><dt>同设备同计划 · 上次</dt><dd>
            <a class="detail-link" :href="detailHref({record:nearby.previous.id})">{{ inspectionTime(nearby.previous.executedAt) }} · {{ resultLabels[nearby.previous.result] }}</a>
          </dd></div>
          <div v-if="nearby?.next"><dt>同设备同计划 · 后续</dt><dd>
            <a class="detail-link" :href="detailHref({record:nearby.next.id})">{{ inspectionTime(nearby.next.executedAt) }} · {{ resultLabels[nearby.next.result] }}</a>
          </dd></div>
        </dl>
        <p v-if="mutationError" class="ops-error" role="alert">{{ mutationError }}</p>
        <div class="ops-line-actions">
          <a v-if="record.workOrderId && allows('workorders.view')" class="ops-button ops-primary" :href="workOrderHref(record.workOrderId, record.device)">查看工单</a>
          <button v-else-if="!record.workOrderId && record.result === 'abnormal' && allows('workorders.manage')" type="button" class="ops-button ops-primary" :disabled="busy" @click="createOrder(record)"><Plus :size="15" />创建工单</button>
          <a v-if="nearby && nearby.abnormal > 1" class="ops-button" :href="routeHref('inspection-records',{plan:record.planId,device:record.device,result:'abnormal'})">历次异常 {{ nearby.abnormal }}</a>
        </div>
      </section>
    </OpsDialog>
  </main>
</template>
<style scoped src="./inspectionLayout.css"></style>
<style scoped>
.inspection-signature { display:block; width:min(100%, 320px); height:auto; border:1px solid currentColor; background:#f0f6fc; color:#153656 }
</style>
