<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { ArrowUpRight, Play } from 'lucide-vue-next'
import CompareChart from './CompareChart.vue'
import { coverageText, downloadReportCsv, HOUR } from './energy'
import { DAY, siteDateTime, tariffKinds } from './energyCalendar'
import { energyNumber, energyTime, microgridTimeZone, storagePowerLimit } from './microgridAnalysis'
import { modes, planProblem, runDispatch, type DispatchFrame, type DispatchInput, type DispatchResult } from './microgridDispatchPlan'
import { recordDemoDispatch } from './microgridRecords'
import { renewablesDemoBatteryEfficiency, renewablesDemoBatteryKwh, renewablesDemoStep } from './renewablesDemo'
import { demoExportRate } from './storageAnalytics'
import { useStoragePreferences } from './storagePreferences'
import type { HistorySample } from './useMonitoringFeed'

const props = defineProps<{ readings: DispatchFrame[]; account: string; source: string }>()
const { selectedPrice, options, busy, problem } = useStoragePreferences()
function defaults(): DispatchInput {
  const option = options.value
  const price = selectedPrice.value.plan
  return { mode:'peak', reserve: option?.low ?? 25, high: option?.high ?? 95, target:135,
    capacity: option?.capacity ?? renewablesDemoBatteryKwh, efficiency: option?.efficiency ?? renewablesDemoBatteryEfficiency * 100,
    charge:storagePowerLimit, discharge:storagePowerLimit, exportRate:demoExportRate,
    plan:{ bands:price.bands.map(b=>({...b})), rates:{...price.rates} } }
}
const draft = ref(defaults())
const snapshot = shallowRef<DispatchResult>()
const candidates = shallowRef<DispatchResult[]>([])
const saved = ref('')
const metric = ref<'grid'|'soc'>('grid')
const message = ref('')
const ready = computed(() => props.readings.length > 1)
const error = computed(() => planProblem(draft.value))
function reset() {
  snapshot.value = undefined
  candidates.value = []
  message.value = ''
  saved.value = ''
}
watch([options, selectedPrice], () => { draft.value = defaults() })
watch(draft, reset, { deep:true, flush:'sync' })
watch(ready, valid => { if (!valid) reset() }, { flush:'sync' })
function enter(result?: DispatchResult) {
  snapshot.value = result
  message.value = result ? '' : '缺少连续的光储与负荷记录'
  saved.value = ''
}
function generate(compare: boolean) {
  reset()
  if (!ready.value || busy.value || error.value) return
  const params = JSON.parse(JSON.stringify(draft.value)) as DispatchInput
  if (!compare) return enter(runDispatch(props.readings,params))
  const set = (Object.keys(modes) as DispatchInput['mode'][]).map(mode =>
    runDispatch(props.readings, { ...params, mode })).filter((result): result is DispatchResult => Boolean(result))
  candidates.value = set
  if (!set.length) enter()
}
const series = computed(() => {
  const rows = snapshot.value?.rows ?? []
  const soc = metric.value === 'soc'
  const baseline: HistorySample[] = [], projected: HistorySample[] = []
  for (const [i,r] of rows.entries()) {
    const prev = rows[i-1]
    if (prev && r.start !== prev.end) {
      const breakPoint = {time:(prev.end+r.start)/2,value:null}
      baseline.push(breakPoint)
      projected.push(breakPoint)
    }
    baseline.push({time:r.start,value:r.original,backfilled:r.backfilled})
    projected.push({time:r.start,value:soc ? r.initialSoc : r.projected})
    if (r.end !== rows[i+1]?.start) {
      baseline.push({time:r.end,value:r.original,backfilled:r.backfilled})
      projected.push({time:r.end,value:soc ? r.finalSoc : r.projected})
    }
  }
  return [...(soc ? [] : [{ id:'baseline-grid', name:'历史购电',color:'var(--theme-chart-axis)',dash:'5 4',samples:baseline }]),
    { id:soc?'projected-soc':'projected-grid',name:soc?'试算 SOC':'试算购电',color:'var(--theme-chart-primary)',dash:'',samples:projected }]
})
function saveRecord() {
  const r = snapshot.value
  if (!r || !props.account) return
  try {
    recordDemoDispatch(props.account,{ mode:modes[r.input.mode],reserve:r.input.reserve,
      target:r.input.mode === 'local' ? null : r.input.target, peakBefore:r.before.peak,peakAfter:r.after.peak,
      importBefore:r.before.imported,importAfter:r.after.imported,estimatedSavings:r.saved,end:r.window.end,coverage:r.duration/DAY })
    saved.value = '已保存本地推演记录。'
  } catch { saved.value = '浏览器未能保存推演记录。' }
}
function download() {
  const r = snapshot.value
  if (!r) return
  const input = r.input
  downloadReportCsv([['微网调度试算',modes[input.mode],'来源',props.source,'时长覆盖',coverageText(r.duration/DAY)],
    ['容量 kWh',input.capacity,'单向效率 %',input.efficiency,'充电上限 kW',input.charge,'放电上限 kW',input.discharge],
    ['最低 SOC %',input.reserve,'最高 SOC %',input.high,'购电目标 kW',input.mode==='local'?null:input.target,'上网电价',input.exportRate],
    ['计入有效时段，分段首帧 SOC 初始化，电费差未计期末存电及设备成本'],
    ['起点（北京）','终点（北京）','连续段','含补传','时段','购电单价','原并网 kW','试算并网 kW','储能 kW','初始 SOC %','结束 SOC %','约束触发','电费差额 元'],
    ...r.rows.map(row=>[siteDateTime(row.start,true),siteDateTime(row.end,true),row.segment,row.backfilled?'是':'否',row.kind,row.price,
      row.original,row.projected,row.battery,row.initialSoc,row.finalSoc,row.limited?'是':'否',row.saved])], '微网调度试算.csv')
}
</script>

<template>
  <section class="business-surface microgrid-panel dispatch" aria-labelledby="dispatch-title">
    <header class="microgrid-panel-header"><h2 id="dispatch-title">控制策略推演</h2>
      <span class="microgrid-source">近 24 小时 · 离线试算</span>
    </header>
    <template v-if="ready">
      <form @submit.prevent="generate(false)">
        <div class="microgrid-dispatch-form">
          <label>策略<select v-model="draft.mode"><option v-for="(name,key) in modes" :key="key" :value="key">{{ name }}</option></select></label>
          <label>最低 SOC（%）<input v-model.number="draft.reserve" type="number" min="0" max="100" step="any" required /></label>
          <label>最高 SOC（%）<input v-model.number="draft.high" type="number" min="0" max="100" step="any" required /></label>
          <label>目标购电功率（kW）<input v-model.number="draft.target" type="number" min="0" step="any" required /></label>
          <button type="submit" class="button primary" :disabled="busy || !!error"><Play :size="14" />运行推演</button>
          <button type="button" class="button outline" :disabled="busy || !!error" @click="generate(true)">生成备选策略</button>
        </div>
        <details>
          <summary>约束与电价 · {{ options ? '储能设置' : '参考参数' }} · {{ selectedPrice.label }}</summary>
          <div class="microgrid-dispatch-form">
            <label>额定容量 (kWh)<input type="number" v-model.number="draft.capacity" min="0" step="any" /></label>
            <label>单向效率 (%)<input type="number" v-model.number="draft.efficiency" min="0" max="100" step="any" /></label>
            <label>充电上限 (kW)<input type="number" v-model.number="draft.charge" min="0" step="any" /></label>
            <label>放电上限 (kW)<input type="number" v-model.number="draft.discharge" min="0" step="any" /></label>
            <label v-for="k in tariffKinds" :key="k">{{ k }} (元/kWh)<input type="number" min="0" v-model.number="draft.plan.rates[k]" step="any" /></label>
            <label>上网 (元/kWh)<input type="number" min="0" v-model.number="draft.exportRate" step="any" /></label>
            <button type="button" class="microgrid-link" @click="draft=defaults()">复原参数</button>
          </div>
          <p class="microgrid-chart-meta">北京时间 · {{ draft.plan.bands.map(b=>b.kind+' '+b.start+'–'+b.end).join('　') }}</p>
        </details>
      </form>
      <p v-if="error || message || problem" class="microgrid-chart-meta issue" role="alert">{{ error || message || problem }}</p>
      <p class="microgrid-chart-meta">{{ draft.mode === 'tariff' ? '谷段按购电余量充电，峰段优先抵扣负荷，其他时段限需。'
        : draft.mode === 'local' ? '优先吸收光伏余电，按净负荷放电。购电目标仅用于备选策略。' : '光伏余电充电，净负荷超目标时放电。' }}
        仅试算，不下发设备。</p>
      <div v-if="candidates.length" class="microgrid-table-scroll" role="region" aria-label="备选策略" tabindex="0">
        <table class="microgrid-table">
          <thead><tr><th>候选策略</th><th>购电峰值 (kW)</th><th>购电量 (kWh)</th><th>电费差 (元)</th><th>分段末存电差 (kWh)</th><th>操作</th></tr></thead>
          <tbody><tr v-for="r in candidates" :key="r.input.mode">
            <th scope="row">{{ modes[r.input.mode] }}</th><td>{{ energyNumber(r.after.peak) }}</td>
            <td>{{ energyNumber(r.after.imported) }}</td><td>{{ energyNumber(r.saved) }}</td><td>{{ energyNumber(r.endDifference) }}</td>
            <td><button type="button" class="microgrid-link" @click="enter(r)">查看推演 <ArrowUpRight :size="13" /></button></td>
          </tr></tbody>
        </table>
      </div>
      <template v-if="snapshot">
        <header class="microgrid-panel-header">
          <h3>{{ modes[snapshot.input.mode] }}</h3>
          <div class="microgrid-tools">
            <button type="button" class="microgrid-link" @click="download">导出调度明细</button>
            <button v-if="account" type="button" class="button outline" :disabled="saved === '已保存本地推演记录。'" @click="saveRecord">保存本地记录</button>
            <span v-if="saved" role="status">{{ saved }}</span>
          </div>
        </header>
        <p class="microgrid-chart-meta">截至 {{ siteDateTime(snapshot.window.end,true) }} · 覆盖 {{ coverageText(snapshot.duration/DAY) }} ·
          {{ snapshot.segments }} 个连续段 · 含补传 {{ snapshot.recovered }} 段采样区间</p>
        <dl class="microgrid-stat-line" aria-label="策略推演比较">
          <div><dt>购电峰值 (kW)</dt><dd>{{ energyNumber(snapshot.before.peak) }} → {{ energyNumber(snapshot.after.peak) }}</dd></div>
          <div><dt>购电量 (kWh)</dt><dd>{{ energyNumber(snapshot.before.imported) }} → {{ energyNumber(snapshot.after.imported) }}</dd></div>
          <div><dt>上网量 (kWh)</dt><dd>{{ energyNumber(snapshot.before.exported) }} → {{ energyNumber(snapshot.after.exported) }}</dd></div>
          <div v-if="snapshot.input.mode !== 'local'"><dt>超目标时长 (h)</dt><dd>{{ energyNumber(snapshot.before.over) }} → {{ energyNumber(snapshot.after.over) }}</dd></div>
          <div><dt>净电费 (元)</dt><dd>{{ energyNumber(snapshot.before.cost) }} → {{ energyNumber(snapshot.after.cost) }}</dd></div>
          <div><dt>电费差额 (元)</dt><dd>{{ energyNumber(snapshot.saved) }}</dd></div>
        </dl>
        <div class="microgrid-action-row">
          <div class="business-segments" role="group" aria-label="调度曲线">
            <button type="button" :aria-pressed="metric==='grid'" @click="metric='grid'">并网交换</button>
            <button type="button" :aria-pressed="metric==='soc'" @click="metric='soc'">储能 SOC</button>
          </div>
          <div class="microgrid-legend" aria-label="策略曲线图例">
            <span v-for="line in series" :key="line.id"><i :style="{ '--line-color': line.color }" />{{ line.name }}</span>
          </div>
        </div>
        <CompareChart class="microgrid-plot" :series="series" :window="snapshot.window" :hours="24" :time-zone="microgridTimeZone"
          :sample-interval="renewablesDemoStep" :unit="metric==='grid'?'kW':'%'" :label="metric==='grid'?'策略推演购电功率曲线':'策略推演储能 SOC 曲线'" empty="暂无策略推演数据" />
        <p class="microgrid-chart-meta">每段按首帧 SOC 起算 · 充入 {{ energyNumber(snapshot.charge) }} kWh · 放出 {{ energyNumber(snapshot.discharge) }} kWh ·
          分段末存电差 {{ energyNumber(snapshot.endDifference) }} kWh。电费差按历史减试算，未计存电差与设备成本。</p>
        <details>
          <summary>调度明细 · {{ snapshot.rows.length }} 条</summary>
          <div class="microgrid-table-scroll" tabindex="0" role="region" aria-label="调度分段明细">
            <table class="microgrid-table">
              <thead><tr><th>北京时间</th><th>时段</th><th>原并网 (kW)</th><th>试算并网 (kW)</th><th>储能 (kW)</th><th>末 SOC</th><th>电费差 (元)</th></tr></thead>
              <tbody><tr v-for="r in snapshot.rows" :key="r.start">
                <th>{{ energyTime(r.start) }}<small>{{ ((r.end-r.start)/HOUR*60).toFixed(1) }} 分钟{{ r.backfilled ? ' · 补传' : '' }}</small></th>
                <td>{{ r.kind }}{{ r.limited ? ' · 受限' : '' }}</td><td>{{ energyNumber(r.original) }}</td><td>{{ energyNumber(r.projected) }}</td>
                <td>{{ energyNumber(r.battery) }}</td><td>{{ r.finalSoc.toFixed(1) }}%</td><td>{{ r.saved.toFixed(2) }}</td>
              </tr></tbody>
            </table>
          </div>
        </details>
      </template>
    </template>
    <p v-else class="microgrid-empty" role="status">缺少连续的光伏、负荷或储能记录。</p>
  </section>
</template>

<style scoped>
.dispatch { container: dispatch / inline-size; }
.dispatch summary { color:var(--theme-link); cursor:pointer; font-size:13px; padding:8px 12px; }
.dispatch .microgrid-table { min-width:640px; font-variant-numeric:tabular-nums; }
.dispatch .microgrid-table-scroll { max-height:350px; }
.dispatch .microgrid-link { white-space:nowrap; }
.dispatch .issue { color:var(--theme-warning,var(--theme-text)); }
@container dispatch (max-width:640px) {
  .dispatch .microgrid-dispatch-form,.dispatch .microgrid-stat-line { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); }
  .dispatch .microgrid-dispatch-form :is(input,select,label,button) { min-width:0; width:100%; }
  .dispatch .microgrid-dispatch-form .button { padding-inline:2px; font-size:12px; }
}
</style>
