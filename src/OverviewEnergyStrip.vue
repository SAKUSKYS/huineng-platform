<script setup lang="ts">
import { sourceBadge } from './readingEvidence'
import './overview-energy-strip.css'
import { computed } from 'vue'
import OverviewEnergyTrend from './OverviewEnergyTrend.vue'
import { demoAssetDirectory } from './assetManagement'
import { demoWeatherLocation } from './demoWeather'
import { DAY } from './energyCalendar'
import { energyNumber, microgridTotals, storagePowerLimit } from './microgridAnalysis'
import { beijingDayStart, renewablesDemoRatedKw, renewablesDemoSiteId } from './renewablesDemo'
import { demoSolarTotals, solarTime, solarValue } from './solarEnergy'
import { useEnergyFrames } from './useEnergyFrames'

const props = defineProps<{ solar: boolean; storage: boolean; grid: boolean; refreshAt?: number }>()
const location = computed(() => demoWeatherLocation(renewablesDemoSiteId,
  demoAssetDirectory().positions.find(item => item.siteId === renewablesDemoSiteId)))
const { current: frame, readings: samples, source } = useEnergyFrames(computed(() => true), location)
const time = computed(() => frame.value?.timestamp ?? 0)
const dayStart = computed(() => beijingDayStart(time.value))
const trendStart = computed(() => time.value - DAY)
const today = computed(() => samples.value.filter(item => item.timestamp >= dayStart.value))
const energy = computed(() => today.value.length > 1 ? microgridTotals(today.value, true) : undefined)
const generated = computed(() => props.solar && energy.value ? demoSolarTotals(today.value).generated : undefined)
const solarPoints = computed(() => samples.value.map(frame => ({ timestamp: frame.timestamp, value: frame.solarKw, gapBefore: frame.gapBefore })))
const gridPoints = computed(() => samples.value.map(frame => ({ timestamp: frame.timestamp, value: frame.gridKw, gapBefore: frame.gapBefore })))
const panels = computed(() => Number(props.solar) + Number(props.storage) + Number(props.grid))
</script>

<template>
  <section class="run-paper run-energy-strip" aria-labelledby="run-energy-title">
    <header class="run-section-head">
      <div>
        <h2 id="run-energy-title">{{ solar || storage ? '光储运行' : '园区并网' }}</h2>
        <span class="run-energy-source">园区配电站<template v-if="sourceBadge(source)"> · {{ sourceBadge(source) }}</template><template v-if="frame"> · <time :datetime="new Date(time).toISOString()">{{ solarTime(time) }}</time> 北京时间</template></span>
      </div>
      <span v-if="frame && (solar || grid)" class="run-energy-source run-energy-window">近 24 小时 · {{ solarTime(trendStart) }} 至 {{ solarTime(time) }}</span>
    </header>
    <div v-if="frame" class="run-energy-panels" :data-panels="panels">
      <article v-if="solar" class="run-energy-panel" data-renewable-panel="solar">
        <div class="run-energy-measures">
          <div><span>光伏功率</span><strong data-renewable-value="solar">{{ solarValue(frame.solarKw) }} <small>kW</small></strong></div>
          <div><span>今日发电</span><strong data-renewable-value="generated">{{ solarValue(generated) }} <small>kWh</small></strong></div>
        </div>
        <OverviewEnergyTrend :samples="solarPoints" :start="trendStart" label="近 24 小时光伏功率曲线" type="solar" :ceiling="renewablesDemoRatedKw" />
      </article>
      <article v-if="storage" class="run-energy-panel run-energy-storage" data-renewable-panel="storage">
        <div class="run-energy-measures">
          <div><span>储能 SOC</span><strong data-renewable-value="soc">{{ energyNumber(frame.soc) }} <small>%</small></strong></div>
          <div><span>{{ frame.batteryKw < 0 ? '充电功率' : frame.batteryKw > 0 ? '放电功率' : '待机功率' }}</span>
            <strong data-renewable-value="battery">{{ energyNumber(Math.abs(frame.batteryKw)) }} <small>kW</small></strong></div>
        </div>
        <div class="run-energy-storage-bars">
          <div><span>荷电状态</span><meter class="run-energy-meter" min="0" max="100" :value="frame.soc" aria-label="储能荷电状态" /></div>
          <div><span>功率负载</span><meter class="run-energy-meter" min="0" :max="storagePowerLimit" :value="Math.abs(frame.batteryKw)"
            aria-label="储能功率占参考上限" /></div>
        </div>
        <p class="run-energy-footnote">今日充电 {{ solarValue(energy?.charge) }} · 放电 {{ solarValue(energy?.discharge) }} kWh</p>
      </article>
      <article v-if="grid" class="run-energy-panel" data-renewable-panel="grid">
        <div class="run-energy-measures">
          <div><span>{{ frame.gridKw > 0 ? '购电功率' : frame.gridKw < 0 ? '上网功率' : '并网功率' }}</span>
            <strong data-renewable-value="grid">{{ energyNumber(Math.abs(frame.gridKw)) }} <small>kW</small></strong></div>
          <div><span>今日购电 / 上网</span><strong>{{ solarValue(energy?.imported) }} / {{ solarValue(energy?.exported) }} <small>kWh</small></strong></div>
        </div>
        <OverviewEnergyTrend :samples="gridPoints" :start="trendStart" label="近 24 小时并网功率曲线，正购负上网" type="grid" />
      </article>
    </div>
  </section>
</template>
