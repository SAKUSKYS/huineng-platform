<script setup lang="ts">
import { vRowSelection } from './rowSelection'
import './business-page.css'
import './pq-charts.css'
import { computed, nextTick, ref, useId, watch } from 'vue'
import ChartDataStatus from './ChartDataStatus.vue'
import { powerQualityPhases, type PqPhase, type PqSnapshot } from './powerQuality'
import { isReading, plotScale, pointTime, readingText } from './pqPlot'
import { raiseBars, useChartEntrance } from './useChartEntrance'

const props = defineProps<{
  snapshot?: PqSnapshot | null
  loading?: boolean
  error?: boolean
  emptyMessage?: string
  sourceLabel?: string
  embedded?: boolean
}>()
const kinds = [{ key: 'voltage', label: '电压谐波' }, { key: 'current', label: '电流谐波' }] as const
const bands = [
  { id: '2-15', label: '2–15 阶', min: 2, max: 15 },
  { id: '16-31', label: '16–31 阶', min: 16, max: 31 },
  { id: '32-51', label: '32–51 阶', min: 32, max: 51 },
  { id: '2-51', label: '2–51 阶', min: 2, max: 51 },
  { id: '1-51', label: '1–51 阶（含基波）', min: 1, max: 51 },
] as const
const heading = useId()
const chart = ref<HTMLElement>()
const scroller = ref<HTMLElement>()
const kind = ref<'voltage' | 'current'>('voltage')
const bandId = ref<string>('2-15')
const visiblePhases = ref<PqPhase[]>([...powerQualityPhases])
const picked = ref<number | undefined>()
const band = computed(() => bands.find(item => item.id === bandId.value) ?? bands[0])
const rawOrders = computed(() => new Map((props.snapshot?.harmonics ?? []).map(item => [item.order, item])))
const orders = computed(() => Array.from({ length: band.value.max - band.value.min + 1 }, (_, index) => band.value.min + index))
const hasAnySpectrum = computed(() => [...rawOrders.value.keys()].some(order =>
  order >= 1 && order <= 51 && powerQualityPhases.some(phase => value(order, phase) !== null)))
const allValues = computed(() => orders.value.flatMap(order => visiblePhases.value.flatMap(phase => {
  const reading = value(order, phase)
  return reading === null ? [] : [reading]
})))
const hasValues = computed(() => allValues.value.length > 0)
const bounds = computed(() => plotScale(allValues.value, true))
const selectionKey = computed(() => kind.value + ':' + bandId.value)
const summary = computed(() => visiblePhases.value.map(phase => {
  const channel = props.snapshot?.phases[phase]
  const thd = kind.value === 'voltage' ? channel?.voltageThd : channel?.currentThd
  const ranked = [...rawOrders.value.keys()].flatMap(order => {
    const reading = value(order, phase)
    return order >= 2 && order <= 51 && reading !== null && reading > 0 ? [{ order, reading }] : []
  }).sort((a, b) => b.reading - a.reading || a.order - b.order)
  return { phase, thd, first: ranked[0], second: ranked[1] }
}))
const dataStatus = computed(() => {
  if (props.loading) return { state: 'loading' as const, message: '正在读取谐波频谱…' }
  if (props.error) return { state: 'error' as const, message: '谐波频谱读取失败' }
  if (hasAnySpectrum.value) return { state: 'empty' as const, message: '所选阶次或相别没有有效频谱' }
  return { state: 'empty' as const, message: props.emptyMessage || '当前时刻没有可用的谐波频谱' }
})
const finish = useChartEntrance(() => selectionKey.value, () => hasValues.value, () =>
  chart.value ? raiseBars(chart.value.querySelectorAll<HTMLElement>('.pq-harmonic-bar:not(.is-missing)')) : [])

function value(order: number, phase: PqPhase) {
  const reading = rawOrders.value.get(order)?.[kind.value]?.[phase]
  return isReading(reading) && reading >= 0 ? reading : null
}

function ratio(value: number) {
  return 100 * value / bounds.value.maximum
}

function toggle(phase: PqPhase) {
  const current = visiblePhases.value
  if (!current.includes(phase)) visiblePhases.value = powerQualityPhases.filter(item => current.includes(item) || phase === item)
  else if (current.length > 1) visiblePhases.value = current.filter(item => item !== phase)
  finish()
}

async function choose(order: number, focus = false) {
  finish()
  picked.value = order
  if (!focus) return
  await nextTick()
  const target = chart.value?.querySelector<HTMLButtonElement>('[data-pq-order="' + order + '"]')
  const port = scroller.value
  target?.focus({ preventScroll: true })
  if (!target || !port) return
  const rect = target.getBoundingClientRect()
  const frame = port.getBoundingClientRect()
  if (rect.left < frame.left) port.scrollLeft += rect.left - frame.left
  else if (rect.right > frame.right) port.scrollLeft += rect.right - frame.right
}

function step(event: KeyboardEvent, order: number) {
  const index = orders.value.indexOf(order)
  const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: orders.value.length - 1 }[event.key]
  if (next === undefined) return
  event.preventDefault()
  const target = orders.value[Math.max(0, Math.min(orders.value.length - 1, next))]
  if (target !== undefined) void choose(target, true)
}

function orderName(order: number) {
  return '第 ' + order + ' 阶' + (order === 1 ? '（基波）' : '') + '，' + visiblePhases.value.map(phase => {
    const reading = value(order, phase)
    return phase + ' 相 ' + (reading === null ? '缺测' : readingText(reading) + '%')
  }).join('，')
}

watch([orders, hasValues], () => {
  if (!hasValues.value) return
  if (picked.value !== undefined && orders.value.includes(picked.value)) return
  let strongest = -1
  picked.value = orders.value[0]
  for (const order of orders.value) {
    const maximum = Math.max(-1, ...visiblePhases.value.map(phase => value(order, phase) ?? -1))
    if (order === 1 || maximum <= strongest) continue
    strongest = maximum
    picked.value = order
  }
}, { immediate: true })
</script>

<template>
  <section class="business-surface pq-chart-panel pq-spectrum" :class="{ 'pq-chart-embedded': embedded }" data-route-motion="off" :aria-labelledby="heading">
    <header class="pq-chart-head">
      <div :class="{ 'sr-only': embedded }"><h2 :id="heading">谐波频谱</h2><p v-if="sourceLabel">{{ sourceLabel }}</p></div>
      <div class="pq-chart-tools">
        <div class="business-segments pq-spectrum-kind" role="group" aria-label="频谱分量">
          <button v-for="option in kinds" :key="option.key" type="button" :aria-pressed="kind === option.key" @click="kind = option.key">{{ option.label }}</button>
        </div>
        <label class="pq-chart-field">阶次范围
          <select v-model="bandId" aria-label="阶次范围">
            <option v-for="option in bands" :key="option.id" :value="option.id">{{ option.label }}</option>
          </select>
        </label>
      </div>
    </header>
    <div class="pq-chart-filters">
      <div class="pq-series-filter" role="group" aria-label="谐波相别">
        <button v-for="phase in powerQualityPhases" :key="phase" type="button" :class="'pq-phase-' + phase.toLowerCase()"
          :aria-pressed="visiblePhases.includes(phase)" :disabled="visiblePhases.length === 1 && visiblePhases.includes(phase)" @click="toggle(phase)">
          <i class="pq-series-dot" aria-hidden="true" />{{ phase }} 相
        </button>
      </div>
      <time v-if="isReading(snapshot?.time) && !embedded" class="pq-reading-label" :datetime="new Date(snapshot.time).toISOString()">采样时刻 · {{ pointTime(snapshot.time) }}</time>
    </div>
    <div v-if="hasAnySpectrum" class="pq-spectrum-summary" aria-label="各相总谐波畸变率与主要阶次">
      <section v-for="entry in summary" :key="entry.phase" class="pq-spectrum-summary-card" :class="'pq-phase-' + entry.phase.toLowerCase()">
        <div><span class="pq-reading-label"><i class="pq-series-dot" aria-hidden="true" /> {{ entry.phase }} 相 THD</span>
          <strong class="pq-reading-value">{{ readingText(entry.thd) }}<small v-if="isReading(entry.thd)"> %</small></strong></div>
        <dl>
          <div><dt>主谐波</dt><dd>{{ entry.first ? entry.first.order + ' 阶 · ' + readingText(entry.first.reading) + '%' : '—' }}</dd></div>
          <div><dt>次谐波</dt><dd>{{ entry.second ? entry.second.order + ' 阶 · ' + readingText(entry.second.reading) + '%' : '—' }}</dd></div>
        </dl>
      </section>
    </div>
    <div class="pq-spectrum-plot" :aria-busy="loading && !hasValues">
      <div v-if="hasValues" class="pq-spectrum-frame" role="group" aria-label="谐波频谱图，可用左右键、Home 和 End 选择阶次">
        <div class="pq-spectrum-axis" aria-hidden="true">
          <span class="pq-spectrum-unit">%</span>
          <div class="pq-spectrum-guides">
            <span v-for="tick in bounds.ticks" :key="tick" :style="{ bottom: ratio(tick) + '%' }">{{ readingText(tick) }}</span>
          </div>
          <span class="pq-spectrum-axis-label">阶次</span>
        </div>
        <div ref="scroller" class="pq-spectrum-scroll">
          <div ref="chart" class="pq-spectrum-data" :style="{ '--pq-order-count': orders.length }">
            <div class="pq-spectrum-guides" aria-hidden="true">
              <i v-for="tick in bounds.ticks" :key="tick" :style="{ bottom: ratio(tick) + '%' }" />
            </div>
            <button v-for="order in orders" :key="kind + ':' + order" type="button" class="pq-spectrum-order"
              :data-pq-order="order" :aria-pressed="picked === order" :tabindex="picked === order ? 0 : -1"
              :aria-label="orderName(order)" @click="choose(order)" @keydown="step($event, order)">
              <span class="pq-harmonic-stack" aria-hidden="true">
                <span v-for="phase in visiblePhases" :key="phase + ':' + (value(order, phase) === null)" class="pq-harmonic-bar" :class="[
                  'pq-phase-' + phase.toLowerCase(),
                  { 'is-missing': value(order, phase) === null, 'is-zero': value(order, phase) === 0 },
                ]" :data-pq-bar-phase="phase" :style="{ height: ratio(value(order, phase) ?? 0) + '%' }" />
              </span>
              <span class="pq-order-label">{{ order }}</span>
            </button>
          </div>
        </div>
      </div>
      <ChartDataStatus v-else :state="dataStatus.state" :message="dataStatus.message" />
    </div>
    <div v-if="hasValues && picked !== undefined" class="pq-spectrum-reading" role="status" aria-label="所选阶次读数">
      <span>第 <strong>{{ picked }}</strong> 阶{{ picked === 1 ? ' · 基波' : '' }}</span>
      <span v-for="phase in visiblePhases" :key="phase" :class="'pq-phase-' + phase.toLowerCase()">
        <i class="pq-series-dot" aria-hidden="true" />{{ phase }} 相
        <strong>{{ value(picked, phase) === null ? '缺测' : readingText(value(picked, phase)) + '%' }}</strong>
      </span>
    </div>
    <p v-if="hasValues" class="pq-spectrum-swipe" :class="{ 'many-orders': orders.length > 15 }">横向滑动查看其余阶次</p>
    <details v-if="hasValues" class="pq-spectrum-table">
      <summary>逐阶含有率 <span>{{ band.label }}</span></summary>
      <div class="pq-spectrum-table-scroll" tabindex="0" role="region" aria-label="逐阶谐波含有率表">
        <table aria-label="逐阶谐波含有率（%）">
          <thead><tr><th scope="col">阶次</th><th v-for="phase in visiblePhases" :key="phase" scope="col">{{ phase }} 相（%）</th></tr></thead>
          <tbody>
            <tr v-row-selection v-for="order in orders" :key="order" :class="{ 'is-selected': order === picked }">
              <th scope="row"><button type="button" data-row-select class="pq-order-table-link" :aria-pressed="order === picked" @click="choose(order, true)">{{ order }}{{ order === 1 ? ' · 基波' : '' }}</button></th>
              <td v-for="phase in visiblePhases" :key="phase">{{ readingText(value(order, phase)) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </details>
    <p v-if="hasAnySpectrum" class="pq-chart-note">含有率相对于同相基波。THD 统计 2–51 阶；缺测以虚线和「—」表示。</p>
  </section>
</template>

<style scoped>
.pq-spectrum-kind button:active, .pq-spectrum-order:active, .pq-order-table-link:active { scale: none; }
.pq-spectrum-summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); padding: 8px 16px; gap: 8px; }
.pq-spectrum-summary-card { min-width: 0; padding: 8px; background: var(--theme-surface-muted); border-radius: var(--business-control-radius); }
.pq-spectrum-summary-card > div { display: flex; align-items: baseline; justify-content: space-between; gap: 6px; }
.pq-spectrum-summary-card strong { font-size: 19px; }
.pq-spectrum-summary-card dl { display: grid; gap: 2px; margin: 3px 0 0; font-size: 12px; }
.pq-spectrum-summary-card dl > div { display: flex; align-items: baseline; justify-content: space-between; gap: 6px; }
.pq-spectrum-summary-card dt { color: var(--theme-text-muted); }
.pq-spectrum-summary-card dd { margin: 0; font-variant-numeric: tabular-nums; }
.pq-spectrum-plot { position: relative; min-height: 226px; }
.pq-spectrum-frame {
  --pq-spectrum-height: clamp(166px, 28vh, 256px);
  --pq-order-row: 28px;
  display: grid;
  grid-template-columns: 46px minmax(0, 1fr);
  min-width: 0;
  padding: 21px 12px 4px 0;
}
.pq-spectrum-axis { position: relative; min-width: 0; color: var(--theme-chart-axis); font-size: 11px; }
.pq-spectrum-unit { position: absolute; inset: -18px 7px auto auto; }
.pq-spectrum-axis-label { position: absolute; inset: auto 7px 7px auto; }
.pq-spectrum-scroll { overflow-x: auto; min-width: 0; scrollbar-width: thin; }
.pq-spectrum-data {
  position: relative;
  display: grid;
  grid-template-columns: repeat(var(--pq-order-count), minmax(0, 1fr));
  min-width: calc(var(--pq-order-count) * 34px);
  height: calc(var(--pq-spectrum-height) + var(--pq-order-row));
}
.pq-spectrum-guides { position: absolute; inset: 0 0 var(--pq-order-row); pointer-events: none; }
.pq-spectrum-axis .pq-spectrum-guides { height: var(--pq-spectrum-height); }
.pq-spectrum-guides > span { position: absolute; inset-inline-end: 7px; transform: translateY(50%); }
.pq-spectrum-guides > i { position: absolute; inset-inline: 0; border-block-start: 1px solid var(--theme-chart-grid); opacity: .65; }
.pq-spectrum-order { position: relative; isolation: isolate; min-width: 0; border: 0; padding: 0; color: var(--theme-chart-axis); background: transparent; font: inherit; }
.pq-spectrum-order:hover { background: var(--theme-row); }
.pq-spectrum-order[aria-pressed="true"] { background: color-mix(in srgb, var(--theme-accent) 13%, transparent); color: var(--theme-text); font-weight: 650; }
.pq-spectrum-order:focus-visible { outline-offset: -2px; }
.pq-order-label { display: grid; place-items: center; position: absolute; inset: auto 0 0; height: var(--pq-order-row); font-size: 11px; font-variant-numeric: tabular-nums; }
.pq-harmonic-stack { position: absolute; inset: 0 3px var(--pq-order-row); display: flex; justify-content: center; align-items: flex-end; gap: 2px; pointer-events: none; }
.pq-harmonic-bar { flex: 1 1 0; max-width: 16px; background: var(--pq-series); border-radius: 2px 2px 0 0; transform-origin: bottom center; }
.pq-harmonic-bar.is-zero { min-height: 1px; }
.pq-harmonic-bar.is-missing { height: 0; min-height: 0; border-block-start: 1px dashed var(--theme-chart-axis); }
@media screen and (prefers-reduced-motion: no-preference) {
  .pq-harmonic-bar:not(.is-missing) { transition: height 390ms var(--data-change-easing, cubic-bezier(.22, .68, .25, 1)); }
}
.pq-spectrum-reading { display: flex; padding: 8px 12px; gap: 6px 20px; flex-wrap: wrap; border-block-start: 1px solid var(--business-rule); font-size: 12px; }
.pq-spectrum-reading > span { display: inline-flex; gap: 5px; align-items: center; }
.pq-spectrum-swipe { display: none; margin: 0; padding: 0 12px 8px; color: var(--theme-text-muted); font-size: 11px; }
.pq-spectrum-table { border-block: 1px solid var(--business-rule); }
.pq-spectrum-table summary { padding: 8px 12px; cursor: pointer; font-size: 13px; font-weight: 620; }
.pq-spectrum-table summary span { margin-inline-start: 6px; color: var(--theme-text-muted); font-size: 12px; font-weight: 400; }
.pq-spectrum-table-scroll { max-height: 296px; overflow: auto; }
.pq-spectrum-table-scroll:focus-visible { outline-offset: -2px; }
.pq-spectrum-table table { width: 100%; border-spacing: 0; text-align: end; }
.pq-spectrum-table :is(td, th) { padding: 4px 12px; border-block-end: 1px solid var(--business-rule); font-variant-numeric: tabular-nums; }
.pq-spectrum-table thead th { position: sticky; top: 0; background: var(--theme-surface-muted); color: var(--theme-text-muted); font-weight: 550; }
.pq-spectrum-table :is(th:first-child, td:first-child) { text-align: start; }
.pq-spectrum-table tr.is-selected { background: var(--theme-accent-soft); }
.pq-order-table-link { border: 0; padding: 4px 4px 4px 0; background: transparent; color: var(--theme-link); font: inherit; }
.pq-order-table-link:hover { text-decoration: underline; }
@media (max-width: 560px) {
  .pq-spectrum-summary { padding-inline: 8px; }
  .pq-spectrum-summary { grid-template-columns: repeat(auto-fit, minmax(100px, 1fr)); }
  .pq-spectrum-summary-card > div, .pq-spectrum-summary-card dl > div { display: grid; gap: 1px; }
  .pq-spectrum-summary-card dl > div { padding-block: 2px 0; }
  .pq-spectrum-frame { --pq-spectrum-height: 177px; }
  .pq-spectrum-swipe { display: block; }
}
@media (min-width: 561px) and (max-width: 1800px) { .pq-spectrum-swipe.many-orders { display: block; } }
</style>
