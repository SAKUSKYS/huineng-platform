<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowUpRight, Play } from 'lucide-vue-next'
import CompareChart from './CompareChart.vue'
import { energyNumber, microgridTimeZone, microgridTotals, simulateDispatch, type MicrogridReading } from './microgridAnalysis'
import { recordDemoDispatch } from './microgridRecords'
import { renewablesDemoStep } from './renewablesDemo'
import { estimatedGridCosts } from './storageAnalytics'

const props = defineProps<{ readings: MicrogridReading[]; records?: boolean }>()
const strategy = ref<'peak' | 'local'>('peak')
const reserve = ref(25)
const target = ref(135)
const result = ref<{ preview: MicrogridReading[]; mode: string; target: number | null; reserve: number }>()
const generation = ref<{ mode: 'peak' | 'local'; reserve: number; target: number; peak: number; imported: number; savings: number }[]>()
const saved = ref('')
const actual = computed(() => props.readings.slice(Math.max(0, props.readings.length - 97)))
const latestWindow = computed(() => ({ start: actual.value[0]?.timestamp ?? 0, end: actual.value.at(-1)?.timestamp ?? 0 }))
const before = computed(() => microgridTotals(actual.value.slice(0, -1)))
const after = computed(() => result.value && microgridTotals(result.value.preview.slice(0, -1)))
const savings = computed(() => result.value ? estimatedGridCosts(result.value.preview.slice(0, -1)).savings : undefined)
const series = computed(() => !result.value ? [] : [
  { id: 'baseline-grid', name: '参考基线', color: 'var(--theme-chart-axis)', dash: '5 4',
    samples: actual.value.map(item => ({ time: item.timestamp, value: item.gridKw })) },
  { id: 'projected-grid', name: '策略推演', color: 'var(--theme-chart-primary)', dash: '',
    samples: result.value.preview.map(item => ({ time: item.timestamp, value: item.gridKw })) },
])

function simulate() {
  if (!actual.value.length || !Number.isInteger(reserve.value) || reserve.value < 0 || reserve.value > 90 ||
    (strategy.value === 'peak' && (!Number.isFinite(target.value) || target.value < 0 || target.value > 500))) return
  const limit = strategy.value === 'peak' ? target.value : 0
  result.value = { preview: simulateDispatch(actual.value, reserve.value, limit), reserve: reserve.value,
    mode: strategy.value === 'peak' ? '削峰限需' : '光伏就地消纳', target: strategy.value === 'peak' ? limit : null }
  saved.value = ''
}

function generate() {
  const options = [
    { mode: 'peak', reserve: 25, target: 135 }, { mode: 'peak', reserve: 35, target: 150 },
    { mode: 'local', reserve: 25, target: 0 },
  ] as const
  generation.value = options.map(option => {
    const preview = simulateDispatch(actual.value, option.reserve, option.target).slice(0, -1)
    const totals = microgridTotals(preview)
    return { ...option, peak: totals.peakImport, imported: totals.imported, savings: estimatedGridCosts(preview).savings }
  }).sort((a, b) => b.savings - a.savings)
}

function selectCandidate(candidate: NonNullable<typeof generation.value>[number]) {
  strategy.value = candidate.mode
  reserve.value = candidate.reserve
  target.value = candidate.target
  simulate()
}

function saveRecord() {
  if (!result.value || !after.value || savings.value === undefined) return
  try {
    recordDemoDispatch({ mode: result.value.mode, reserve: result.value.reserve, target: result.value.target,
      peakBefore: before.value.peakImport, peakAfter: after.value.peakImport,
      importBefore: before.value.imported, importAfter: after.value.imported, estimatedSavings: savings.value })
    saved.value = '已保存本地推演记录。'
  } catch { saved.value = '浏览器未能保存推演记录。' }
}
</script>

<template>
  <section class="business-surface microgrid-panel" aria-labelledby="dispatch-title">
    <header class="microgrid-panel-header"><h2 id="dispatch-title">控制策略推演</h2><span class="microgrid-source">本地演算</span></header>
    <template v-if="readings.length">
      <form class="microgrid-dispatch-form" @submit.prevent="simulate">
        <label>策略<select v-model="strategy"><option value="peak">削峰限需</option><option value="local">光伏就地消纳</option></select></label>
        <label>最低 SOC（%）<input v-model.number="reserve" type="number" min="0" max="90" step="1" required /></label>
        <label v-if="strategy === 'peak'">目标购电功率（kW）<input v-model.number="target" type="number" min="0" max="500" step="1" required /></label>
        <button type="submit" class="button primary"><Play :size="14" aria-hidden="true" />运行推演</button>
      </form>
      <p class="microgrid-chart-meta">近 24 小时测算 · 光伏余电优先充电 · 不下发设备</p>
      <template v-if="result && after">
        <p class="microgrid-chart-meta" role="status">{{ result.mode }} · 最低 SOC {{ result.reserve }}%
          <span v-if="result.target !== null">购电目标 {{ result.target }} kW</span>
          <span v-if="result.target !== null && after.peakImport > result.target">受储能约束，峰值未达到目标</span>
        </p>
        <dl class="microgrid-stat-line" aria-label="策略推演比较">
          <div><dt>购电峰值</dt><dd>{{ energyNumber(before.peakImport) }} → {{ energyNumber(after.peakImport) }} kW</dd></div>
          <div><dt>购电量</dt><dd>{{ energyNumber(before.imported) }} → {{ energyNumber(after.imported) }} kWh</dd></div>
          <div><dt>上网量</dt><dd>{{ energyNumber(before.exported) }} → {{ energyNumber(after.exported) }} kWh</dd></div>
          <div v-if="savings !== undefined"><dt>推演电费节省</dt><dd>{{ energyNumber(savings) }} 元</dd></div>
        </dl>
        <div class="microgrid-legend" aria-label="策略曲线图例">
          <span v-for="line in series" :key="line.id"><i :style="{ '--line-color': line.color }" />{{ line.name }}</span>
        </div>
        <CompareChart class="microgrid-plot" :series="series" :window="latestWindow" :hours="24" :time-zone="microgridTimeZone"
          :sample-interval="renewablesDemoStep" unit="kW" label="策略推演购电功率曲线" empty="暂无策略推演数据" />
        <div v-if="records" class="microgrid-action-row">
          <button type="button" class="button outline" :disabled="saved === '已保存本地推演记录。'" @click="saveRecord">保存本地记录</button>
          <span role="status">{{ saved }}</span>
        </div>
      </template>
      <div v-if="records" class="microgrid-engine">
        <header class="microgrid-panel-header">
          <h3>策略生成引擎</h3><button type="button" class="button outline" @click="generate">生成备选策略</button>
        </header>
        <div v-if="generation" class="microgrid-table-scroll" role="region" aria-label="备选策略" tabindex="0">
          <table class="microgrid-table">
            <thead><tr><th scope="col">候选策略</th><th scope="col">储能最低 SOC</th><th scope="col">预计购电峰值</th>
              <th scope="col">预计购电量</th><th scope="col">估算节省</th><th scope="col">操作</th></tr></thead>
            <tbody><tr v-for="candidate in generation" :key="candidate.mode + candidate.target">
              <th scope="row">{{ candidate.mode === 'peak' ? '削峰限需 · ' + candidate.target + ' kW' : '光伏就地消纳' }}</th>
              <td>{{ candidate.reserve }}%</td><td>{{ energyNumber(candidate.peak) }} kW</td>
              <td>{{ energyNumber(candidate.imported) }} kWh</td><td>{{ energyNumber(candidate.savings) }} 元</td>
              <td><button type="button" class="microgrid-link" @click="selectCandidate(candidate)">
                查看推演 <ArrowUpRight :size="13" aria-hidden="true" />
              </button></td>
            </tr></tbody>
          </table>
        </div>
      </div>
    </template>
    <p v-else class="microgrid-empty" role="status">缺少光伏、负荷或储能时序。</p>
  </section>
</template>
