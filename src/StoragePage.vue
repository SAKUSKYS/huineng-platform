<script setup lang="ts">
import { sourceBadge } from './readingEvidence'
import './business-page.css'
import './microgrid.css'
import './storage.css'
import { computed, ref, watch } from 'vue'
import { ArrowUpRight, BatteryCharging, Gauge, ShieldCheck, Thermometer, Zap } from 'lucide-vue-next'
import CompareChart from './CompareChart.vue'
import StorageAnalytics from './StorageAnalytics.vue'
import StorageHealthReview from './StorageHealthReview.vue'
import StorageStrategy from './StorageStrategy.vue'
import StorageSchedule from './StorageSchedule.vue'
import RenewableBoard from './RenewableBoard.vue'
import { currentStation, demoStation, stationName, liveStationName } from './projectProfile'
import { menuVisible } from './menuPreferences'
import { routeHref, updateRouteQuery, useMonitorQuery, type PageRoute } from './navigation'
import { canOpen, canReadHistory } from './permissions'
import { platformRouteRestriction } from './platformAuthorization'
import { pointNumber } from './pointDisplay'
import { session } from './session'
import { coverageText } from './energy'
import { queryStatistics } from './dataQuery'
import { siteDateTime, tariffKinds, validateTariffPlan } from './energyCalendar'
import { storageFeed } from './storageFeed'
import { socState, useStoragePreferences } from './storagePreferences'
import { midnight, number, spread, summarize } from './storageOperations'

const props = defineProps<{ analysis?: boolean; display?: boolean }>()
const query = useMonitorQuery('storage', 'storage-analysis')
const views = computed(() => props.analysis ? [['returns', '峰谷收益'], ['cycles', '循环分析'], ['strategy', '策略试算']] :
  [['overview', '运行总览'], ['health', '电池与变流器'], ['cycles', '循环分析'], ['strategy', '日内计划与试算']])
const tab = computed(() => props.display ? 'overview' : views.value.find(view => view[0] === query.value.get('tab'))?.[0] || views.value[0][0])
const select = (id: string) => updateRouteQuery({ tab: id === views.value[0][0] ? null : id })
const demo = computed(() => session.value?.mode === 'demo')
const site = computed(() => demo.value ? demoStation : currentStation)
const siteId = computed(() => !query.value.get('site') || query.value.get('site') === site.value ? site.value : undefined)
const hours = computed(() => props.display || query.value.get('hours') !== '168' ? 24 : 168)
const { gateway, link, points, simulation, now, period, traces, intervals, limit, error, pending, refresh } = storageFeed(siteId, hours)
const accessible = (page: PageRoute) => !props.display && canOpen(page) && menuVisible(page) && !platformRouteRestriction(page)
const { key: settingsKey, options, problem, busy: loadingSettings, selectedPrice: original } = useStoragePreferences()
const tariff = ref(original.value)
const prices = ref({ ...original.value.plan.rates })
const priceError = computed(() => validateTariffPlan({ ...original.value.plan, rates: prices.value }).error)
function applyPrices(reset = false) {
  if (reset) prices.value = { ...original.value.plan.rates }
  if (!priceError.value) tariff.value = reset ? original.value :
    { plan: { bands: original.value.plan.bands, rates: { ...prices.value } }, label: '临时试算电价' }
}
watch([settingsKey, original], () => applyPrices(true))
const settingsVersion = computed(() => JSON.stringify([settingsKey.value, options.value]))
const today = computed(() => summarize(intervals.value, { start: midnight(period.value.end), end: period.value.end }, tariff.value.plan))
const read = (key: string) => points.value.get(key)?.value
const format = (key: string) => read(key) == null ? '—' : pointNumber('ess1.' + key, read(key)!)
const power = computed(() => read('p'))
const soc = computed(() => read('soc'))
const windowState = computed(() => options.value && socState(soc.value, options.value))
const state = computed(() => power.value == null ? '无读数' : power.value < 0 ? '充电中' : power.value > 0 ? '放电中' : '待机')
const alarms = computed(() => [...points.value.values()].filter(point => point.quality === 'alarm'))
const spreads = computed(() => [
  { title: '单体压差', icon: Zap, key: 'v', diff: 'mV', unit: 'V', ...spread(points.value, 'v') },
  { title: '单体温差', icon: Thermometer, key: 't', diff: '℃', unit: '℃', ...spread(points.value, 't') },
])
const groups = [
  { title: '电池管理系统 · BMS', keys: ['soc', 'soh', 'vmin', 'vmax', 'tmin', 'tmax', 'insulation'] },
  { title: '变流器 · PCS', keys: ['s', 'temp', 'p', 'pdc', 'udc', 'idc', 'pf', 'f'] },
  { title: '交流侧', keys: ['u', 'i', 'ia', 'ib', 'ic', 'q', 'kva'] },
]
const labels: Record<string, string> = { s: '交流开关', p: '交流有功功率', pdc: '直流功率', temp: '变流器温度' }
const metric = ref<'power' | 'soc'>('power')
const schedule = ref(false)
if (props.display) watch(now, time => { if (!time) schedule.value = false })
const series = computed(() => metric.value === 'power' ?
  [{ id: 'batteryKw', name: '充放电功率', color: 'var(--theme-chart-primary)', dash: '', samples: traces.value.power }] :
  [{ id: 'soc', name: 'SOC', color: 'var(--theme-chart-2)', dash: '', samples: traces.value.soc }])
const hasTrend = computed(() => traces.value[metric.value].filter(row => row.value != null).length > 1)
const trendStats = computed(() => queryStatistics(traces.value[metric.value], { start: period.value.start, end: period.value.end + 1 }, limit.value))
const extremum = ref<'max' | 'min'>()
watch([metric, hours], () => { extremum.value = undefined })
const markers = computed(() => {
  const key = extremum.value
  const sample = key && trendStats.value[key]
  return sample ? [{ time: sample.time, label: key === 'max' ? '峰' : '谷' }] : []
})
const switchState = computed(() => read('s') == null ? '开关未上报' : read('s') ? '交流合闸' : '交流分闸')
</script>

<template>
  <main v-if="display && siteId" class="ess ess-wall" aria-label="储能值守屏">
    <RenewableBoard :points="gateway?.points" :source="gateway?.source || '等待储能网关上报'" :time="now"
      :status="state" :note="switchState + ' · 正放负充' + (options && windowState ? ' · 本机提示 ' + options.low + '–' + options.high + '% ' + windowState.label : '')"
      :summary="[
        ['今日充入',today.duration ? number(today.charge) : '—','kWh'],
        ['今日放出',today.duration ? number(today.discharge) : '—','kWh'],
        ['净放电量',today.duration ? number(today.discharge-today.charge) : '—','kWh'],
        ['有效时长',today.duration ? number(today.duration/3600000,2) : '—','h'],
        ['时长覆盖',coverageText(today.coverage),'']
      ]">
      <template #modes>
        <button type="button" :aria-pressed="!schedule && metric==='power'" @click="metric='power';schedule=false">功率</button>
        <button type="button" :aria-pressed="!schedule && metric==='soc'" @click="metric='soc';schedule=false">SOC</button>
        <button v-if="simulation && now" type="button" :aria-pressed="schedule" @click="schedule=true">日内计划</button>
      </template>
      <StorageSchedule v-if="schedule && simulation && now" :time="now" display />
      <p v-else-if="error" role="alert">储能历史读取失败 <button class="retry" @click="refresh">重试</button></p>
      <template v-else-if="hasTrend">
        <div class="legend"><span v-for="key in (['max','min'] as const)" :key="key">{{ key==='max'?'峰值':'谷值' }} {{ number(trendStats[key]?.value,2) }} {{ metric==='power'?'kW':'%' }}
          <time v-if="trendStats[key]">{{ siteDateTime(trendStats[key]!.time).slice(11) }}</time></span></div>
        <CompareChart :series="series" :hours="hours" :window="period" time-zone="Asia/Shanghai" :sample-interval="limit"
          :label="metric==='power'?'储能充放电功率曲线':'储能荷电状态曲线'" :unit="metric==='power'?'kW':'%'" empty="暂无储能运行数据" />
      </template>
      <p v-else>{{ !gateway ? '本站暂无储能专用遥测和历史数据。' : !canReadHistory() ? '当前账号没有历史读取权限。' : pending ? '读取储能历史…' : '暂无连续采样记录' }}</p>
    </RenewableBoard>
  </main>
  <main v-else class="business-page microgrid-page ess" :class="{ 'ess-wall': display }" aria-labelledby="storage-title">
    <header class="microgrid-heading">
      <h1 id="storage-title">{{ display ? '储能值守屏' : analysis ? '储能分析' : '储能监控' }}</h1>
      <div class="microgrid-context">
        <span v-if="display">{{ demo ? stationName : liveStationName }}</span>
        <span v-if="!gateway || sourceBadge(gateway.source)">{{ gateway?.source ?? '等待储能网关上报' }}</span>
        <span v-if="now">{{ siteDateTime(now, true).slice(5) }} 北京时间</span>
      </div>
    </header>
    <p v-if="!siteId" class="business-surface microgrid-empty">所选站点暂无可显示的储能数据。</p>
    <template v-else>
      <nav v-if="!display" class="business-surface microgrid-workspace-tabs" aria-label="储能视图">
        <button v-for="[id, name] in views" :key="id" type="button" :aria-pressed="id === tab" @click="select(id)">{{ name }}</button>
        <a v-if="accessible(analysis ? 'storage' : 'storage-analysis')" class="microgrid-link ess-action" :href="routeHref(analysis ? 'storage' : 'storage-analysis', { site: siteId })">
          {{ analysis ? '储能监控' : '收益分析' }} <ArrowUpRight :size="15" />
        </a>
      </nav>
      <p v-if="error" class="business-surface microgrid-empty" role="alert">储能历史读取失败 <button type="button" class="microgrid-link" @click="refresh">重试</button></p>
      <p v-if="!display && (problem || loadingSettings)" class="business-surface microgrid-empty ess-warning" role="status">
        {{ loadingSettings ? '读取测算参数…' : problem }}
      </p>
      <p v-if="alarms.length"  class="business-surface microgrid-empty ess-warning" role="alert">测点告警 · {{ alarms.map(p => p.name).join('、') }}</p>
      <details v-if="tab === 'returns' || tab === 'strategy'" class="business-surface ess-prices">
        <summary>{{ tariff.label }} · {{ tariffKinds.map(k => k + ' ' + tariff.plan.rates[k]).join('　') }} 元/kWh　调整电价</summary>
        <form class="microgrid-dispatch-form" @submit.prevent="applyPrices()">
          <label v-for="k in tariffKinds" :key="k">{{ k }}段单价 (元/kWh)
            <input type="number" v-model.number="prices[k]" min="0" step="any" required />
          </label>
          <button class="button primary" type="submit" :disabled="!!priceError">应用试算</button>
          <button class="microgrid-link" type="button" @click="applyPrices(true)">恢复原价</button>
        </form>
        <p v-if="priceError" class="microgrid-chart-meta ess-warning" role="alert">{{ priceError }}</p>
        <p v-else class="microgrid-chart-meta">仅本页生效 · 时段沿用{{ original.label }}</p>
      </details>
      <template v-if="tab === 'overview' || tab === 'health'">
        <section class="business-surface ess-hero" aria-label="储能指标">
          <article class="ess-soc">
            <div class="ess-pack" :class="{ 'ess-unavailable': soc == null }" aria-hidden="true">
              <i :style="{ height: (soc || 0) + '%' }"></i>
            </div>
            <div><span>荷电状态 SOC</span>
              <strong>{{ number(soc) }}<small>%</small></strong>
              <span>SOH {{ number(read('soh')) }} %</span>
              <span v-if="options && windowState" class="ess-window" :class="{ 'ess-warning': windowState.outside }">
                本机提示 · {{ options.low }}–{{ options.high }}% · {{ windowState.label }}
              </span>
            </div>
          </article>
          <article>
            <span><BatteryCharging />充放电功率</span>
            <strong>{{ power == null ? '—' : number(Math.abs(power)) }}<small>kW</small></strong>
            <span><b>{{ state }}</b> · {{ switchState }}</span>
          </article>
          <article>
            <span><Gauge />变流器 PCS</span>
            <strong>{{ format('temp') }}<small>℃</small></strong>
            <span>{{ format('udc') }} V · {{ format('idc') }} A</span>
          </article>
          <article>
            <span>今日充入 / 放出</span>
            <strong>{{ today.duration ? number(today.charge) + ' / ' + number(today.discharge) : '—' }}<small>kWh</small></strong>
            <span>时长覆盖 {{ coverageText(today.coverage) }}</span>
          </article>
        </section>
        <div v-if="tab === 'overview'" class="ess-grid">
          <section class="business-surface microgrid-panel">
            <header class="microgrid-panel-header">
              <h2>储能运行曲线</h2>
              <div class="microgrid-tools">
                <div class="business-segments" role="group" aria-label="储能曲线指标">
                  <button type="button" :aria-pressed="metric === 'power'" @click="metric = 'power'">功率</button>
                  <button type="button" :aria-pressed="metric === 'soc'" @click="metric = 'soc'">SOC</button>
                </div>
                <div v-if="!display" class="business-segments" role="group" aria-label="储能统计周期">
                  <button v-for="h in [24,168]" :key="h" type="button" :aria-pressed="hours === h" @click="updateRouteQuery({ hours: h })">{{ h === 24 ? '近 24 小时' : '近 7 天' }}</button>
                </div>
              </div>
            </header>
            <template v-if="hasTrend">
              <CompareChart class="microgrid-plot" :series="series" :hours="hours" :window="period" time-zone="Asia/Shanghai"
                :sample-interval="limit" :markers="markers" :label="metric === 'power' ? '储能充放电功率曲线' : '储能荷电状态曲线'"
                :unit="metric === 'power' ? 'kW' : '%'" empty="暂无储能运行数据" />
              <div v-if="!display" class="ess-caption ess-extrema" role="group" aria-label="储能趋势极值">
                <button v-for="key in (['max', 'min'] as const)" :key="key" type="button" class="microgrid-link"
                  :aria-pressed="extremum === key" @click="extremum = extremum === key ? undefined : key">
                  {{ key === 'max' ? '最高' : '最低' }} {{ number(trendStats[key]?.value, 2) }} {{ metric === 'power' ? 'kW' : '%' }}
                  <time v-if="trendStats[key]">{{ siteDateTime(trendStats[key]!.time).slice(5) }}</time>
                </button>
                <span v-if="metric === 'power'">正放负充</span>
              </div>
            </template>
            <p v-else class="microgrid-empty ess-wait">{{ !gateway ? '本站暂无储能专用遥测和历史数据。' : !canReadHistory() ? '当前账号没有历史读取权限。' : pending ? '读取储能历史…' : '暂无连续采样记录' }}</p>
          </section>
          <section class="business-surface microgrid-panel ess-safety" aria-label="储能电池实时参数">
            <header class="microgrid-panel-header"><h2>电池安全监测</h2>
              <button v-if="!display" class="microgrid-link" type="button" @click="select('health')">测点详情 <ArrowUpRight :size="14" /></button>
            </header>
            <div v-for="item in spreads" :key="item.key" class="ess-sensor">
              <span><component :is="item.icon" />{{ item.title }}</span>
              <strong>{{ number(item.value, item.key === 'v' ? 0 : 1) }}<small>{{ item.diff }}</small></strong>
              <small>{{ item.reason || format(item.key+'min') + ' – ' + format(item.key+'max') + ' ' + item.unit }}</small>
            </div>
            <div class="ess-sensor"><span><ShieldCheck />直流对地绝缘</span><strong>{{ format('insulation') }}<small>kΩ</small></strong></div>
          </section>
        </div>
        <StorageSchedule v-if="tab === 'overview' && simulation && now" :time="now" :display="display" @trial="select('strategy')" />
        <section v-if="tab === 'health' || display" class="ess-readings" aria-label="储能单元">
          <section v-for="group in groups" :key="group.title" class="business-surface microgrid-panel">
            <header class="microgrid-panel-header"><h2>{{ group.title }}</h2></header>
            <component v-for="key in group.keys" :key="key" :is="accessible('history') && key !== 's' ? 'a' : 'div'"
              :href="accessible('history') && key !== 's' ? routeHref('history',{point:'ess1.' + key}) : undefined"
              :data-gateway-point="'ess1.'+key" class="ess-line" :class="{ 'ess-warning': points.get(key)?.quality === 'alarm' }">
              <span>{{ labels[key] || points.get(key)?.name || 'ess1.' + key }}</span>
              <strong>{{ key === 's' ? switchState : format(key) }} {{ points.get(key)?.unit }}</strong>
            </component>
          </section>
        </section>
        <div v-if="!display" class="ess-links">
          <a v-if="accessible('asset-management')" class="microgrid-link" :href="routeHref('asset-management', { site: siteId, scenario: 'storage' })">储能资产台账 <ArrowUpRight :size="14" /></a>
          <a v-if="accessible('twin')" class="microgrid-link" :href="routeHref('twin', { zone: 'storage', point: 'ess1.soc' })">储能孪生 <ArrowUpRight :size="14" /></a>
        </div>
      </template>
      <StorageStrategy v-else-if="tab === 'strategy'" :key="settingsVersion" :options="options" :tariff="tariff" :simulation="simulation" :time="now" />
      <StorageAnalytics v-else :key="settingsVersion" :options="options" :cycles="tab === 'cycles'" :tariff="tariff" :period="period" :hours="hours" :intervals="intervals" :pending="pending" :simulation="simulation" />
      <StorageHealthReview v-if="!display && (tab === 'health' || tab === 'cycles') && canReadHistory()"
        :key="settingsKey" :hours="hours" :period="period" :link="link" :show-period="tab === 'health'" />
    </template>
  </main>
</template>
