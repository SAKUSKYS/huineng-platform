<script setup lang="ts">
import { computed, ref } from 'vue'
import { coverageText, downloadReportCsv, type Span } from './energy'
import { DAY, siteDateTime } from './energyCalendar'
import { number, type summarize } from './storageOperations'
import { baseRevenue, payback, type ReturnPlan } from './storageReview'

const props = defineProps<{ totals: ReturnType<typeof summarize>; period: Span; hours: number; tariff: string; pending: boolean;
  rows: Array<Span & { duration: number; label: string; net: number }> }>()
const manual = ref(false)
const daily = ref<number | ''>('')
const plan = ref<ReturnPlan>({ investment: '', annualCost: '', days: '', decline: '', years: '' })
const complete = computed(() => props.rows.filter(row => row.end - row.start === DAY && row.duration === DAY && Number.isFinite(row.net)))
const partial = computed(() => props.totals.duration !== DAY * props.hours / 24)
const reference = computed(() => {
  if (props.pending) return
  if (partial.value && complete.value.length) return complete.value.reduce((sum,row) => sum + row.net, 0) / complete.value.length
  return baseRevenue(props.totals.net, props.totals.duration, props.hours)
})
const base = computed(() => manual.value ? daily.value === '' ? undefined : daily.value : reference.value)
const result = computed(() => payback(base.value, plan.value))
const fields = [
  ['investment','初始投资 (元)',0,1e12,'any'], ['annualCost','年固定成本 (元)',0,1e12,'any'],
  ['days','年运行天数',1,365,1], ['decline','年电量衰减 (%)',0,100,'any'], ['years','测算年限',1,50,1],
] as const
function download() {
  if (!result.value || base.value == null) return
  const source = manual.value ? '手动输入' : partial.value ? props.tariff + ' · 完整日 ' + complete.value.map(r => r.label).join('、')
    : [props.tariff,siteDateTime(props.period.start,true),siteDateTime(props.period.end,true)].join(' · ')
  downloadReportCsv([['日均价差收益 (元)',base.value,'来源',source],...fields.map(([key,label]) => [label,plan.value[key]]),
    ['首次静态回收 (年)',result.value.recovery ?? '期内未回收','累计净回报率 (%)',result.value.roi],
    ['年度','电量系数','价差收益 (元)','净现金流 (元)','累计净额 (元)'],
    ...result.value.rows.map(r=>[r.year,r.factor,r.revenue,r.flow,r.balance])],'储能静态回报试算.csv')
}
</script>

<template>
  <section class="business-surface microgrid-panel payback" aria-label="投资回收试算">
    <header class="microgrid-panel-header">
      <h2>投资回收试算</h2>
      <div class="business-segments" role="group" aria-label="日均价差收益来源">
        <button type="button" :aria-pressed="!manual" @click="manual=false">本期日均</button>
        <button type="button" :aria-pressed="manual" @click="manual=true">手动输入</button>
      </div>
      <button type="button" class="microgrid-link" :disabled="!result" @click="download">导出试算表</button>
    </header>
    <div class="microgrid-dispatch-form">
      <label v-if="manual">日均价差收益 (元)<input type="number" v-model.number="daily" step="any" /></label>
      <div v-else>{{ partial && complete.length ? '完整' + complete.length + '日 · 日均价差收益' : '本期日均价差收益' }}<strong>{{ number(reference,2) }} 元</strong></div>
      <label v-for="[key,label,min,max,step] in fields" :key="key">{{ label }}
        <input type="number" v-model.number="plan[key]" :min="min" :max="max" :step="step" required />
      </label>
    </div>
    <p v-if="!manual && partial && reference != null" class="microgrid-chart-meta">仅计完整日 · {{ complete.map(r=>r.label).join('、') }}</p>
    <p v-if="!manual && reference == null" class="microgrid-chart-meta">
      {{ pending ? '读取收益…' : '本期覆盖 ' + coverageText(totals.coverage) + '，需完整周期或手动输入日均收益。' }}
    </p>
    <p v-else-if="!result" class="microgrid-chart-meta">投资须大于 0，成本非负，年运行 1–365 天，年衰减 0–100%，测算 1–50 年。</p>
    <template v-else>
      <div class="returns">
        <div>首年净现金流<strong>{{ number(result.rows[0].flow,2) }} 元</strong></div>
        <div>首次静态回收<strong>{{ result.recovery == null ? '期内未回收' : number(result.recovery,2) + ' 年' }}</strong></div>
        <div>期末累计净额<strong>{{ number(result.balance,2) }} 元</strong></div>
        <div>累计净回报率<strong>{{ number(result.roi,2) }} %</strong></div>
      </div>
      <div class="microgrid-table-scroll" tabindex="0" role="region" aria-label="逐年试算结果">
        <table class="microgrid-table">
          <thead><tr><th>年度</th><th>电量系数</th><th>价差收益 (元)</th><th>净现金流 (元)</th><th>累计净额 (元)</th></tr></thead>
          <tbody><tr v-for="row in result.rows" :key="row.year">
            <th scope="row">第 {{ row.year }} 年</th><td data-label="电量系数">{{ number(row.factor*100,2) }}%</td>
            <td data-label="价差收益 (元)">{{ number(row.revenue,2) }}</td><td data-label="净现金流 (元)">{{ number(row.flow,2) }}</td><td data-label="累计净额 (元)">{{ number(row.balance,2) }}</td>
          </tr></tbody>
        </table>
      </div>
    </template>
    <p class="microgrid-chart-meta">首年按日均价差收益 × 运行天数，次年起按电量逐年衰减。各年减固定成本，年内均摊，未计折现、税费及更换支出。</p>
  </section>
</template>

<style scoped>
.payback .microgrid-dispatch-form { display:grid; grid-template-columns:repeat(auto-fit,minmax(132px,1fr)); }
.payback :is(input,label) { min-width:0; width:100%; }
.payback :is(.microgrid-dispatch-form,.returns) > div { display:grid; gap:4px; min-width:0; font-size:12px; color:var(--theme-text-muted); }
.payback strong { font-size:16px; min-height:32px; line-height:1.8; color:var(--theme-text); overflow-wrap:anywhere; }
.payback .returns { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:8px; padding:8px 12px; }
.payback .microgrid-table-scroll { max-height:300px; }
.payback .microgrid-table { min-width:560px; font-variant-numeric:tabular-nums; }
.payback .microgrid-table :is(td,th:not(:first-child)) { text-align:right; }
@container storage (max-width:680px) {
  .payback .returns, .payback .microgrid-dispatch-form { grid-template-columns:repeat(2,minmax(0,1fr)); padding-inline:8px; }
  .payback .microgrid-table { min-width:0; }
  .payback thead { display:none; }
  .payback tr { display:grid; }
  .payback th { background:var(--theme-surface-muted); }
  .payback td { display:flex; align-items:baseline; justify-content:space-between; gap:6px; padding-block:3px; border:0; }
  .payback td::before { content:attr(data-label); color:var(--theme-text-muted); text-align:left; }
}
</style>
