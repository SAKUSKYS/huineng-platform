<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { Download } from 'lucide-vue-next'
import { demandEvidence, contractError, evaluateContract, type Contract } from './contractDemand'
import { coverageText, downloadReportCsv, numberText, type PowerCircuit } from './energy'
import { siteDateTime } from './energyCalendar'
import { intervalTrend, roundReading } from './energyReview'
import { canOpen } from './permissions'
import { updateRouteQuery } from './navigation'
import type { HistoryFeed } from './useMonitoringFeed'

const props = defineProps<{ point: PowerCircuit; circuits: PowerCircuit[]; feed?: HistoryFeed; pending: boolean; stale: boolean; end: number }>()
const fields = [
  ['current','现合同 / kW','必填'], ['price','需量单价（元/kW）','必填'],
  ['allowance','宽限比例 / %','无宽限填 0'], ['multiplier','超限倍率','按合同填写'],
  ['proposed','拟申报 / kW','可选'], ['growth','负荷增长 / %','0 至 100'],
] as const
const initial = () => ({ current: '', price: '', allowance: '', multiplier: '', proposed: '', growth: '0' })
const draft = reactive(initial())
const touched = ref(false)
const decimal = (input: string) => /^\d+(\.\d{1,4})?$/.test(input.trim()) ? Number(input) : NaN
const terms = computed<Contract>(() => ({
  current: decimal(draft.current), price: decimal(draft.price), allowance: decimal(draft.allowance),
  multiplier: decimal(draft.multiplier), growth: decimal(draft.growth),
  proposed: draft.proposed.trim() === '' ? null : decimal(draft.proposed),
}))
const error = computed(() => contractError(terms.value))
const observed = computed(() => demandEvidence(props.feed?.samples ?? [], props.end))
const analysis = computed(() => evaluateContract(terms.value, observed.value))
const blocked = computed(() => props.stale || props.pending || !props.feed)
const best = computed(() => blocked.value ? null : analysis.value?.lowest)
const hasReplay = computed(() => props.feed?.samples.some(r => r.backfilled) || !!props.feed?.backfillRanges?.length)
const state = computed(() => props.pending ? '更新中' : !props.feed ? '暂无回路历史'
  : props.stale ? '采集或历史已失效 · 暂停方案优选' : !observed.value.complete ? '窗口不全 · 暂停方案优选'
  : (observed.value.peak?.demand ?? 0) <= 0 ? '无正向需量' : '全部窗口有效')
const top = computed(() => Math.max(.001, observed.value.peak?.demand ?? 0))
const cost = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const power = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 4 })
const money = (v?: number) => v == null ? '—' : cost.format(v)
function reset() {
  Object.assign(draft, initial())
  touched.value = false
}
function download() {
  const a = analysis.value
  if (!a || blocked.value) return
  const c = terms.value, o = observed.value
  downloadReportCsv([
    ['回路', props.point.name, props.point.id, '按观测峰值试算', state.value, hasReplay.value ? '含补传' : ''],
    ['起始（北京）', siteDateTime(o.start), '截至（北京）', siteDateTime(o.end), '完整窗口', o.count, '全部窗口', o.total],
    ['现合同(kW)', c.current, '单价(元/kW)', c.price, '宽限(%)', c.allowance, '超限倍率', c.multiplier],
    ['观测峰值(kW)', roundReading(o.peak?.demand), '增长(%)', c.growth, '测算峰值(kW)', roundReading(a.peak)],
    ['方案', '申报(kW)', '宽限上限(kW)', '超限(kW)', '基本费(元)', '超限费(元)', '合计(元)', '相对现合同(元)'],
    ...a.rows.map(r => [r.title, r.kw, roundReading(r.ceiling), roundReading(r.excess), r.base, r.extra, r.total, r.difference]),
    ['窗口起点（北京）', '窗口终点（北京）', '平均功率(kW)', '覆盖率'],
    ...o.days.flatMap(d => d.slots.map(r => [siteDateTime(r.start), siteDateTime(r.end), roundReading(r.demand), coverageText(r.coverage)])),
  ], '合同需量-' + props.point.id + '.csv')
}
</script>

<template>
  <div class="contract">
    <div class="energy-toolbar">
      <div class="energy-filters">
        <label class="energy-field">回路<select :value="point.id" @change="updateRouteQuery({ point: ($event.target as HTMLSelectElement).value })">
          <option v-for="item in circuits" :key="item.id" :value="item.id">{{ item.name }}</option>
        </select></label>
        <span v-if="feed" class="energy-period">{{ siteDateTime(observed.start) }} — {{ siteDateTime(observed.end) }}（北京）</span>
        <span v-if="hasReplay" class="warn">含离线补传</span>
      </div>
      <button class="energy-button" type="button" :disabled="!analysis || blocked" @click="download"><Download :size="14" />导出 CSV</button>
    </div>
    <section class="business-surface energy-summary" aria-label="观测需量">
      <div class="energy-metric"><div><span>15 分钟峰值 / kW</span><strong>{{ numberText(observed.peak?.demand) }}</strong></div></div>
      <div class="energy-metric"><div><span>95 分位需量 / kW</span><strong>{{ numberText(observed.p95) }}</strong></div></div>
      <div class="energy-metric"><div><span>完整窗口</span><strong>{{ observed.count }} <small>/ {{ observed.total }}</small></strong></div></div>
      <div class="energy-metric"><div><span>现合同超限窗口</span><strong>{{ analysis?.exceeded.length ?? '—' }}</strong></div></div>
    </section>

    <div class="contract-grid">
      <section class="business-surface">
        <header class="energy-panel-head">
          <h2>合同条件</h2>
          <button type="button" class="energy-link" @click="reset">清空</button>
        </header>
        <form @submit.prevent="touched = true">
          <label v-for="[key, label, hint] in fields" :key="key" class="energy-field">{{ label }}
            <input v-model="draft[key]" type="text" inputmode="decimal" :placeholder="hint" :required="key !== 'proposed'" maxlength="13" @blur="touched = true" />
          </label>
        </form>
        <p v-if="touched && error" class="contract-note warn" role="alert">{{ error }}</p>
        <p class="contract-note">基本费按申报需量计算，超限部分按单价乘倍率另计。参数仅本页有效。</p>
      </section>

      <section class="business-surface">
        <header class="energy-panel-head">
          <h2>单周期费用试算</h2>
          <span :class="{ warn: !observed.complete || blocked }" role="status">{{ state }}</span>
        </header>
        <template v-if="analysis">
          <div class="quote">
            <span>测算峰值 <b>{{ numberText(analysis.peak) }} kW</b></span>
            <span>现合同 <b>{{ money(analysis.current.total) }} 元</b></span>
            <span v-if="best" class="best">候选最低 <b>{{ best.kw }} kW · {{ money(best.total) }} 元</b></span>
          </div>
          <div class="overflow" role="region" aria-label="候选方案对照" tabindex="0">
            <table>
              <thead><tr><th>方案</th><th>申报 kW</th><th>超限 kW</th><th>基本费</th><th>超限费</th><th>合计 / 元</th><th>增减 / 元</th></tr></thead>
              <tbody>
                <tr v-for="r in analysis.rows" :key="r.kw" :class="{ best: best === r }">
                  <th scope="row">{{ r.title }}</th>
                  <td>{{ r.kw }}</td><td :class="{ warn: r.excess > 0 }">{{ power.format(r.excess) }}</td>
                  <td>{{ money(r.base) }}</td><td>{{ money(r.extra) }}</td><td><b>{{ money(r.total) }}</b></td>
                  <td>{{ r.difference > 0 ? '+' : '' }}{{ money(r.difference) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p class="contract-note">按近 7 天观测峰值和设定增幅比较，不含其他费用。结果仅供核对。</p>
        </template>
        <p v-else class="contract-note">填写合同条件后显示候选方案与费用差额。</p>
      </section>
    </div>

    <div class="contract-grid readings">
      <section class="business-surface" aria-label="每日需量上限">
        <header class="energy-panel-head"><h2>每日最大需量</h2><span>完整窗口 / 总窗口</span></header>
        <div class="demand-days">
          <div v-for="d in observed.days" :key="d.date">
            <time>{{ d.date.slice(5) }}</time>
            <span class="track"><i :style="{ width: 100*Math.max(0,d.peak?.demand ?? 0)/top + '%' }"></i></span>
            <b>{{ numberText(d.peak?.demand) }} kW</b>
            <span :class="{ warn: d.valid.length !== d.slots.length }">{{ d.valid.length }} / {{ d.slots.length }}</span>
          </div>
        </div>
      </section>
      <section class="business-surface">
        <header class="energy-panel-head"><h2>高需量时段</h2><span>按小时取峰值 · 前 8 位</span></header>
        <div class="overflow" v-if="observed.peaks.length">
          <table>
            <thead><tr><th>窗口起点 · 北京</th><th>平均功率 / kW</th><th>现合同上限 / kW</th><th>超限 / kW</th></tr></thead>
            <tbody>
              <tr v-for="row in observed.peaks" :key="row.start">
                <th scope="row">
                  <a v-if="canOpen('history')" class="detail-link" :href="intervalTrend(point.id, 168, row)">{{ siteDateTime(row.start) }}</a>
                  <span v-else>{{ siteDateTime(row.start) }}</span>
                </th>
                <td>{{ power.format(row.demand) }}</td><td>{{ analysis ? power.format(analysis.current.ceiling) : '—' }}</td>
                <td :class="{ warn: analysis && row.demand > analysis.current.ceiling + 1e-8 }">
                  {{ analysis ? power.format(Math.max(0,row.demand-analysis.current.ceiling)) : '—' }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else class="contract-note">暂无完整的 15 分钟窗口</p>
      </section>
    </div>
  </div>
</template>

<style scoped>
.contract { min-width: 0; container-type: inline-size; font-variant-numeric: tabular-nums; }
.contract-grid { display: grid; grid-template-columns: minmax(280px, 31%) minmax(0,1fr); gap: var(--business-section-gap); margin-bottom: var(--business-section-gap); }
.contract-grid section, .contract-grid form, .contract-grid label { min-width: 0; }
.contract-grid form { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); padding: 12px; gap: 10px; }
.contract-grid .energy-field { display: grid; gap: 4px; font-size: 12px; white-space: normal; }
.contract-grid input { max-width: none; width: 100%; min-width: 0; }
.contract button.energy-link { border: 0; background: none; color: var(--energy-accent); }
.contract-note, .quote, .demand-days { padding: 10px 12px; color: var(--energy-soft); }
.contract-note { font-size: 12px; line-height: 1.6; }
.contract-grid .energy-panel-head span { color: var(--energy-soft); font-size: 12px; }
.quote { display: flex; gap: 8px 16px; flex-wrap: wrap; }
.quote b, .demand-days b { color: var(--energy-text); }
.contract .best, .contract .best b { color: var(--energy-success); }
.contract .warn, .contract-grid .energy-panel-head .warn { color: var(--energy-warning); }
.overflow { overflow: auto; max-width: 100%; }
table { width: 100%; border-spacing: 0; text-align: right; white-space: nowrap; }
th, td { padding: 7px 10px; border-bottom: 1px solid var(--energy-rule); }
th:first-child { text-align: left; }
thead th { background: var(--energy-row); color: var(--energy-soft); font-size: 12px; }
tbody tr:last-child > * { border: none; }
.demand-days > div { display: grid; grid-template-columns: auto minmax(32px, 1fr) auto 60px; gap: 8px; align-items: center; min-height: 35px; text-align: right; }
.track { background: var(--energy-row); height: 6px; }
.track i { display: block; height: 100%; background: var(--energy-chart); }
@container (max-width: 940px) {
  .contract-grid { grid-template-columns: minmax(0,1fr); }
  .contract-grid form { grid-template-columns: repeat(3,minmax(0,1fr)); }
}
@container (max-width: 600px) {
  .contract-grid form { grid-template-columns: repeat(2,minmax(0,1fr)); }
  .demand-days > div { font-size: 12px; gap: 5px; }
  .contract .energy-summary { grid-template-columns: repeat(2,minmax(0,1fr)); }
}
</style>
