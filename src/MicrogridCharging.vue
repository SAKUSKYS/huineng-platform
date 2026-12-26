<script setup lang="ts">
import { computed } from 'vue'
import { ArrowUpRight } from 'lucide-vue-next'
import CompareChart from './CompareChart.vue'
import { assetStatuses, type Asset } from './assetManagement'
import { energyNumber, energyTime, microgridTimeZone, type MicrogridReading } from './microgridAnalysis'
import { beijingDayStart, renewablesDemoStep } from './renewablesDemo'

const props = defineProps<{ current?: MicrogridReading; rows: MicrogridReading[]; assets: Asset[]
  window: { start: number; end: number }; hours: number; ledgerHref?: string; canRead: boolean; pending: boolean; error: string }>()
const ports = [
  { id: '01', start: 9, end: 14, kw: 7 }, { id: '02', start: 11, end: 16, kw: 11 },
  { id: '03', start: 16.5, end: 20, kw: 22 }, { id: '04', start: 12, end: 15, kw: 7 },
]

function chargerReading(timestamp: number) {
  const hour = (timestamp - beijingDayStart(timestamp)) / 3_600_000
  return ports.map(port => ({ ...port, active: hour >= port.start && hour < port.end,
    energy: Math.max(0, Math.min(port.end, hour) - port.start) * port.kw }))
}

const chargers = computed(() => props.current ? chargerReading(props.current.timestamp) : [])
const power = (time: number) => chargerReading(time).reduce((sum, port) => sum + (port.active ? port.kw : 0), 0)
const series = computed(() => [{ id: 'charging', name: '充电设施功率', color: 'var(--theme-chart-primary)', dash: '',
  samples: props.rows.map(item => ({ time: item.timestamp, value: power(item.timestamp) })) }])
const energy = computed(() => series.value[0].samples.slice(0, -1)
  .reduce((total, sample) => total + sample.value * renewablesDemoStep / 3_600_000, 0))
</script>

<template>
  <section class="business-surface microgrid-panel" aria-labelledby="microgrid-charging-title">
    <header class="microgrid-panel-header">
      <h2 id="microgrid-charging-title">充电桩监测</h2>
      <a v-if="ledgerHref" class="microgrid-link" :href="ledgerHref">查看充电资产台账 <ArrowUpRight :size="14" aria-hidden="true" /></a>
    </header>
    <template v-if="current">
      <dl class="microgrid-stat-line" aria-label="充电统计">
        <div><dt>样例充电端口</dt><dd>{{ chargers.filter(port => port.active).length }} / {{ chargers.length }} 个使用中</dd></div>
        <div><dt>充电功率</dt><dd>{{ energyNumber(power(current.timestamp)) }} kW</dd></div>
        <div><dt>{{ hours === 168 ? '近 7 天' : '近 24 小时' }}充电量</dt><dd>{{ energyNumber(energy) }} kWh</dd></div>
      </dl>
      <CompareChart class="microgrid-plot" :series="series" :hours="hours" :window="window" :time-zone="microgridTimeZone"
        :sample-interval="renewablesDemoStep" label="充电设施功率曲线" unit="kW" empty="暂无充电设施功率" zero-floor />
      <p class="microgrid-chart-meta">合成端口负荷已包含在园区负荷。端口状态截至 {{ energyTime(current.timestamp) }}（北京时间）。</p>
      <div class="microgrid-table-scroll" role="region" aria-label="充电端口" tabindex="0">
        <table class="microgrid-table">
          <thead><tr><th scope="col">端口</th><th scope="col">状态</th><th scope="col">充电功率</th><th scope="col">当日充电量</th></tr></thead>
          <tbody><tr v-for="port in chargers" :key="port.id">
            <th scope="row">车位 {{ port.id }}</th><td :class="{ 'microgrid-measured': port.active }">{{ port.active ? '充电中' : '空闲' }}</td>
            <td>{{ port.active ? port.kw : 0 }} kW</td><td>{{ energyNumber(port.energy) }} kWh</td>
          </tr></tbody>
        </table>
      </div>
    </template>
    <template v-else>
      <p class="microgrid-empty" role="status">本站暂无充电端口遥测。</p>
      <p v-if="pending" class="microgrid-empty" role="status">正在读取充电设施档案…</p>
      <p v-else-if="error" class="microgrid-empty" role="alert">{{ error }}</p>
      <p v-else-if="canRead && !assets.length" class="microgrid-empty">本站暂无充电设施档案。</p>
      <div v-if="assets.length" class="microgrid-table-scroll" role="region" aria-label="充电设施档案" tabindex="0">
        <table class="microgrid-table">
          <thead><tr><th scope="col">资产名称</th><th scope="col">资产编号</th><th scope="col">档案状态</th><th scope="col">遥测</th></tr></thead>
          <tbody><tr v-for="asset in assets" :key="asset.id">
            <th scope="row">{{ asset.name }}</th><td>{{ asset.code }}</td><td>{{ assetStatuses[asset.status] }}</td><td>未接入</td>
          </tr></tbody>
        </table>
      </div>
    </template>
  </section>
</template>
