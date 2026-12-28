<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { ChevronLeft, ChevronRight, Download, RefreshCw } from 'lucide-vue-next'
import { AnalysisRecordError, request } from './analysisRecords'
import { session } from './session'
import { allows } from './permissions'
import { downloadReportCsv } from './energy'
import { recentClosedMonth } from './metering'
import { updateRouteQuery, useMonitorQuery } from './navigation'
import { annualCsv, annualReview, decodeYear } from './electricityYear'
import { billModes, decimal, difference, money } from './electricityBill'

const props = defineProps<{ point:string; name:string }>()
const params = useMonitorQuery()
const year = computed(() => {
  const month = params.value.get('month') ?? ''
  return (/^20\d{2}-(0[1-9]|1[0-2])$/.test(month) ? month : recentClosedMonth(Date.now())).slice(0,4)
})
const canRead = computed(() => session.value?.mode==='authenticated' && allows('analysis.view'))
const rows = shallowRef<ReturnType<typeof decodeYear>>([])
const summary = computed(() => annualReview(rows.value))
const busy = ref(false)
const warning = ref('')
const loaded = ref(false)
const onlyIssues = ref(false)
const months = computed(() => Array.from({length:12},(_,i)=>{
  const date=year.value+'-'+String(i+1).padStart(2,'0')
  const row=rows.value.find(r=>r.date===date)
  const height=row && summary.value.max ? Math.abs(Number(row.result.total)/Number(summary.value.max))*100 : 0
  return {date,row,height}
}))
let task:AbortController|undefined
async function refresh() {
  if (!canRead.value) return
  task?.abort()
  const controller = task = new AbortController()
  const key = year.value
  busy.value = true
  warning.value = ''
  try {
    const response = await request('electricity-year',{point:props.point,year:key},controller.signal,v=>decodeYear(v,key))
    if (controller.signal.aborted) return
    rows.value = response.value
    loaded.value = true
    if (!summary.value.differences.length) onlyIssues.value=false
  } catch (error) {
    if (controller.signal.aborted) return
    if (error instanceof AnalysisRecordError && [401,403,404].includes(error.status)) {
      loaded.value=false
      rows.value=[]
    }
    warning.value = loaded.value ? '刷新未成功，保留上次结果' : '年度底稿未读取，请重试'
  } finally {
    if (!controller.signal.aborted) busy.value=false
  }
}
watch([year,()=>props.point,()=>session.value?.user?.id,canRead], () => {
  task?.abort()
  rows.value=[]
  onlyIssues.value=busy.value=loaded.value=false
  warning.value=''
  void refresh()
},{immediate:true,flush:'sync'})
onBeforeUnmount(()=>task?.abort())
function openMonth(month:string) {
  updateRouteQuery({view:'bill',month})
}
function exportBook() {
  if (!rows.value.length || busy.value || warning.value) return
  downloadReportCsv(annualCsv(rows.value,props.name+' · '+props.point,year.value),'电费台账-'+props.point+'-'+year.value+'.csv')
}
</script>

<template>
  <section class="year" aria-label="年度电费台账" :aria-busy="busy">
    <div class="tools">
      <button aria-label="上年" :disabled="year==='2000'" @click="updateRouteQuery({month:(Number(year)-1)+'-01'})"><ChevronLeft :size="16"/></button>
      <strong>{{ year }} 年</strong>
      <button aria-label="下年" :disabled="year==='2099'" @click="updateRouteQuery({month:(Number(year)+1)+'-01'})"><ChevronRight :size="16"/></button>
      <span role="status">{{ !canRead ? '登录站点账号后可查看个人底稿' : warning || (busy ? '读取中' : '已录 '+rows.length+' / 12 月') }}</span>
      <button v-if="canRead" class="refresh" :disabled="busy" @click="refresh"><RefreshCw :size="14" />刷新台账</button>
      <button :disabled="!rows.length || busy || !!warning" @click="exportBook"><Download :size="14"/>导出年度台账</button>
    </div>
    <div v-if="rows.length" class="metrics business-surface">
      <div><span>累计核算 / 元</span><strong>{{ money(summary.total) }}</strong></div>
      <div><span>累计电量 / kWh</span><strong>{{ decimal(summary.energy,3,true) }}</strong></div>
      <div><span>加权单价（元/kWh）</span><strong>{{ summary.mean==null?'—':decimal(summary.mean,4) }}</strong></div>
      <div><span>绝对差额 / 元 · 已核 {{ summary.reconciled.length }} 月</span><strong :class="{warn:summary.absDelta}">{{ summary.reconciled.length?money(summary.absDelta):'—' }}</strong></div>
    </div>
    <section class="business-surface">
      <header><h2>账期明细</h2><span v-if="loaded">仅计已录月份 · 元</span>
        <button v-if="summary.differences.length" :aria-pressed="onlyIssues" @click="onlyIssues=!onlyIssues">仅看差异 {{ summary.differences.length }}</button>
      </header>
      <nav v-if="loaded" aria-label="选择账期">
        <button v-for="m in months" :key="m.date" :aria-label="m.date+' 月度账单'" :class="{recorded:m.row, warn:m.row?.result.delta}"
          :title="m.row?money(m.row.result.total)+' 元':'录入账单'" @click="openMonth(m.date)">
          <i v-if="m.row" :style="{height:m.height+'%'}"></i><span>{{ Number(m.date.slice(-2)) }}月</span>
          <small>{{ !m.row?'录入':m.row.result.delta?'有差异':m.row.result.delta===0n?'相符':'待核' }}</small>
        </button>
      </nav>
      <div v-if="rows.length" class="scroll" role="region" tabindex="0" aria-label="逐月复核">
        <table>
          <thead><tr><th>账期</th><th>电量 / kWh</th><th>电量费</th><th>按量附加</th><th>计费方式</th><th>基本费</th><th>力调及其他</th><th>核算合计</th><th>账单应付</th><th>差额</th></tr></thead>
          <tbody><tr v-for="{date,revision,bill,result:r} in onlyIssues?summary.differences:rows" :key="date">
            <th><button @click="openMonth(date)">{{ date }}</button> <small>V{{ revision }}</small></th>
            <td>{{ decimal(r.energy,3,true) }}</td><td>{{ money(r.power) }}</td><td>{{ money(r.extra) }}</td>
            <td>{{ billModes[bill.mode] }}</td><td>{{ money(r.base) }}</td><td>{{ money((r.adjustment??0n)+r.other) }}</td>
            <td><b>{{ money(r.total) }}</b></td><td>{{ r.delta==null?'—':money(r.total-r.delta) }}</td>
            <td :class="{warn:r.delta}">{{ difference(r.delta) }}</td>
          </tr></tbody>
        </table>
      </div>
      <p v-else-if="loaded">本年暂无底稿，选择月份录入。</p>
      <p v-else>{{ busy?'正在读取账单':warning || '年度汇总使用本站账号保存的月度账单。' }}</p>
    </section>
    <section v-if="rows.length" class="business-surface">
      <header><h2>基本费比选</h2><span>可比 {{ summary.comparable.length }} / {{ rows.length }} 月 · 仅计三种方式参数齐全的两部制账期</span></header>
      <div v-if="summary.choices.length" class="metrics">
        <div><span>各月选用方式合计</span><strong>{{ money(summary.applied) }}</strong><small>{{ summary.comparable.map(r=>Number(r.date.slice(5))+'月').join('、') }}</small></div>
        <div v-for="c in summary.choices" :key="c.key">
          <span>{{ billModes[c.key] }} / 元</span><strong>{{ money(c.cost) }}</strong>
          <small :class="{warn:c.delta>0n,good:c.delta<0n}">相差 {{ difference(c.delta) }}</small>
        </div>
      </div>
      <p v-else>在月度账单补齐容量、实际需量与合同需量参数后可比较。</p>
    </section>
  </section>
</template>

<style scoped>
.year { display:grid; grid-template-columns:100%; gap:var(--business-section-gap) }
.tools,header { display:flex; gap:7px; align-items:center; flex-wrap:wrap }
.tools span,header span,.metrics span,small,p { color:var(--energy-soft); font-size:12px }
button { color:var(--energy-text); background:var(--energy-panel); border:1px solid var(--energy-border); border-radius:var(--business-control-radius); display:inline-flex; align-items:center; justify-content:center; gap:5px; padding:5px 8px; min-height:34px; font:inherit; cursor:pointer }
button:disabled { opacity:.45; cursor:default }
button:hover:not(:disabled),button[aria-pressed=true] { color:var(--energy-accent); background:var(--energy-hover) }
.refresh,header button { margin-left:auto }
header { padding:8px 12px; background:var(--energy-row); border-bottom:1px solid var(--energy-rule) }
h2 { font-size:15px; margin:0 8px 0 0 }
.metrics { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)) }
.metrics div,p { padding:14px }
.metrics strong { font-size:clamp(18px,2cqi,26px); display:block; overflow-wrap:anywhere; margin-top:5px }
.metrics div:first-child strong,.year th button { color:var(--energy-accent) }
nav { display:grid; grid-template-columns:repeat(12,minmax(0,1fr)); padding:12px; gap:5px }
nav button { display:grid; height:70px; position:relative; padding:6px 1px; color:var(--energy-soft); border-style:dashed }
nav .recorded { color:var(--energy-text); border-style:solid; font-weight:650 }
nav i { position:absolute; inset:auto 0 0; background:var(--energy-hover); pointer-events:none }
nav span,nav small { position:relative }
.scroll { overflow:auto }
table { width:100%; white-space:nowrap; border-collapse:collapse }
th,td { text-align:right; border-top:1px solid var(--energy-rule); padding:9px 12px; font-weight:500 }
th:first-child { text-align:left }
thead th { background:var(--energy-row); font-size:12px; color:var(--energy-soft) }
th button { padding:0; background:none; border:none; min-height:24px }
.year .warn,.warn small { color:var(--energy-warning) }
.good { color:var(--energy-success) }
@container(max-width:830px) {
  nav { grid-template-columns:repeat(6,minmax(0,1fr)); padding:7px; gap:3px }
  .metrics { grid-template-columns:repeat(2,minmax(0,1fr)) }
  .metrics div { padding:9px }
  .refresh { margin-left:0 }
}
@container(max-width:410px) {
  nav { grid-template-columns:repeat(4,minmax(0,1fr)) }
}
</style>
