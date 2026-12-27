<script setup lang="ts">
import './business-page.css'
import './energy.css'
import { computed, ref } from 'vue'
import { RefreshCw } from 'lucide-vue-next'
import DemandTrend from './DemandTrend.vue'
import ContractDemand from './ContractDemand.vue'
import LoadAnalysisTabs from './LoadAnalysisTabs.vue'
import { demandBranchShares, demandDates, demandDays, type DemandPeriod, type DemandSlot } from './demandAnalysis'
import { circuitList, coverageText, HOUR, INCOMER, numberText, type EnergyHours } from './energy'
import { DAY, siteDate, siteDayStart } from './energyCalendar'
import { offsetClock } from './loadAnalysis'
import type { Point } from './model'
import { updateRouteQuery, useMonitorQuery } from './navigation'
import { useEnergyHistory } from './useEnergyHistory'

const props = defineProps<{ points: Point[]; timestamp?: number; telemetryError: boolean }>()
const query = useMonitorQuery('load-analysis')
const circuits = computed(() => circuitList(props.points))
const current = computed(() => circuits.value.find(circuit => circuit.id === query.value.get('point')) ?? circuits.value[0]!)
const branches = computed(() => current.value.id === INCOMER ? circuits.value.filter(circuit => circuit.id !== INCOMER) : [])
const contract = computed(() => query.value.get('demandView') === 'contract')
const requested = computed(() => props.timestamp || props.points.length || props.telemetryError
  ? contract.value ? [current.value] : [current.value, ...branches.value] : [])
const hours = ref<EnergyHours>(168)
const { snapshot, pending, failures, stale, refresh } = useEnergyHistory(requested, hours, '5m')
const latest = computed(() => snapshot.value?.window.end ?? props.timestamp ?? Date.now())
const unavailable = computed(() => stale.value || props.telemetryError || !!failures.value.length ||
  props.points.find(p => p.id === current.value.id)?.quality === 'stale' ||
  latest.value < (props.timestamp ?? Date.now()) - 600_000)
const latestDate = computed(() => siteDate(latest.value))
const oldestDate = computed(() => siteDate(snapshot.value?.window.start ?? latest.value - 7 * DAY))
const validDate = (value: string | null) => value !== null && siteDayStart(value) !== null && value >= oldestDate.value && value <= latestDate.value
const anchorDate = computed(() => {
  const value = query.value.get('demandEnd') ?? query.value.get('date')
  return value && validDate(value) ? value : latestDate.value
})
const period = computed<DemandPeriod>(() => {
  const value = query.value.get('demandPeriod')
  return value === 'day' || value === 'month' ? value : 'week'
})
const month = computed(() => anchorDate.value.slice(0, 7))
const heatmap = computed(() => query.value.get('demandView') === 'heat')
const times = Array.from({ length: 97 }, (_, index) => ({ minute: index * 15, title: offsetClock(index * 15 * 60_000) }))

function readMinute(name: string, minimum: number, maximum: number, fallback: number) {
  const raw = query.value.get(name)
  if (raw === null) return fallback
  const value = Number(raw)
  return Number.isInteger(value) && value % 15 === 0 && value >= minimum && value <= maximum ? value : fallback
}

const startMinute = computed(() => readMinute('demandFrom', 0, 1425, 0))
const endMinute = computed(() => readMinute('demandTo', startMinute.value + 15, 1440, 1440))
const dates = computed(() => demandDates(anchorDate.value, period.value, latest.value))
const date = computed(() => {
  const value = query.value.get('date')
  return value && dates.value.includes(value) ? value : anchorDate.value
})
const days = computed(() => {
  const feed = snapshot.value?.reads.get(current.value.id)
  return demandDays(feed?.samples ?? [], dates.value, startMinute.value, endMinute.value, latest.value)
})
const day = computed(() => days.value.find(entry => entry.date === date.value))
const selectedSlot = computed(() => {
  const value = Number(query.value.get('demandAt'))
  return day.value?.slots.find(slot => slot.start === value) ?? day.value?.peak ?? day.value?.slots.at(-1)
})
const dailyReadings = computed(() => days.value.map(entry => ({ label: entry.date.slice(5), value: entry.peak?.demand ?? null })))
const withinDay = computed(() => day.value?.slots.map(entry => ({ label: offsetClock(entry.start - day.value!.start), value: entry.demand })) ?? [])
const dailySelected = computed(() => days.value.findIndex(entry => entry.date === date.value))
const slotIndex = computed(() => day.value?.slots.findIndex(entry => entry.start === selectedSlot.value?.start))
const heatHours = computed(() => Array.from({ length: 24 }, (_, hour) => hour)
  .filter(hour => hour * 60 < endMinute.value && (hour + 1) * 60 > startMinute.value))
const heatMaximum = computed(() => Math.max(0, ...days.value.map(entry => entry.peak?.demand ?? 0)))
const heatRows = computed(() => days.value.map(entry => ({
  date: entry.date,
  cells: heatHours.value.map(hour => {
    const start = entry.start + hour * HOUR
    const slots = entry.slots.filter(slot => slot.start >= start && slot.start < start + HOUR)
    const peak = slots.reduce<DemandSlot | null>((best, slot) =>
      slot.demand !== null && (best?.demand == null || slot.demand > best.demand) ? slot : best, null)
    const intensity = peak?.demand == null || heatMaximum.value === 0 ? 0 : Math.max(0, Math.min(1, peak.demand / heatMaximum.value))
    return { start, peak, target: peak ?? slots[0], intensity, label: `${entry.date} ${offsetClock(hour * HOUR)}：${peak?.demand == null ? '暂无有效需量' : `${numberText(peak.demand)} kW`}` }
  }),
})))
const shares = computed(() => selectedSlot.value && branches.value.length ? demandBranchShares(
  branches.value.map(branch => snapshot.value?.reads.get(branch.id)?.samples ?? []), selectedSlot.value,
) : undefined)
const syncLabel = computed(() => {
  if (!requested.value.length) return '正在读取回路目录'
  if (pending.value) return '正在读取五分钟有功历史'
  if (stale.value) return '刷新失败，保留上次数据'
  if (failures.value.length) return '部分回路历史暂不可用'
  return snapshot.value?.reads.get(current.value.id)?.source === 'ingest' ? '网关采集 · 北京时间' : '北京时间'
})

function selectDate(value: string, slot?: DemandSlot | null) {
  updateRouteQuery({ date: value, demandEnd: anchorDate.value, demandAt: slot?.start ?? null })
}

function changeDate(value: string) {
  if (validDate(value)) updateRouteQuery({ date: value, demandEnd: null, demandAt: null })
}

function selectMonth(value: string) {
  const first = `${value}-01`
  if (siteDayStart(first) !== null) changeDate(first < oldestDate.value ? oldestDate.value : first)
}

function windowText(slot: DemandSlot) {
  const start = siteDayStart(siteDate(slot.start))!
  return `${offsetClock(slot.start - start)}–${offsetClock(slot.end - start)}`
}
</script>

<template>
  <main class="business-page energy-view demand-page" aria-labelledby="demand-title">
    <header class="energy-header">
      <div class="energy-heading"><h1 id="demand-title">{{ contract ? '合同需量' : '需量分析' }}</h1>
        <LoadAnalysisTabs :active="contract ? 'contract' : 'demand'" :point="current.id" :date="date" /></div>
      <div class="energy-actions">
        <span class="energy-status" :class="{ warn: failures.length || telemetryError }" role="status"><i />{{ syncLabel }}</span>
        <button class="energy-button" type="button" :disabled="pending || !requested.length" @click="refresh"><RefreshCw :size="15" aria-hidden="true" />刷新</button>
      </div>
    </header>

    <ContractDemand v-if="contract" :key="current.id" :point="current" :circuits="circuits" :feed="snapshot?.reads.get(current.id)"
      :pending="pending" :stale="unavailable" :end="latest" />
    <template v-else>
    <div class="energy-toolbar">
      <div class="energy-filters">
        <label class="energy-field">回路<select :value="current.id" @change="updateRouteQuery({ point: ($event.target as HTMLSelectElement).value })">
          <option v-for="circuit in circuits" :key="circuit.id" :value="circuit.id">{{ circuit.name }}</option>
        </select></label>
        <label class="energy-field">日期<input type="date" :min="oldestDate" :max="latestDate" :value="anchorDate" @change="changeDate(($event.target as HTMLInputElement).value)" /></label>
        <label class="energy-field">周期<select :value="period" @change="updateRouteQuery({ demandPeriod: ($event.target as HTMLSelectElement).value, date: anchorDate, demandEnd: null, demandAt: null })">
          <option value="day">单日</option><option value="week">近七日</option><option value="month">整月</option>
        </select></label>
        <label v-if="period === 'month'" class="energy-field">月份<input type="month" :min="oldestDate.slice(0, 7)" :max="latestDate.slice(0, 7)" :value="month"
          @change="selectMonth(($event.target as HTMLInputElement).value)" /></label>
        <label class="energy-field">起始时段<select :value="startMinute" @change="updateRouteQuery({ demandFrom: ($event.target as HTMLSelectElement).value, demandAt: null })">
          <option v-for="time in times.filter(option => option.minute < endMinute)" :key="time.minute" :value="time.minute">{{ time.title }}</option>
        </select></label>
        <label class="energy-field">结束时段<select :value="endMinute" @change="updateRouteQuery({ demandTo: ($event.target as HTMLSelectElement).value, demandAt: null })">
          <option v-for="time in times.filter(option => option.minute > startMinute)" :key="time.minute" :value="time.minute">{{ time.title }}</option>
        </select></label>
      </div>
    </div>

    <section class="business-surface energy-summary demand-summary" aria-label="当日需量指标">
      <div class="energy-metric"><div><span>最大需量</span><strong>{{ numberText(day?.peak?.demand) }} <small v-if="day?.peak">kW</small></strong></div></div>
      <div class="energy-metric"><div><span>峰值时间</span><strong>{{ day?.peak ? windowText(day.peak) : '—' }}</strong></div></div>
      <div class="energy-metric"><div><span>采样覆盖率</span><strong>{{ day?.slots.length && !pending ? coverageText(day.coverage) : '—' }}</strong></div></div>
      <div class="energy-metric"><div><span>完整窗口</span><strong>{{ day?.validWindows ?? 0 }} <small>/ {{ day?.slots.length ?? 0 }}</small></strong></div></div>
    </section>

    <section class="business-surface energy-card demand-panel" aria-labelledby="demand-peaks-title" :aria-busy="pending">
      <header class="energy-panel-head">
        <h2 id="demand-peaks-title">每日最大需量 <small>kW</small></h2>
        <div class="business-segments" role="group" aria-label="最大需量视图">
          <button type="button" :aria-pressed="!heatmap" @click="updateRouteQuery({ demandView: null })">曲线</button>
          <button type="button" :aria-pressed="heatmap" @click="updateRouteQuery({ demandView: 'heat' })">热力图</button>
        </div>
      </header>
      <div v-if="heatmap" class="demand-heat-scroll" role="region" tabindex="0" aria-label="每日时段需量热力图">
        <table class="demand-heat-map">
          <thead><tr><th scope="col">日期</th><th v-for="hour in heatHours" :key="hour" scope="col">{{ offsetClock(hour * HOUR) }}</th></tr></thead>
          <tbody><tr v-for="row in heatRows" :key="row.date" :class="{ 'is-selected': row.date === date }">
            <th scope="row">{{ row.date.slice(5) }}</th>
            <td v-for="cell in row.cells" :key="cell.start"><button type="button" :title="cell.label" :aria-label="cell.label" :class="{ 'is-missing': !cell.peak }"
              :disabled="!cell.target" :style="{ '--demand-cell-level': `${18 + cell.intensity * 72}%` }" @click="selectDate(row.date, cell.target)" /></td>
          </tr></tbody>
        </table>
      </div>
      <div v-else>
        <DemandTrend :readings="dailyReadings" name="每日最大需量曲线" :selected="dailySelected" />
        <div class="demand-day-choices" aria-label="选择需量日期">
          <button v-for="entry in days" :key="entry.date" type="button" class="business-option" :aria-pressed="entry.date === date" @click="selectDate(entry.date)">
            {{ entry.date.slice(5) }} <strong>{{ numberText(entry.peak?.demand) }}</strong>
          </button>
        </div>
      </div>
      <p class="energy-note demand-note">{{ heatmap ? '每格为该小时最大 15 分钟需量。' : '' }}可查询最近七天。</p>
    </section>

    <div class="energy-grid demand-detail">
      <section class="business-surface energy-card" aria-labelledby="demand-day-title">
        <header class="energy-panel-head"><h2 id="demand-day-title">日内需量 <small>{{ date }}</small></h2>
          <label class="energy-field">15 分钟窗口<select :value="selectedSlot?.start" :disabled="!day?.slots.length" @change="updateRouteQuery({ demandAt: ($event.target as HTMLSelectElement).value })">
            <option v-for="slot in day?.slots" :key="slot.start" :value="slot.start">{{ windowText(slot) }}{{ slot.demand === null ? ' · 缺测' : '' }}</option>
          </select></label>
        </header>
        <DemandTrend :readings="withinDay" name="日内 15 分钟需量曲线" :selected="slotIndex" />
        <p v-if="selectedSlot" class="energy-note demand-note">{{ windowText(selectedSlot) }} · {{ selectedSlot.demand === null ? '需量缺测' : `${numberText(selectedSlot.demand)} kW` }} · 覆盖 {{ coverageText(selectedSlot.coverage) }}</p>
      </section>

      <section class="business-surface energy-card" aria-labelledby="demand-branch-title">
        <header class="energy-panel-head"><h2 id="demand-branch-title">同一窗口支路占比</h2><span v-if="selectedSlot">{{ windowText(selectedSlot) }}</span></header>
        <div v-if="branches.length && shares" class="demand-branch-wrap" role="region" tabindex="0" aria-label="同一窗口支路表">
          <table class="report-table demand-branch-table">
            <thead><tr><th scope="col">支路</th><th scope="col">需量（kW）</th><th scope="col">占比</th></tr></thead>
            <tbody><tr v-for="(branch, index) in branches" :key="branch.id">
              <th scope="row"><button class="energy-link" type="button" @click="updateRouteQuery({ point: branch.id, demandAt: selectedSlot?.start })">{{ branch.name }}</button></th>
              <td>{{ numberText(shares.demand[index]) }}</td>
              <td>{{ shares.shares[index] == null ? '—' : coverageText(shares.shares[index]!) }}</td>
            </tr></tbody>
          </table>
          <p class="energy-note demand-note">共同覆盖 {{ coverageText(shares.coverage) }}。占比以表中支路同窗合计为分母。</p>
        </div>
        <p v-else class="energy-note demand-note">{{ current.id === INCOMER ? '请选择已有采样的需量窗口。' : '当前回路没有已登记的下级支路。' }}
          <button v-if="current.id !== INCOMER" type="button" class="energy-link" @click="updateRouteQuery({ point: INCOMER })">返回进线</button>
        </p>
      </section>
    </div>
    <p class="energy-note demand-note">完整 15 分钟窗口以有功功率的时间加权平均计算。缺测留空，有效零值保留。</p>
    </template>
  </main>
</template>

<style scoped>
.demand-panel { margin-block-end: var(--business-section-gap); }
.demand-page .energy-field { position: relative; }
.demand-page .energy-metric strong { font-weight: 700; }
.demand-day-choices { display: flex; flex-wrap: wrap; gap: 4px; padding: 8px 16px; }
.demand-day-choices button { display: inline-flex; gap: 6px; align-items: center; min-height: 28px; padding: 4px 8px; border: 0; font: inherit; }
.demand-note { padding: 8px 16px; color: var(--energy-soft); }
.demand-heat-scroll, .demand-branch-wrap { max-width: 100%; overflow-x: auto; }
.demand-heat-map { width: 100%; border-spacing: 2px; padding: 0 8px 8px; font-size: 11px; }
.demand-heat-map th { padding: 4px; color: var(--energy-soft); text-align: left; white-space: nowrap; }
.demand-heat-map .is-selected th { color: var(--energy-accent); }
.demand-heat-map button { display: block; min-width: 26px; width: 100%; min-height: 24px; padding: 0; border: 0; background: color-mix(in srgb, var(--energy-chart) var(--demand-cell-level), var(--energy-row)); }
.demand-heat-map button.is-missing { background: repeating-linear-gradient(135deg, var(--energy-panel), var(--energy-panel) 4px, var(--energy-row) 4px, var(--energy-row) 8px); }
.demand-branch-table { min-width: 300px; }
.demand-page button.energy-link { padding: 0; border: 0; background: none; }
@media (max-width: 850px) { .demand-detail { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 520px) {
  .demand-summary { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .demand-summary .energy-metric:nth-child(3) { border-left: 0; }
  .demand-summary .energy-metric:nth-child(n+3) { border-top: 1px solid var(--energy-rule); }
}
</style>
