<script setup lang="ts">
import { vRowSelection } from './rowSelection'
import { computed, ref, watch } from 'vue'
import { ArrowUpRight, Download } from 'lucide-vue-next'
import { downloadReportCsv } from './energy'
import { liveStationName, stationName } from './projectProfile'
import { DAY, siteDate, siteDateTime } from './energyCalendar'
import { routeHref, updateRouteQuery, useMonitorQuery } from './navigation'
import { workPeriod, workloadSources, type WorkloadEntry, type WorkloadSource } from './operationsHandover'
import { inspectionRecordHref, opsFilter, workOrderHref, type WorkOrder } from './useOperations'
import { workHours, hoursText } from './operationsQueue'

const props = defineProps<{ entries: WorkloadEntry[]; sources: WorkloadSource[]; orders: WorkOrder[]; pending: boolean; error: boolean; demo: boolean }>()
const query = useMonitorQuery()
const preset = (days: number) => siteDate(Date.now() - (days - 1) * DAY)
const to = computed(() => query.value.get('to') || siteDate(Date.now()))
const from = computed(() => query.value.get('from') || preset(7))
const person = opsFilter(query, 'person')
const type = opsFilter(query, 'type', Object.keys(workloadSources))
const period = computed(() => workPeriod(from.value, to.value))
const owner = (o: WorkOrder) => o.assignee.trim() || '未指派'
const people = computed(() => [...new Set([...props.entries.map(entry => entry.person),...props.orders.map(owner)])].sort((a, b) => a.localeCompare(b, 'zh-CN')))
const matching = computed(() => props.entries.filter(entry => period.value && entry.time >= period.value.start && entry.time < period.value.end &&
  (!person.value || entry.person === person.value) && (!type.value || entry.type === type.value)).sort((a, b) => b.time - a.time))
const orderView = computed(() => props.sources.includes('order') && (!type.value || type.value === 'order'))
const newOrders = computed(() => props.orders.filter(o => orderView.value && period.value && o.createdAt >= period.value.start && o.createdAt < period.value.end &&
  (!person.value || owner(o) === person.value)))
const finished = computed(() => new Map(props.orders.filter(o => o.status === 'completed').map(o => [o.id,workHours(o,Date.now())])))
const focus = ref<number>()
watch([from,to], () => { focus.value = undefined })
const trend = computed(() => {
  if (!period.value) return []
  const { start,end } = period.value
  const step = Math.ceil((end - start) / DAY / 31) * DAY
  const rows = Array.from({length:Math.ceil((end-start)/step)}, (_,i) => {
    const left = start + i*step, right = Math.min(left + step,end)
    return { start:left,end:right, label:siteDate(left) + (right-left > DAY ? ' 至 ' + siteDate(right-1) : ''),count:0,created:0 }
  })
  for (const item of matching.value) rows[Math.floor((item.time-start)/step)].count++
  for (const order of newOrders.value) rows[Math.floor((order.createdAt-start)/step)].created++
  return rows
})
const peak = computed(() => Math.max(1,...trend.value.flatMap(t => [t.count,t.created])))
const selection = computed(() => trend.value.find(t => t.start === focus.value))
const included = (time: number) => !selection.value || (time >= selection.value.start && time < selection.value.end)
const entries = computed(() => matching.value.filter(e => included(e.time)))
const created = computed(() => newOrders.value.filter(o => included(o.createdAt)))
const unclosed = computed(() => created.value.filter(o => o.status !== 'completed'))
const grouped = computed(() => {
  function initial(person: string) {
    return { person, order:0, inspection:0, defect:0, handover:0, total:0, created:0, open:0, hours:0, timed:0 }
  }
  const totals = new Map<string,ReturnType<typeof initial>>()
  for (const entry of entries.value) {
    const row = totals.get(entry.person) ?? initial(entry.person)
    row[entry.type]++
    row.total++
    const hours = entry.type === 'order' ? finished.value.get(entry.id) : null
    if (hours != null) { row.hours += hours; row.timed++ }
    totals.set(row.person, row)
  }
  for (const o of created.value) {
    const row = totals.get(owner(o)) ?? initial(owner(o))
    row.created++
    if (o.status !== 'completed') row.open++
    totals.set(row.person,row)
  }
  return [...totals.values()].sort((a, b) => b.total - a.total || a.person.localeCompare(b.person, 'zh-CN'))
})

function setPreset(days: number) {
  updateRouteQuery({ from: days === 7 ? null : preset(days), to: null })
}

function entryHref(entry: WorkloadEntry) {
  if (entry.type === 'order') return workOrderHref(entry.id)
  if (entry.type === 'inspection') return inspectionRecordHref(entry.id)
  if (entry.type === 'defect') return routeHref('defects', { defect: entry.id })
  return routeHref('shift-handover', { handover: entry.id })
}

function download() {
  if (!grouped.value.length) return
  const visible = selection.value ?? period.value!
  downloadReportCsv([
    ['站点范围', '统计开始（北京时间）', '统计结束（北京时间）', '处理人', '记录类型', '完成时间（北京时间）', '事项', '记录编号', '工单创建至完工 h'],
    ...entries.value.map(entry => [props.demo ? stationName + ' · 本机工作区' : liveStationName,
      siteDate(visible.start), siteDate(visible.end-1), entry.person, workloadSources[entry.type], siteDateTime(entry.time), entry.summary, entry.id,
      entry.type === 'order' ? finished.value.get(entry.id) ?? null : null]),
    ...(created.value.length ? [[],['期间新建工单','创建时间','当前负责人','标题','当前是否未结'],
      ...created.value.map(o => [o.id,siteDateTime(o.createdAt),owner(o),o.title,o.status === 'completed' ? '否' : '是'])] : []),
    [],['处理人', ...props.sources.map(s => workloadSources[s]),'完成合计', ...(orderView.value ? ['新建工单','其中未结','平均完工历时 h'] : [])],
    ...grouped.value.map(r => [r.person,...props.sources.map(s => r[s]),r.total,...(orderView.value ? [r.created,r.open,r.timed ? r.hours/r.timed : null] : [])]),
  ], '工作量统计-' + siteDate(visible.start) + '-' + siteDate(visible.end-1) + '.csv')
}
</script>

<template>
  <section class="business-surface ops-transfer-panel" aria-label="工作量汇总">
    <header class="ops-transfer-header">
      <div class="ops-transfer-filters">
        <div class="business-segments" role="group" aria-label="工作量统计周期">
          <button type="button" :aria-pressed="from === preset(7) && to === siteDate(Date.now())" @click="setPreset(7)">近 7 天</button>
          <button type="button" :aria-pressed="from === preset(30) && to === siteDate(Date.now())" @click="setPreset(30)">近 30 天</button>
        </div>
        <label>开始日期 <input type="date" :value="from" @change="updateRouteQuery({ from: ($event.target as HTMLInputElement).value || null })" /></label>
        <label>结束日期 <input type="date" :value="to" @change="updateRouteQuery({ to: ($event.target as HTMLInputElement).value || null })" /></label>
        <select v-model="person" aria-label="处理人筛选">
          <option value="">全部处理人</option><option v-for="name in people" :key="name" :value="name">{{ name }}</option>
        </select>
        <select v-model="type" aria-label="工作记录类型筛选">
          <option value="">全部记录类型</option><option v-for="source in sources" :key="source" :value="source">{{ workloadSources[source] }}</option>
        </select>
      </div>
      <button type="button" class="ops-button" :disabled="!grouped.length" @click="download"><Download :size="15" aria-hidden="true" />导出 CSV</button>
    </header>
    <p v-if="!period" class="ops-transfer-message" role="alert">结束日期须在开始日期当天或之后。</p>
    <p v-if="error" class="ops-transfer-message" role="alert">部分数据读取失败，统计可能不完整。</p>
    <section v-if="matching.length || newOrders.length || selection" class="workload-chart" aria-label="工作量趋势">
      <header>
        <span><i />完成记录 <b>{{ entries.length }}</b></span>
        <span v-if="orderView"><i class="created" />新建工单 <b>{{ created.length }}</b></span>
        <span v-if="orderView">其中未结 <b>{{ unclosed.length }}</b></span>
        <button v-if="selection" class="ops-transfer-detail" @click="focus = undefined">{{ selection.label }} ×</button>
      </header>
      <div class="columns">
        <button v-for="(bucket,i) in trend" :key="bucket.start" :aria-pressed="focus === bucket.start"
          :aria-label="bucket.label + ' 完成 ' + bucket.count + (orderView ? ' 新建工单 ' + bucket.created : '')"
          :title="bucket.label + ' 完成 ' + bucket.count + (orderView ? ' 新建工单 ' + bucket.created : '')"
          @click="focus = focus === bucket.start ? undefined : bucket.start">
          <i v-if="bucket.count" :style="{height:bucket.count/peak*100+'%'}"><b>{{ bucket.count }}</b></i>
          <i v-if="orderView && bucket.created" class="created" :style="{height:bucket.created/peak*100+'%'}"><b>{{ bucket.created }}</b></i>
          <small v-if="!(i % Math.ceil(trend.length/10))" :class="{minor:(i / Math.ceil(trend.length/10)) % 2}">{{ siteDate(bucket.start).slice(5) }}</small>
        </button>
      </div>
    </section>
    <div v-if="grouped.length" class="ops-transfer-scroll" role="region" aria-label="人员工作量" tabindex="0">
      <table class="ops-transfer-table">
        <thead><tr><th scope="col">处理人</th><th v-for="source in sources" :key="source" scope="col">{{ workloadSources[source] }}</th><th scope="col">完成合计</th>
          <template v-if="orderView"><th>新建工单</th><th>其中未结</th><th>平均完工历时 h</th></template>
        </tr></thead>
        <tbody><tr v-row-selection v-for="row in grouped" :key="row.person">
          <th scope="row"><button data-row-select v-if="!person" type="button" class="ops-transfer-detail detail-link" @click="person = row.person">
            {{ row.person }}<ArrowUpRight :size="13" aria-hidden="true" />
          </button><span v-else>{{ row.person }}</span></th>
          <td v-for="source in sources" :key="source" :data-field="workloadSources[source]">{{ row[source] }}</td><td data-field="完成合计"><strong>{{ row.total }}</strong></td>
          <template v-if="orderView"><td data-field="新建工单">{{ row.created }}</td><td data-field="其中未结">{{ row.open }}</td><td data-field="平均完工历时 h">{{ hoursText(row.timed ? row.hours/row.timed : null) }}</td></template>
        </tr></tbody>
      </table>
    </div>
    <p v-else-if="period" class="ops-transfer-empty" role="status">{{ pending ? '正在读取授权工作记录…' : '统计范围内暂无已完成的记录。' }}</p>
  </section>

  <section v-if="entries.length" class="business-surface ops-transfer-panel" aria-labelledby="workload-details-title">
    <header class="ops-transfer-header"><h2 id="workload-details-title">完成记录</h2></header>
    <div class="ops-transfer-scroll" role="region" aria-label="工作量明细" tabindex="0">
      <table class="ops-transfer-table" data-compact>
        <thead><tr><th scope="col">事项</th><th scope="col">记录类型</th><th scope="col">处理人</th><th scope="col">完成时间</th></tr></thead>
        <tbody><tr v-for="entry in entries" :key="entry.type + entry.id">
          <th scope="row"><a class="detail-link" :href="entryHref(entry)">{{ entry.summary }} <ArrowUpRight :size="13" aria-hidden="true" /></a></th>
          <td data-label="类型">{{ workloadSources[entry.type] }}</td><td data-label="处理人">{{ entry.person }}</td><td data-label="完成时间" class="ops-transfer-time">{{ siteDateTime(entry.time) }}</td>
        </tr></tbody>
      </table>
    </div>
  </section>
  <section v-if="unclosed.length" class="business-surface ops-transfer-panel" aria-label="期间新建未结工单">
    <header class="ops-transfer-header"><h2>期间新建未结工单</h2></header>
    <div class="ops-transfer-scroll">
      <table class="ops-transfer-table" data-compact>
        <thead><tr><th>工单</th><th>负责人</th><th>创建时间</th></tr></thead>
        <tbody><tr v-for="o in unclosed" :key="o.id"><th><a class="detail-link" :href="workOrderHref(o.id)">{{ o.title }}</a></th><td data-label="负责人">{{ owner(o) }}</td><td data-label="创建时间" class="ops-transfer-time">{{ siteDateTime(o.createdAt) }}</td></tr></tbody>
      </table>
    </div>
  </section>
</template>
<style scoped>
.workload-chart { padding:8px 16px 32px; container-type:inline-size }
.workload-chart header,.workload-chart header span { display:flex; gap:16px; flex-wrap:wrap; align-items:center; color:var(--ops-muted) }
.workload-chart header span { gap:4px }
.workload-chart b { color:var(--ops-ink); font-weight:600 }
.workload-chart i { display:inline-block; width:8px; height:8px; background:var(--theme-chart-primary) }
.workload-chart i.created { background:var(--theme-chart-2) }
.columns { display:flex; height:80px; margin-top:24px; border-bottom:1px solid var(--ops-rule) }
.columns button { flex:1; min-width:0; display:flex; align-items:end; justify-content:center; gap:2px; position:relative; padding:0; border:none; background:none; color:var(--ops-muted); font:inherit }
.columns button:is(:hover,[aria-pressed=true]) { background:var(--ops-hover) }
.columns button[aria-pressed=true] { box-shadow:inset 0 -2px var(--theme-link); color:var(--theme-link) }
.columns button i { position:relative; width:min(32%,24px); min-height:2px; font:inherit }
.columns b,.columns small { position:absolute; left:50%; transform:translateX(-50%); bottom:100%; font-size:11px; white-space:nowrap }
.columns small { top:calc(100% + 4px); bottom:auto }
.ops-transfer-scroll[aria-label="人员工作量"] .ops-transfer-table { white-space:nowrap }
.ops-transfer-scroll[aria-label="人员工作量"] :is(th,td):not(:first-child) { text-align:right }
.columns:has(button:nth-child(16)) b { display:none }
@media (max-width:680px) {
  .ops-transfer-scroll[aria-label="人员工作量"] :is(table,tbody) { display:block; min-width:0 }
  .ops-transfer-scroll[aria-label="人员工作量"] thead { position:absolute; width:1px; height:1px; clip-path:inset(50%); overflow:hidden }
  .ops-transfer-scroll[aria-label="人员工作量"] tr { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:4px 16px; padding:8px; border-top:1px solid var(--ops-rule) }
  .ops-transfer-scroll[aria-label="人员工作量"] tr :is(th,td) { padding:0; border:none; overflow-wrap:anywhere; white-space:normal }
  .ops-transfer-scroll[aria-label="人员工作量"] th { grid-column:1/-1 }
  td[data-field]::before { content:attr(data-field); float:left; color:var(--ops-muted); font-size:12px }
}
@container (max-width:600px) {
  .columns .minor,.columns:has(button:nth-child(9)) b { display:none }
  .workload-chart header { gap:8px }
}
</style>
