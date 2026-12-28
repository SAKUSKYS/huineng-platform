<script setup lang="ts">
import { sourceBadge } from './readingEvidence'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import DemandResponsePage from './DemandResponsePage.vue'
import { Download, RefreshCw, SquarePen } from 'lucide-vue-next'
import LoadAnalysisTabs from './LoadAnalysisTabs.vue'
import LoadPlanEditor from './LoadPlanEditor.vue'
import LoadProjectionChart from './LoadProjectionChart.vue'
import OpsDialog from './OpsDialog.vue'
import { readPlan, writePlan } from './analysisRecords'
import { usePlanningRecord } from './usePlanningRecord'
import { coverageText, downloadReportCsv, numberText, type EnergyHours, type PowerCircuit } from './energy'
import { DAY, siteDate, siteDateTime, siteDayStart } from './energyCalendar'
import { forecastLoad, parsePlan, planStorageKey, reviewLoad, type LoadPlan } from './loadPlanning'
import { updateRouteQuery, useMonitorQuery } from './navigation'
import { stationName } from './projectProfile'
import { session } from './session'
import { useEnergyHistory } from './useEnergyHistory'

const props = defineProps<{
  circuits: PowerCircuit[]; circuit: PowerCircuit; siteKey: string; siteName?: string | null; timestamp?: number; telemetryError: boolean
}>()
const query = useMonitorQuery('load-analysis')
const response = computed(() => query.value.get('tab') === 'response')
const planning = computed(() => query.value.get('tab') === 'plan')
const title = computed(() => planning.value ? '用电计划' : '负荷预测')
const requested = computed(() => props.timestamp || props.telemetryError ? [props.circuit] : [])
const { snapshot, pending, stale, failures, refresh } = useEnergyHistory(requested, ref<EnergyHours>(168), '5m')
const feed = computed(() => snapshot.value?.reads.get(props.circuit.id))
const source = computed(() => feed.value?.source === 'ingest' ? '网关采集' : feed.value?.transport === 'push' ? '网关生成' : '网关历史')
const latest = computed(() => snapshot.value?.window.end ?? props.timestamp ?? Date.now())
const stationClock = computed(() => Math.max(latest.value, props.timestamp ?? 0))
const today = computed(() => siteDate(latest.value))
watch(() => siteDate(stationClock.value), value => {
  if (value > today.value && !pending.value) void refresh()
})
const yesterday = computed(() => siteDate(latest.value - DAY))
const tomorrow = computed(() => siteDate(latest.value + DAY))
const oldest = computed(() => siteDate(latest.value - DAY * 6))
const validDate = (s: string) => s >= oldest.value && s <= tomorrow.value && siteDayStart(s) !== null
const date = computed(() => {
  const s = query.value.get('date')
  return s && validDate(s) ? s : tomorrow.value
})
const shortcuts = computed(() => [[yesterday.value, '昨日回测'], [today.value, '今日'], [tomorrow.value, '明日']])
const status = computed(() => {
  if (pending.value) return '正在读取历史'
  if (stale.value) return '刷新失败，保留上次数据'
  if (failures.value.length) return '历史读取失败，请重试'
  if (!feed.value) return '正在读取回路目录'
  return [sourceBadge(source.value), '截至 ' + siteDateTime(latest.value).slice(5) + ' 北京时间'].filter(Boolean).join(' · ')
})
const userScope = computed(() => {
  const user = session.value?.mode === 'demo' ? 'demo' : session.value?.user?.id && 'user:' + session.value.user.id
  return user && feed.value && props.timestamp ? user : undefined
})
const storageKey = computed(() => !response.value && userScope.value
  ? planStorageKey(userScope.value, props.siteKey, source.value, props.circuit.id, date.value) : undefined)
const responseKey = computed(() => userScope.value
  ? 'huineng.responses.v1.' + JSON.stringify([userScope.value, props.siteKey, source.value, props.circuit.id]) : undefined)
const records = usePlanningRecord<LoadPlan | null, LoadPlan>(
  () => !response.value ? [props.siteKey, props.circuit.id, date.value] : undefined,
  signal => readPlan(props.circuit.id, date.value, signal),
  (revision, value, signal) => writePlan(props.circuit.id, date.value, revision, value, signal),
)
const { project, editable, snapshot:record, reading, saving, failure, ready } = records
const localPlan = shallowRef<LoadPlan>()
const plan = computed(() => project.value ? record.value?.value ?? undefined : localPlan.value)
const storageError = ref('')
const editing = ref(false)
const importing = ref(false)
const saveError = ref('')
const available = computed(() => ready.value && (project.value || (!!storageKey.value && !storageError.value)))
const importable = computed(() => project.value && editable.value && record.value?.value === null && localPlan.value)
const importEnergy = computed(() => localPlan.value?.values.reduce<number>((sum, value) => sum + (value ?? 0) / 2, 0))
const showAlerts = ref(false)
const forReview = computed(() => planning.value && !!plan.value)
const trial = computed(() => (plan.value?.createdAt ?? stationClock.value) >= siteDayStart(date.value)!)
const locked = computed(() => plan.value && !trial.value && stationClock.value >= siteDayStart(date.value)!)
watch(locked, value => { if (value) editing.value = false })
function readLocal() {
  localPlan.value = undefined
  storageError.value = ''
  const key = storageKey.value
  if (!key || !editable.value) return
  try { localPlan.value = parsePlan(localStorage.getItem(key)) }
  catch { storageError.value = '无法读取本机计划，请检查浏览器存储或本机草案格式。' }
}
function closeEditors() {
  importing.value = editing.value = false
  saveError.value = ''
}
watch([storageKey, editable], () => { closeEditors(); readLocal() }, { immediate: true })
watch([date, planning, records.key, () => props.circuit.id], () => {
  showAlerts.value = false
  closeEditors()
})
function syncPlan(event: StorageEvent) {
  if (event.key === storageKey.value || event.key === null) {
    if (!project.value) editing.value = false
    importing.value = false
    readLocal()
  }
}
function reloadPlan() {
  closeEditors()
  if (project.value) void records.reload()
  readLocal()
}
function refreshAll() {
  if (project.value) reloadPlan()
  void refresh()
}
onMounted(() => window.addEventListener('storage', syncPlan))
onBeforeUnmount(() => window.removeEventListener('storage', syncPlan))

const forecast = computed(() => forecastLoad(feed.value?.samples ?? [], date.value, latest.value))
const report = computed(() => reviewLoad(forecast.value, forReview.value ? plan.value : undefined))
const canOpenPlan = computed(() => {
  if (!planning.value && plan.value) return true
  if (!available.value || locked.value) return false
  return plan.value ? !!feed.value : !!report.value.count && !pending.value && !stale.value
})
const backtest = computed(() => date.value === tomorrow.value
  ? reviewLoad(forecastLoad(feed.value?.samples ?? [], yesterday.value, latest.value)) : report.value)
const index = computed(() => {
  const i = Number(query.value.get('slot') ?? -1)
  return Number.isInteger(i) && i >= 0 && i < 48 ? i : report.value.peak?.index ?? 0
})
const picked = computed(() => report.value.slots[index.value])
const visibleRows = computed(() => showAlerts.value && forReview.value ? report.value.slots.filter(s => s.exceeded) : report.value.slots)
const table = ref<HTMLDivElement>()
async function revealRow() {
  await nextTick()
  const el = table.value
  const row = el?.querySelector('tr.selected')
  if (!el || !row) return
  const bounds = el.getBoundingClientRect()
  const rect = row.getBoundingClientRect()
  if (rect.top < bounds.top + 36 || rect.bottom > bounds.bottom) el.scrollTop += rect.top - bounds.top - bounds.height / 2
}
function select(i: number) {
  if (!report.value.slots[i].exceeded) showAlerts.value = false
  updateRouteQuery({ slot: i })
  void revealRow()
}
watch([feed, planning, date, plan], () => { void revealRow() })
function selectDate(value: string) {
  if (validDate(value)) updateRouteQuery({ date: value, slot: index.value })
}
function toggleAlerts() {
  showAlerts.value = !showAlerts.value
  if (showAlerts.value && visibleRows.value.length) select(visibleRows.value[0].index)
}
function openPlan() {
  if (!canOpenPlan.value) return
  if (plan.value && !planning.value) return updateRouteQuery({ tab: 'plan', date: date.value, slot: index.value })
  saveError.value = ''
  editing.value = true
}
async function savePlan(next: LoadPlan) {
  if (!available.value || locked.value || (!editing.value && !importing.value)) return
  if (project.value) {
    const scope = records.key.value
    const slot = index.value
    const target = date.value
    const { baseline, values, threshold, createdAt, updatedAt } = next
    if (await records.save({ baseline, values, threshold, createdAt, updatedAt }) && scope === records.key.value) {
      closeEditors()
      updateRouteQuery({ tab:'plan', date:target, slot })
    }
    return
  }
  const key = storageKey.value
  if (!key) return
  try {
    if (localStorage.getItem(key) !== (plan.value ? JSON.stringify(plan.value) : null)) {
      saveError.value = '草案已在其他窗口修改，请重新载入页面。'
      return
    }
    const slot = index.value
    const now = Math.max(stationClock.value, plan.value?.updatedAt ?? 0)
    const saved = { ...next, createdAt: plan.value?.createdAt ?? now, updatedAt: now }
    localStorage.setItem(key, JSON.stringify(saved))
    localPlan.value = saved
    editing.value = false
    updateRouteQuery({ tab: 'plan', date: date.value, slot })
  } catch { saveError.value = '未能保存，请检查浏览器存储空间。' }
}
const action = computed(() => plan.value ? planning.value ? '调整计划' : '查看计划' : trial.value ? '基于预测编制' : '按预测建计划')
const percent = (v: number | null) => v === null ? '—' : numberText(v) + '%'
const signed = (v: number | null) => (v !== null && v > 0 ? '+' : '') + numberText(v)
const metrics = computed(() => {
  const r = report.value
  const test = backtest.value
  const name = forReview.value ? '计划' : '预测'
  return [
    [name + '电量', numberText(r.energy), 'kWh', r.count + '/48 段' + (r.count < 48 ? ' · 部分合计' : ' · 全天')],
    [name + '峰值', numberText(r.peak?.target), 'kW', r.peak?.label ?? '无有效时段'],
    ...(forReview.value ? [
      ['可比实绩', numberText(r.actualEnergy), 'kWh', r.matched + ' 段 · 计划 ' + numberText(r.matchedEnergy) + ' kWh'],
      ['可比偏差', signed(r.delta), 'kWh', r.matched ? r.exceeded + ' 段超限 · 阈值 ±' + plan.value!.threshold + '%' : '暂无可比时段'],
    ] : [
      [(date.value === tomorrow.value ? '昨日' : '当日') + '回测 MAE', numberText(test.mae), 'kW', test.matched + '/48 段可比 · 平均绝对误差'],
      ['回测 WAPE', numberText(test.wape), '%', test.wape === null ? '无有效实绩分母' : '绝对误差总和 ÷ 实绩绝对值总和'],
    ]),
  ]
})
function exportCsv() {
  const saved = forReview.value ? plan.value : undefined
  downloadReportCsv([
    ['站点','来源','回路','测点','日期（北京时间）','时段','同期天数','同期均值 kW','预测电量 kWh','编制基准 kW','计划 kW','计划电量 kWh',
      '实绩 kW','实绩电量 kWh','实绩覆盖率 %','实绩减' + (saved ? '计划' : '预测') + ' kW','偏差率 %','阈值 %','状态','类型','草案更新时间（北京时间）',
      ...picked.value.basis.map(d => d.date + ' kW')],
    ...report.value.slots.map(s => [props.siteName || stationName, source.value, props.circuit.name, props.circuit.id, date.value, s.label, s.count,
      s.forecast, s.forecast === null ? null : s.forecast / 2, saved?.baseline[s.index] ?? null, saved?.values[s.index] ?? null,
      saved && s.target !== null ? s.target / 2 : null, s.actual, s.actual === null ? null : s.actual / 2, s.coverage * 100, s.difference, s.rate,
      saved?.threshold ?? null, s.status, saved ? trial.value ? '历史试编' : '日前草案' : '预测', saved ? siteDateTime(saved.updatedAt, true) : null,
      ...s.basis.map(d => d.value)]),
  ], title.value + '-' + props.circuit.id + '-' + date.value + '.csv')
}
</script>

<template>
  <DemandResponsePage v-if="response" :circuits="circuits" :circuit="circuit" :site="siteName || stationName" :site-key="siteKey"
    :samples="feed?.samples" :storage-key="responseKey" :latest="latest" :clock="stationClock" :status="status" :source="source"
    :pending="pending" :error="!!failures.length" @refresh="refresh" />
  <main v-else class="business-page energy-view projection" aria-labelledby="projection-title">
    <header class="energy-header">
      <div class="energy-heading">
        <h1 id="projection-title">{{ title }}</h1>
      </div>
      <div class="energy-actions">
        <button class="energy-button" :disabled="!requested.length || pending || reading || saving" @click="refreshAll"><RefreshCw :size="15" />刷新</button>
        <button class="energy-button" :disabled="!feed || (planning && !plan)" @click="exportCsv"><Download :size="15" />导出 CSV</button>
        <button v-if="(!planning && plan) || (editable && (!planning || !locked))" class="energy-button energy-primary"
          :disabled="!canOpenPlan"
          @click="openPlan"><SquarePen :size="15" />{{ action }}</button>
      </div>
    </header>
    <LoadAnalysisTabs :active="planning ? 'plan' : 'forecast'" :point="circuit.id" :date="date" :slot="index" />
    <div class="energy-toolbar">
      <div class="energy-filters">
        <label class="energy-field">回路<select :value="circuit.id" @change="updateRouteQuery({ point: ($event.target as HTMLSelectElement).value, slot: index })">
          <option v-for="item in circuits" :key="item.id" :value="item.id">{{ item.name }}</option>
        </select></label>
        <label class="energy-field">目标日<input type="date" :min="oldest" :max="tomorrow" :value="date" @change="selectDate(($event.target as HTMLInputElement).value)"></label>
        <div class="business-segments">
          <button v-for="[value, label] in shortcuts" :key="value" :aria-pressed="date === value" @click="selectDate(value)">{{ label }}</button>
        </div>
      </div>
      <span class="energy-status" :class="{ warn: failures.length || telemetryError }" role="status"><i />{{ status }}</span>
    </div>
    <p v-if="failure && !editing && !importing" class="message warn" role="alert">
      {{ failure }}{{ record ? ' 保留上次读取结果。' : '' }} <button class="energy-link" @click="reloadPlan">重新载入</button>
    </p>
    <p v-if="reading" class="message" role="status">正在读取项目计划…</p>
    <p v-if="storageError && (!project || record?.value === null)" class="message warn" role="alert">{{ storageError }}</p>
    <p v-if="!feed && !forReview" class="energy-empty">{{ status }}</p>
    <template v-if="feed || forReview">
      <p v-if="planning && (project ? record && !reading && !failure : !storageError)" class="message">
        <template v-if="plan">
          {{ trial ? '历史试编' : '日前草案' }} · {{ siteDateTime(plan.updatedAt, true) }}
          {{ project ? '项目库 · V' + record?.revision : '保存于本机' }} · 不下发控制
          {{ locked ? ' · 已进入执行日，只读复核' : '' }}
        </template>
        <template v-else-if="project">目标日暂无项目计划 · 预测参考</template>
        <template v-else>当日尚无本机计划，以下为预测参考。{{ report.count ? '可按预测编制草案，仅保存在本机。' : '' }}</template>
      </p>
      <p v-if="importable && available" class="message migration">
        本机草案 · {{ date }} · {{ siteDateTime(importable.updatedAt, true) }}
        <button class="energy-link" @click="importing = true">迁入项目库</button>
      </p>
      <p v-if="report.count < 48" class="message warn" role="status">
        {{ 48 - report.count }} 段{{ forReview ? '未编制' : '同期覆盖不足' }}，空白段不计入合计。{{ !forReview ? '每段至少需要两个完整同期日。' : '' }}
      </p>
      <section class="business-surface energy-summary" aria-label="时段汇总">
        <div class="energy-metric" v-for="[label, value, unit, note] in metrics" :key="label">
          <div><span>{{ label }}</span><strong>{{ value }} <small v-if="value !== '—'">{{ unit }}</small></strong><span class="metric-time">{{ note }}</span></div>
        </div>
      </section>
      <div class="energy-grid">
        <section class="business-surface plot" data-route-motion="off">
          <LoadProjectionChart :slots="report.slots" :index="index" :selection="circuit.id + date + planning" :baseline="forReview ? plan?.baseline : undefined" @select="select" />
        </section>
        <section class="business-surface details">
          <header class="energy-panel-head"><h2>{{ forReview ? '偏差复核' : '预测依据' }} <small>{{ picked.label }}</small></h2>
            <span :class="{ warn: picked.exceeded }">{{ picked.status }}</span>
          </header>
          <div class="pair">
            <span>{{ forReview ? '计划' : '预测' }} <b>{{ numberText(picked.target) }}</b> kW</span>
            <span>实绩 <b>{{ numberText(picked.actual) }}</b> kW</span>
          </div>
          <dl v-if="forReview">
            <div><dt>编制基准</dt><dd>{{ numberText(plan?.baseline[index]) }} kW</dd></div>
            <div><dt>实绩覆盖</dt><dd>{{ coverageText(picked.coverage) }}</dd></div>
            <div><dt>实绩减计划</dt><dd>{{ signed(picked.difference) }} kW</dd></div>
            <div><dt>偏差率</dt><dd :class="{ warn: picked.exceeded }">{{ percent(picked.rate) }}</dd></div>
            <div><dt>偏差阈值</dt><dd>±{{ plan?.threshold }}%</dd></div>
          </dl>
          <dl v-else>
            <div v-for="day in picked.basis" :key="day.date">
              <dt>{{ day.date }}</dt><dd><span>{{ day.value === null ? '覆盖 ' + coverageText(day.coverage) : '计入' }}</span>{{ numberText(day.value) }} kW</dd>
            </div>
          </dl>
          <p class="branch-note">{{ forReview ? '计划为零时，非零实绩直接标记超限。' : '日前零点截断 · 同期完整 ' + picked.count + '/5 天取均值' }}</p>
        </section>
      </div>
      <section class="business-surface detail-table">
        <header class="energy-panel-head">
          <h2>{{ forReview ? '计划实绩' : '预测明细' }} <small>{{ date }} · 30 分钟</small></h2>
          <button v-if="forReview" class="energy-link" :aria-pressed="showAlerts" @click="toggleAlerts">{{ showAlerts ? '显示全部' : '仅看超限（' + report.exceeded + '）' }}</button>
          <span v-else>电量为半小时平均功率 × 0.5 h</span>
        </header>
        <div ref="table" class="report-table-scroll">
          <table class="report-table">
            <thead><tr>
              <th>时段</th><th>{{ forReview ? '基准 kW' : '同期天数' }}</th>
              <th>{{ forReview ? '计划' : '预测' }} kW</th><th>{{ forReview ? '计划' : '预测' }} kWh</th>
              <th>实绩 kW</th><th>实绩 kWh</th><th>偏差 kW</th><th>偏差率</th><th>状态</th>
            </tr></thead>
            <tbody>
              <tr v-for="s in visibleRows" :key="s.index" :class="{ selected: index === s.index }" @click="select(s.index)">
                <th><button class="energy-link" :aria-pressed="index === s.index">{{ s.label }}</button></th>
                <td>{{ forReview ? numberText(plan?.baseline[s.index]) : s.count + '/5' }}</td>
                <td>{{ numberText(s.target) }}</td><td>{{ numberText(s.target === null ? null : s.target / 2) }}</td>
                <td>{{ numberText(s.actual) }}</td><td>{{ numberText(s.actual === null ? null : s.actual / 2) }}</td>
                <td>{{ signed(s.difference) }}</td><td>{{ percent(s.rate) }}</td>
                <td :class="{ warn: s.exceeded, ok: s.status === '达标' }">{{ s.status }}</td>
              </tr>
            </tbody>
          </table>
          <p class="energy-empty" v-if="!visibleRows.length">{{ report.matched ? '暂无超限时段' : '暂无可比时段' }}</p>
        </div>
      </section>
      <p class="energy-note">近七日 5 分钟历史按时长积分，缺测断开。预测取目标日前第 2 至 6 天的完整同期均值，回测沿用同一规则。偏差率 =（实绩 − {{ forReview ? '计划' : '预测' }}）÷ {{ forReview ? '计划' : '预测' }}绝对值，零分母留空。</p>
      <LoadPlanEditor v-if="editing" :title="circuit.name + ' · ' + date + (trial ? ' · 历史试编' : ' · 日前草案')" :current="plan"
        :forecast="forecast.map(s => s.forecast)" :index="index" :error="failure || saveError" :project="project" :busy="saving"
        :needs-reload="!!failure" @reload="reloadPlan" @close="editing = false" @save="savePlan" />
      <OpsDialog v-if="importing && importable" title="迁入用电计划" :subtitle="circuit.name + ' · ' + date"
        :busy="saving" v-slot="{ close: dismissDialog }" @close="closeEditors">
        <div class="import-plan">
          <strong>{{ importable.values.filter(v => v !== null).length }}/48 段 · {{ numberText(importEnergy) }} kWh · 阈值 ±{{ importable.threshold }}%</strong>
          <p>仅迁入当前草案，保留本机原件。项目库按当前时间记录，已进入执行日的计划将标为历史试编。</p>
          <p v-if="failure" class="warn" role="alert">{{ failure }}</p>
          <footer><button class="energy-button" :disabled="saving" @click="dismissDialog">取消</button>
            <button v-if="failure" class="energy-button" @click="reloadPlan">重新载入</button>
            <button v-else class="energy-button energy-primary" :disabled="!available" @click="savePlan(importable)">{{ saving ? '迁入中…' : '确认迁入' }}</button>
          </footer>
        </div>
      </OpsDialog>
    </template>
  </main>
</template>

<style scoped>
.energy-heading { gap: 16px; }
.message { padding: 6px 10px; margin: 0 0 var(--business-section-gap); background: var(--energy-hover); color: var(--energy-accent); font-size: 12px; }
.message.warn { background: var(--energy-warning-soft); }
.message.migration,.import-plan footer { display:flex; align-items:center; flex-wrap:wrap; gap:10px; }
.import-plan { display:grid; gap:14px; line-height:1.6; }
.import-plan footer { justify-content:flex-end; }
.projection .warn { color: var(--energy-warning); }
.projection .ok { color: var(--energy-success); }
.energy-grid { grid-template-columns: minmax(0, 1fr) clamp(284px, 29%, 400px); align-items: stretch; }
.energy-metric { padding: 12px 14px; }
.energy-metric strong { font-size: clamp(22px, 2vw, 29px); }
.plot { min-width: 0; }
.pair, dl div, dd { display: flex; align-items: center; justify-content: space-between; }
.pair { padding: 11px 12px; background: var(--energy-hover); color: var(--energy-soft); font-size: 12px; flex-wrap: wrap; gap: 6px; }
.pair b { font-size: 17px; color: var(--energy-text); }
dl { margin: 0 12px; }
dl div { min-height: 34px; border-bottom: 1px solid var(--energy-rule); }
dd { gap: 12px; margin: 0; }
dt, dd span { color: var(--energy-soft); font-size: 12px; }
.detail-table { margin-top: var(--business-section-gap); overflow: hidden; }
.report-table-scroll { max-height: 330px; }
.report-table :is(td, th) { text-align: right; padding: 5px 12px; white-space: nowrap; height: 34px; }
.report-table th:first-child { text-align: left; }
.report-table thead th { position: sticky; top: 0; z-index: 1; background: var(--theme-surface-muted); }
.report-table tbody tr { cursor: pointer; }
.report-table .selected { background: var(--energy-hover); box-shadow: inset 3px 0 var(--energy-accent); }
.energy-link { background: none; border: 0; padding: 0; }
@media (max-width: 960px) {
  .energy-grid { grid-template-columns: minmax(0, 1fr); }
  .energy-heading { gap: 4px; }
}
</style>
