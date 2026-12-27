<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import CompareChart from './CompareChart.vue'
import { customerRequest } from './customerAccess'
import { coverageText, type Span } from './energy'
import { siteDateTime } from './energyCalendar'
import type { Delivery } from './model'
import { updateRouteQuery } from './navigation'
import { number } from './storageOperations'
import { batteryReview, type BatteryArchive, type BatteryKey } from './storageReview'
import type { HistorySample } from './useMonitoringFeed'

const props = defineProps<{ hours: number; period: Span; link?: Delivery; showPeriod: boolean }>()
const metric = ref<'spread' | 'state'>('spread')
const threshold = ref<number | ''>('')
const validThreshold = computed(() => threshold.value !== '' && Number.isFinite(threshold.value) && threshold.value >= 0)
const data = shallowRef<BatteryArchive>({})
const retry = ref(0)
const pending = ref(false)
const channels = { tmin: '最低温度', tmax: '最高温度', soh: 'SOH' }
const keys = Object.keys(channels) as BatteryKey[]
const source = computed(() => props.link?.connected && props.period.end > 0
  ? [props.link.mode, props.link.gatewayId, props.hours].join('/') : '')
watch([source, () => Math.floor(props.period.end / 60000), retry], async ([id], last, cleanup) => {
  if (!id || last[0] !== id) data.value = {}
  pending.value = Boolean(id)
  if (!id) return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  const mode = props.link?.mode
  const archive: BatteryArchive = {}
  await Promise.all(keys.map(async key => {
    const point = 'ess1.' + key
    try {
      const rows = await customerRequest<{ point: string; unit: string; source?: string; samples: HistorySample[] }>(
        '/api/history?point=' + point + '&resolution=5m&hours=' + props.hours, { signal: controller.signal })
      if (rows.point !== point || (rows.source && rows.source !== mode) ||
          rows.unit !== (key === 'soh' ? '%' : '℃') || !Array.isArray(rows.samples)) return
      archive[key] = rows.samples
    } catch { /* Other channels may still have a usable history. */ }
  }))
  if (controller.signal.aborted) return
  data.value = archive
  pending.value = false
}, { immediate: true })
const missing = computed(() => keys.filter(k => !data.value[k]).map(k => channels[k]).join('、'))
const limit = computed(() => 300000 + (props.link?.staleMs ?? 0))
const result = computed(() => batteryReview(data.value, props.period, limit.value, threshold.value))
const selected = computed(() => result.value[metric.value])
const series = computed(() => [{ id: metric.value, name: metric.value === 'spread' ? '单体温差' : 'SOH',
  color: metric.value === 'spread' ? 'var(--theme-chart-primary)' : 'var(--theme-chart-2)', dash: '', samples: selected.value.samples }])
const stamp = (sample?: HistorySample) => sample ? siteDateTime(sample.time, true).slice(5) : '—'
</script>

<template>
  <section class="business-surface microgrid-panel battery-check" aria-label="温差与健康度复核">
    <header class="microgrid-panel-header">
      <h2>温差与健康度复核</h2>
      <div v-if="showPeriod" class="business-segments" role="group" aria-label="复核周期">
        <button v-for="h in [24,168]" :key="h" type="button" :aria-pressed="hours === h" @click="updateRouteQuery({hours:h})">{{ h === 24 ? '近 24 小时' : '近 7 天' }}</button>
      </div>
      <div class="business-segments" role="group" aria-label="电池复核指标">
        <button type="button" :aria-pressed="metric === 'spread'" @click="metric = 'spread'">单体温差</button>
        <button type="button" :aria-pressed="metric === 'state'" @click="metric = 'state'">SOH 变化</button>
      </div>
    </header>
    <p v-if="!source" class="microgrid-empty">暂无有效上报</p>
    <p v-else-if="pending && !selected.count" class="microgrid-empty">读取电池历史…</p>
    <template v-else>
      <p v-if="missing" class="microgrid-empty ess-warning" role="status">{{ missing }} 历史不可用
        <button class="microgrid-link" type="button" :disabled="pending" @click="retry++">重新读取</button>
      </p>
      <div v-if="metric === 'spread'" class="check-data">
        <div><span>最大温差</span><strong>{{ number(selected.peak?.value,2) }} ℃</strong><small>{{ stamp(selected.peak) }}</small></div>
        <label class="microgrid-dispatch-form">温差界限 (℃)
          <input type="number" v-model.number="threshold" placeholder="按设备要求" min="0" step="any" />
          <small v-if="threshold !== '' && !validThreshold" class="ess-warning">请输入非负值</small>
        </label>
        <div><span>越限样本</span><strong>{{ selected.count && validThreshold ? selected.over : '—' }}</strong>
          <small>同帧 {{ selected.count }} 组</small></div>
        <div><span>连续越限累计</span><strong>{{ validThreshold && selected.duration ? number(selected.above / 60000) : '—' }} 分钟</strong>
          <small>区间两端均超限</small></div>
      </div>
      <div v-else class="check-data">
        <div><span>首个 SOH</span><strong>{{ number(selected.first?.value,2) }} %</strong><small>{{ stamp(selected.first) }}</small></div>
        <div><span>末次 SOH</span><strong>{{ number(selected.last?.value,2) }} %</strong><small>{{ stamp(selected.last) }}</small></div>
        <div><span>区间衰减</span><strong>{{ number(result.loss,2) }} 个百分点</strong><small>首值减末值</small></div>
        <div><span>有效样本</span><strong>{{ selected.count }}</strong><small>SOH 0–100%</small></div>
      </div>
      <CompareChart v-if="selected.count > 1 && selected.duration" class="microgrid-plot" :series="series" :hours="hours"
        :window="period" time-zone="Asia/Shanghai" :sample-interval="limit" review :label="series[0].name + '历史'"
        :unit="metric === 'spread' ? '℃' : '%'" empty="缺少连续样本" />
      <p v-else class="microgrid-empty">缺少连续{{ metric === 'spread' ? '同帧温度' : '健康度' }}样本</p>
      <p class="microgrid-chart-meta">5 分钟采样 · 覆盖 {{ coverageText(selected.coverage) }} · 补传 {{ selected.replay }}
        <span v-if="metric === 'spread'">未配对 {{ result.unmatched }} · 极值倒置 {{ result.inverted }}</span>
        <span v-else>仅比较区间首末有效读数，负值表示回升。</span>
      </p>
    </template>
  </section>
</template>

<style scoped>
.check-data { display:grid; gap:12px; grid-template-columns:repeat(4,minmax(0,1fr)); padding:12px 16px; }
.check-data > * { display:grid; align-content:start; gap:4px; min-width:0; color:var(--theme-text-muted); font-size:12px; padding:0; }
.check-data small { font-size:12px; }
.check-data strong { color:var(--theme-text); font-size:17px; font-variant-numeric:tabular-nums; overflow-wrap:anywhere; }
.check-data input { max-width:100%; width:100%; min-width:0; }
@container storage (max-width:650px) { .check-data { grid-template-columns:repeat(2,minmax(0,1fr)); padding-inline:8px; } }
</style>
