<script setup lang="ts">
import { vRowSelection } from './rowSelection'
import { computed, ref, watch } from 'vue'
import { canOpen } from './permissions'
import { intervalTrend } from './energyReview'
import { DAY, siteDayStart } from './energyCalendar'
import { HOUR } from './energy'
import { comparableHours, coverage, clock, difference, hourLabel, metric, period, show, type Detail } from './stationReports'

const props = defineProps<{ day: Detail; baseline?: Detail }>()
const battery = computed(() => props.day.pointId === 'ess1.p')
const comparison = computed(() => comparableHours(props.day, props.baseline))
const mode = ref<'energyKwh' | 'averageKw' | 'peakKw'>('energyKwh')
const unit = computed(() => mode.value === 'energyKwh' ? 'kWh' : 'kW')
const rows = computed(() => props.day.hours.map(item => {
  const refHour = props.baseline?.hours.find(v => v.hour === item.hour)
  return { ...item, refHour, value: item[mode.value], ref: refHour?.[mode.value] }
}))
const scale = computed(() => {
  const values = rows.value.flatMap(r => [r.value ?? 0, r.ref ?? 0])
  const max = Math.max(0, ...values), min = Math.min(0, ...values)
  const span = max - min || 1
  return { min, max: min + span, span, zero: -min / span * 100 }
})
const mark = (v?: number | null) => {
  const length = (v ?? 0) * 100 / scale.value.span
  return { bottom: (scale.value.zero + Math.min(0, length)) + '%', height: Math.abs(length) + '%' }
}
const pinned = ref<number>()
const hovering = ref<number>()
const partial = ref(false)
const detailList = ref<HTMLElement>()
const focus = computed(() => rows.value.find(r => r.hour === (hovering.value ?? pinned.value)) ??
  rows.value.find(r => r.peakAt != null && r.peakAt === props.day.peakAt) ?? rows.value[0])
const trend = computed(() => {
  const startDay = siteDayStart(props.day.date)
  if (!startDay || !focus.value || !canOpen('history')) return
  const start = startDay + focus.value.hour * HOUR
  if (start < Date.now() - 7 * DAY) return
  return intervalTrend(props.day.pointId, 168, { start, end: start + HOUR }, focus.value.peakAt ?? undefined) + '&resolution=5m'
})
const visible = computed(() => rows.value.filter(r => !partial.value || r.coveredMs < HOUR))
function pick(hour: number) {
  if (partial.value && !visible.value.some(row => row.hour === hour)) partial.value = false
  pinned.value = pinned.value === hour ? undefined : hour
  requestAnimationFrame(() => {
    const root = detailList.value
    const el = root?.querySelector<HTMLElement>('[data-hour="' + hour + '"]')
    if (el && root) root.scrollTop += el.getBoundingClientRect().top - root.getBoundingClientRect().top - root.clientHeight / 2 + el.offsetHeight / 2
  })
}
watch(() => props.day, () => {
  pinned.value = hovering.value = undefined
  if (detailList.value) detailList.value.scrollTop = 0
})
</script>
<template>
  <div class="business-surface energy-summary">
    <div class="energy-metric"><div><span>{{ metric(day.pointId) }} (kWh)</span><strong>{{ show(day.energyKwh) }}</strong>
      <span v-if="battery" class="metric-time">充 {{ show(day.chargeKwh) }} · 放 {{ show(day.dischargeKwh) }}</span>
      <span class="metric-time" v-else>{{ day.pointId }}</span></div></div>
    <div class="energy-metric"><div><span>平均功率 (kW)</span><strong>{{ show(day.averageKw) }}</strong><span class="metric-time">按有效时长</span></div></div>
    <div class="energy-metric"><div><span>峰值功率 (kW)</span><strong>{{ show(day.peakKw) }}</strong><span class="metric-time">{{ clock(day.peakAt) }}</span></div></div>
    <div class="energy-metric"><div><span>有效覆盖</span><strong :class="{ low:day.coveredMs < DAY * .9 }">{{ coverage(day, DAY) }}</strong>
      <span class="metric-time">{{ day.sampleCount }} 个采样</span></div></div>
  </div>
  <section class="business-surface day-chart">
    <header>
      <h2>逐时趋势 <small>{{ unit }}</small></h2>
      <span v-if="comparison" class="day-comparison" :class="{low:comparison.count<24}">{{ comparison.label }}</span>
      <div class="business-segments" aria-label="趋势指标" role="group">
        <button :aria-pressed="mode==='energyKwh'" @click="mode='energyKwh'">{{ metric(day.pointId) }}</button>
        <button :aria-pressed="mode==='averageKw'" @click="mode='averageKw'">平均功率</button>
        <button :aria-pressed="mode==='peakKw'" @click="mode='peakKw'">峰值功率</button>
      </div>
    </header>
    <div class="day-readout" v-if="focus">
      <strong>{{ period(focus.hour) }}</strong><span><i/>{{ day.date }}　<b>{{ show(focus.value) }}</b> {{ unit }}</span>
      <span v-if="baseline"><i/>{{ baseline.date }}　<b>{{ show(focus.ref) }}</b> {{ unit }}</span>
      <span>覆盖 {{ coverage(focus) }}</span>
      <a v-if="trend" :href="trend" class="energy-link">查看趋势</a>
    </div>
    <div class="histogram" @mouseleave="hovering=undefined">
      <div class="ticks"><span>{{ show(scale.max) }}</span><span>{{ show((scale.min + scale.max)/2) }}</span><span>{{ show(scale.min) }}</span></div>
      <div class="plot">
        <i :style="{bottom:scale.zero+'%'}" />
        <button v-for="row in rows" :key="row.hour" :aria-pressed="pinned===row.hour" :class="{focused:focus?.hour===row.hour}"
          :aria-label="period(row.hour) + ' ' + (row.value===null ? '缺测' : show(row.value)+' '+unit)" @click="pick(row.hour)"
          @focus="hovering=row.hour" @blur="hovering=undefined" @mouseenter="hovering=row.hour">
          <i :class="{ missing: row.value===null }" :style="mark(row.value)"/>
          <i v-if="baseline" :class="{ missing: row.ref==null }" :style="mark(row.ref)"/>
          <span v-if="row.hour%3===0">{{ hourLabel(row.hour) }}</span>
        </button>
      </div>
    </div>
  </section>
  <section class="business-surface hours">
    <header><h2>分时数据 <small>{{ visible.length }} / {{ rows.length }}</small></h2>
      <label><input type="checkbox" v-model="partial"> 仅看覆盖不足</label>
    </header>
    <div ref="detailList" class="hour-list" tabindex="0" role="region" aria-label="日报逐时明细">
      <table>
        <thead><tr><th>时段</th><th>{{ metric(day.pointId) }} (kWh)</th>
          <template v-if="battery"><th>充入 (kWh)</th><th>放出 (kWh)</th></template>
          <template v-if="baseline"><th>对比日 (kWh)</th><th>差值 (kWh)</th></template>
          <th>均值 (kW)</th><th>峰值 (kW)</th><th>峰值时间</th><th>样本数</th><th>有效覆盖</th>
        </tr></thead>
        <tbody><tr v-row-selection v-for="row in visible" :key="row.hour" :data-hour="row.hour" :class="{focused:focus?.hour===row.hour}" @mouseenter="hovering=row.hour" @mouseleave="hovering=undefined">
          <th scope="row"><button data-row-select :aria-pressed="pinned===row.hour" @click="pick(row.hour)">{{ period(row.hour) }}</button></th><td>{{ show(row.energyKwh) }}</td>
          <template v-if="battery"><td>{{ show(row.chargeKwh) }}</td><td>{{ show(row.dischargeKwh) }}</td></template>
          <template v-if="baseline"><td>{{ show(row.refHour?.energyKwh) }}</td><td>{{ show(difference(row, row.refHour)) }}</td></template>
          <td>{{ show(row.averageKw) }}</td><td>{{ show(row.peakKw) }}</td><td>{{ clock(row.peakAt) }}</td><td>{{ row.sampleCount }}</td>
          <td :class="{low:row.coveredMs<HOUR}">{{ coverage(row) }}</td>
        </tr></tbody>
      </table>
      <p class="energy-empty" v-if="!visible.length">各时段采样完整</p>
    </div>
    <footer>缺测区间不计入电量。<template v-if="baseline">两日同时段覆盖均达 90% 时显示差值。</template><template v-if="battery">净放电量为放出减去充入。</template></footer>
  </section>
</template>
<style scoped>
header, .day-readout { display:flex; align-items:center; flex-wrap:wrap; gap:8px 16px; padding:8px 12px; }
header { justify-content:space-between; border-bottom:1px solid var(--energy-rule) }
h2 {font-size:15px}
.day-comparison {font-size:12px;color:var(--energy-soft);font-variant-numeric:tabular-nums}
h2 small, .day-readout, footer {color:var(--energy-soft);font-size:12px;font-weight:400}
.day-readout :is(strong,b) {color:var(--energy-text)}
.day-readout span {display:inline-flex;align-items:center;gap:4px}
.day-readout i {height:9px;width:9px;background:var(--energy-chart)}
.day-readout span:nth-of-type(2) i,.plot button i + i {background:var(--theme-chart-3)}
.day-chart {margin-bottom:var(--business-section-gap)}
.histogram {display:flex;gap:8px;padding:8px 16px 30px 8px;height:clamp(168px,22vh,270px);font-size:12px;color:var(--energy-soft)}
.ticks {display:flex; flex-direction:column; justify-content:space-between; min-width:48px;text-align:right;margin:-8px 0}
.plot {flex:1; position:relative; display:grid;grid-template-columns:repeat(24,1fr);border-block:1px solid var(--energy-rule)}
.plot::before,.plot > i {content:"";position:absolute;left:0;right:0;border-top:1px dashed var(--energy-rule);top:50%}
.plot > i {top:auto;border-top:1px solid var(--energy-soft)}
.plot button {position:relative;min-width:0;border:0;padding:0;color:inherit;background:none;display:flex;align-items:end;justify-content:center;gap:3%}
.plot button i {position:relative;min-height:2px;width:33%;max-width:22px;background:var(--energy-chart);transition:height .27s ease,bottom .27s ease}
.plot button i:only-of-type {width:52%}
.plot button i.missing{background:repeating-linear-gradient(135deg,transparent 0 2px,var(--energy-soft) 2px 3px);min-height:6px}
.plot button span {position:absolute;top:calc(100% + 4px);white-space:nowrap}
.plot button.focused,.hours tr.focused {background:var(--energy-hover)}
.plot button[aria-pressed=true] {outline:1px solid var(--energy-accent)}
.hour-list {overflow:auto;max-height:clamp(260px,35vh,480px)}
table {width:100%;border-collapse:separate;border-spacing:0;white-space:nowrap;font-variant-numeric:tabular-nums}
td,th {text-align:right;border-bottom:1px solid var(--energy-rule);padding:8px 12px}
th:first-child {text-align:left}
th button {border:0;background:none;color:var(--theme-link);padding:0}
thead th {position:sticky;top:0;background:var(--theme-surface-raised,var(--energy-panel));color:var(--energy-soft)}
.low {color:var(--energy-warning)}
footer {padding:8px 12px}
@media(min-width:981px){
.histogram {height:clamp(158px,calc(28dvh - 90px),270px)}
.hours {display:flex;flex-direction:column;flex:1 0 auto}
.hour-list {flex:1 0 150px;height:0;max-height:none}
}
@media(max-width:700px){.plot button:nth-of-type(6n+4) span{display:none}.ticks{min-width:28px}.histogram{font-size:10px}}
@media(prefers-reduced-motion:reduce){.plot button i {transition:none}}
</style>
