<script setup lang="ts">
import './energy.css'
import { computed, onUnmounted, ref, shallowRef, watch } from 'vue'
import { Archive, CalendarClock, Download, RefreshCw } from 'lucide-vue-next'
import { downloadReportCsv } from './energy'
import { siteDateTime } from './energyCalendar'
import { useMonitorQuery, updateRouteQuery } from './navigation'
import { session } from './session'
import { primaryPower } from './stationDefaults'
import StationDayDetail from './StationDayDetail.vue'
import StationReportPlan from './StationReportPlan.vue'
import OpsDialog from './OpsDialog.vue'
import ReportPdfButton from './ReportPdfButton.vue'
import ReportViewTabs from './ReportViewTabs.vue'
import { choices, generation, loadDay, monthQuery, origin, reportError, request, snapshotReport, status,
  type Catalogue, type Detail, type Plan } from './stationReports'

const query = useMonitorQuery('reports')
const index = shallowRef<Catalogue>()
const report = shallowRef<Detail>()
const base = shallowRef<Detail>()
const requestedMonth = ref(query.value.get('reportMonth') || '')
const point = ref(query.value.get('point') || '')
const date = ref(query.value.get('reportDate') || '')
const month = computed(() => requestedMonth.value || index.value?.maxDate.slice(0, 7) || '')
const days = computed(() => index.value && point.value ? choices(index.value, point.value, month.value) : [])
const current = computed(() => point.value ? days.value.find(d => d.date === date.value) || days.value[0] : undefined)
const others = computed(() => {
  if (!index.value || !current.value) return []
  // Retain the rest of the preview window across a calendar month boundary.
  const recent = current.value.date >= index.value.minDate
  return choices(index.value, point.value, '').filter(day => day.date !== current.value!.date &&
    (day.date.startsWith(month.value) || recent && day.date >= index.value!.minDate) &&
    (!day.item || day.item.status === 'ready'))
})
const comparing = ref('')
const errors = ref('')
const issue = ref('')
const message = ref('')
const pending = ref(false)
const loading = ref(false)
const writing = ref(false)
const reload = ref(0)
const editing = ref(false)
const confirming = ref(false)
const modifyError = ref('')
const busy = computed(() => pending.value || loading.value || writing.value)
const file = computed(() => report.value?.status === 'ready' ? snapshotReport(report.value, base.value) : undefined)
const identity = computed(() => [session.value?.mode, session.value?.user?.id].join('/'))
const canWrite = computed(() => !!index.value?.canManage && !!current.value && current.value.date >= index.value.minDate &&
  current.value.date <= index.value.maxDate && current.value.item?.status !== 'ready')
let save: AbortController | undefined
function reset() {
  save?.abort()
  editing.value = false
  confirming.value = false
  writing.value = false
  report.value = base.value = undefined
  index.value = undefined
  comparing.value = ''
  message.value = ''
}
watch(identity, reset)
onUnmounted(reset)
function select(selected: { date?: string; month?: string; point?: string }) {
  if (writing.value) return
  if (selected.month !== undefined) requestedMonth.value = selected.month
  if (selected.point) point.value = selected.point
  date.value = selected.date || ''
  comparing.value = ''
  message.value = ''
  updateRouteQuery({ reportMonth: requestedMonth.value || null, reportDate: date.value || null, point: point.value })
}
watch([identity, reload, requestedMonth], async (_, __, cleanup) => {
  const abort = new AbortController()
  cleanup(() => abort.abort())
  pending.value = true
  index.value = undefined
  errors.value = ''
  try {
    let result = await request<Catalogue>(monthQuery(requestedMonth.value), abort.signal)
    if (!requestedMonth.value && result.maxDate.endsWith('-31')) {
      // The API defaults to 30 days. Include the first day of a 31-day month.
      result = await request<Catalogue>(monthQuery(result.maxDate.slice(0, 7)), abort.signal)
    }
    if (abort.signal.aborted) return
    if (!result.points.some(p => p.id === point.value)) {
      point.value = result.points.find(p => p.id === primaryPower)?.id ?? result.points[0]?.id ?? ''
    }
    index.value = result
  } catch (e) {
    if (!abort.signal.aborted) errors.value = reportError(e)
  } finally {
    if (!abort.signal.aborted) pending.value = false
  }
}, { immediate: true })

watch([current, comparing], async ([choice, reference], _, cleanup) => {
  const abort = new AbortController()
  cleanup(() => abort.abort())
  issue.value = ''
  base.value = undefined
  loading.value = !!choice
  if (!choice || choice.date !== report.value?.date || report.value.pointId !== point.value ||
      (choice.item?.id ?? 0) !== report.value.id) report.value = undefined
  if (!choice) return
  try {
    const day = report.value || await loadDay(choice, point.value, abort.signal)
    if (abort.signal.aborted) return
    report.value = day
    const compare = others.value.find(d => d.date === reference)
    if (compare && day.status === 'ready') {
      const previous = await loadDay(compare, point.value, abort.signal)
      if (abort.signal.aborted) return
      if (previous.status === 'ready') base.value = previous
      else issue.value = '对比日没有可用数据'
    }
  } catch (e) {
    if (!abort.signal.aborted) issue.value = reportError(e)
  } finally {
    if (!abort.signal.aborted) loading.value = false
  }
})
function refreshPlan(plan?: Plan) {
  editing.value = false
  message.value = !plan ? '' : plan.enabled ? '定时归档已启用' : '定时归档已关闭'
  reload.value++
}
async function submit() {
  if (writing.value || !confirming.value || !canWrite.value || !current.value) return
  writing.value = true
  const controller = save = new AbortController()
  modifyError.value = message.value = ''
  try {
    const result = await request<{ report: Detail; created: boolean }>('', controller.signal, 'POST',
      { date: current.value.date, pointId: point.value })
    if (controller.signal.aborted) return
    message.value = result.report.status !== 'ready' ? result.report.message : result.created ? '日报已保存到本站' : '已保留原归档'
    confirming.value = false
    report.value = undefined
    reload.value++
  } catch (e) {
    if (!controller.signal.aborted) modifyError.value = reportError(e)
  } finally {
    if (!controller.signal.aborted) writing.value = false
  }
}
function csv() {
  const doc = file.value
  if (!doc) return
  downloadReportCsv([[doc.title, doc.subtitle || ''], [...doc.columns], ...doc.rows.map(row => row.map(v => v ?? null)), [doc.note || '']], doc.filename + '.csv')
}
</script>

<template>
  <main class="business-page energy-view station-reports" aria-labelledby="station-report-title">
    <header class="energy-header">
      <div class="energy-heading"><h1 id="station-report-title">运行报表</h1><span class="energy-source">站级日报 · 北京时间</span></div>
      <div class="energy-actions">
        <span v-if="message" role="status">{{ message }}</span>
        <button class="energy-button" :disabled="busy" @click="reload++"><RefreshCw :size="15"/>刷新</button>
        <ReportPdfButton v-if="file" class="energy-button" :disabled="busy" :report="file" />
        <button v-if="file" class="energy-button" :disabled="busy" @click="csv"><Download :size="15"/>导出 CSV</button>
        <button v-if="canWrite" class="energy-button energy-primary" :disabled="busy || (!report && !current?.item)" @click="modifyError=''; confirming=true">
          <Archive :size="15"/>{{ current?.item ? '重试归档' : '归档本日' }}
        </button>
      </div>
    </header>
    <ReportViewTabs />
    <p v-if="errors || pending" class="energy-empty" role="status">{{ errors || '正在读取本站日报…' }}</p>
    <template v-else-if="index">
      <div class="energy-toolbar">
        <div class="energy-filters">
          <label class="energy-field">测点<select aria-label="日报测点" :disabled="writing" :value="point" @change="select({point: ($event.target as HTMLSelectElement).value})">
            <option v-for="item in index.points" :key="item.id" :value="item.id">{{ item.name }} · {{ item.id }}</option>
          </select></label>
          <label class="energy-field">月份<input type="month" :value="month" :disabled="writing" :max="index.maxDate.slice(0,7)" @change="select({month: ($event.target as HTMLInputElement).value})"></label>
        </div>
        <div class="energy-actions">
          <span class="energy-status" v-if="index.schedule.enabled"><i/>每天 {{ index.schedule.time }} · {{ index.schedule.pointId }} · 次日归档</span>
          <span class="energy-status" v-else>定时归档未启用</span>
          <button v-if="index.canManage" class="energy-button" :disabled="writing || !point" @click="editing=true"><CalendarClock :size="15"/>归档计划</button>
        </div>
      </div>
      <div class="station-report-grid">
        <aside class="business-surface report-days" aria-label="日报目录">
          <h2>日报目录 <small>已存 {{ days.filter(d=>d.item?.status==='ready').length }} 份</small></h2>
          <div class="report-dates">
            <button v-for="day in days" :key="day.date" :disabled="writing" :aria-pressed="current===day" @click="select({date:day.date})">
              <span>{{ day.date }}</span><b :class="day.item?.status">{{ status(day.item) }}</b>
            </button>
          </div>
          <p>{{ index.minDate }} 至 {{ index.maxDate }} 可补报</p>
        </aside>
        <section class="report-preview">
          <p class="energy-empty business-surface" role="status" v-if="!current || !report">
            {{ !point ? '本站无可用功率测点' : !current ? '该月尚无归档' : issue || '正在读取逐时数据…' }}
          </p>
          <template v-else>
            <div class="report-preview-heading">
              <h2>{{ report.date }}　{{ report.pointName }}</h2>
              <span>{{ origin(report) }} · {{ generation[report.trigger] }} {{ report.id ? ' #' + report.id : '' }} · {{ siteDateTime(report.generatedAt, true) }}</span>
              <label class="energy-field" v-if="report.status === 'ready' && others.length">对比
                <select v-model="comparing" aria-label="日报对比日期" :disabled="writing">
                  <option value="">不对比</option>
                  <option v-for="d in others" :key="d.date" :value="d.date">{{ d.date }} · {{ status(d.item) }}</option>
                </select>
              </label>
            </div>
            <p role="status" v-if="issue || loading" class="report-warning">{{ issue || '正在对比…' }}</p>
            <StationDayDetail v-if="report.status === 'ready'" :day="report" :baseline="base" />
            <p v-else class="business-surface energy-empty">{{ report.message || '当日没有有效采样' }}</p>
          </template>
        </section>
      </div>
    </template>
    <StationReportPlan v-if="editing && index?.canManage" :catalogue="index" :point="point"
      @close="editing=false" @reload="refreshPlan()" @saved="refreshPlan" />
    <OpsDialog v-if="confirming" title="确认归档" :busy="writing" v-slot="{ close: dismissDialog }" @close="confirming=false">
      <form class="station-report-settings" @submit.prevent="submit">
        <strong>{{ current?.date }}　{{ report?.pointName }} · {{ point }}</strong>
        <p>日报将保存到本站。成功归档后，同一日期和测点的记录不再覆盖。</p>
        <p role="alert" v-if="modifyError">{{ modifyError }}</p>
        <div class="energy-actions"><button type="button" class="ops-button" @click="dismissDialog" :disabled="writing">取消</button>
          <button class="ops-button ops-primary" type="submit" :disabled="writing">{{ writing ? '提交中…' : '确认归档' }}</button>
        </div>
      </form>
    </OpsDialog>
  </main>
</template>
<style scoped>
.station-reports h2{font-size:15px}
.station-report-grid{display:grid;grid-template-columns:clamp(228px,17.5%,300px) minmax(0,1fr);gap:var(--business-section-gap);align-items:start}
.report-days{overflow:hidden;position:sticky;top:0}
.report-days h2,.report-dates button{display:flex;align-items:center;justify-content:space-between;padding:10px 12px;gap:8px;border-bottom:1px solid var(--energy-rule)}
.report-days h2 small,.report-days p,.report-preview-heading span{color:var(--energy-soft);font-size:12px;font-weight:400}
.report-days p{padding:12px}
.report-dates{max-height:60vh;overflow:auto}
.report-dates button{width:100%;background:none;border:0;border-bottom:1px solid var(--energy-rule);border-inline-start:3px solid transparent;color:var(--energy-text);font-variant-numeric:tabular-nums;min-height:45px}
.report-dates button[aria-pressed=true],.report-dates button:hover{background:var(--energy-hover)}
.report-dates button[aria-pressed=true]{border-inline-start-color:var(--energy-accent);font-weight:650;color:var(--energy-accent)}
.report-dates b{font-size:12px;font-weight:500;color:var(--energy-soft)}
.report-dates b.ready{color:var(--energy-success)}
.report-warning,.report-dates b:is(.failed,.empty),.station-report-settings [role=alert]{color:var(--theme-warning)}
.report-preview{min-width:0}
.report-preview-heading{display:flex;align-items:center;gap:8px 16px;min-height:36px;flex-wrap:wrap;margin-bottom:8px}
.report-preview-heading label{margin-left:auto}
.station-reports .energy-filters {flex-wrap:wrap}
.station-reports .energy-field select{max-width:min(280px,65vw)}
.station-report-settings{display:grid;gap:16px}
.station-report-settings .energy-actions{justify-content:flex-end}
.station-report-settings p{font-size:13px;color:var(--theme-text-muted)}
@media(min-width:981px){
.station-reports,.report-days,.report-preview{display:flex;flex-direction:column}
.station-reports > :not(.station-report-grid){flex:none}
.station-reports > .energy-toolbar{margin-top:0}
.station-report-grid{flex:1 0 auto;align-items:stretch}
.report-days{position:static}
.report-dates{flex:1 0 180px;height:0;max-height:none}
.report-preview > .energy-empty{flex:1}
}
@media(max-width:980px){
.station-report-grid{grid-template-columns:minmax(0,1fr)}
.report-days{position:static}
.report-days h2,.report-days p{padding:6px 10px}
.report-dates{display:flex;overflow:auto}
.report-dates button{width:auto;flex:0 0 auto;flex-direction:column;gap:0;padding:6px 10px}
.report-preview-heading label{margin-left:0}
}
</style>
