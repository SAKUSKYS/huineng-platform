<script setup lang="ts">
import { sourceBadge } from './readingEvidence'
import './solar-workspace.css'
import { computed } from 'vue'
import { ArrowLeft, ArrowRight, RotateCw } from 'lucide-vue-next'
import AssetSiteWeather from './AssetSiteWeather.vue'
import CompareChart from './CompareChart.vue'
import GatewayEnergyStrip, { gatewayReading, useGatewayDevice } from './GatewayEnergyStrip.vue'
import SolarSiteContext from './SolarSiteContext.vue'
import SolarPlant from './SolarPlant.vue'
import { isSolarProject } from './projectProfile'
import { assetStatuses } from './assetManagement'
import { demoWeatherLocation } from './demoWeather'
import { HOUR } from './energy'
import { energySamples } from './microgridAnalysis'
import { routeHref, updateRouteQuery } from './navigation'
import { canOpen } from './permissions'
import { beijingDayStart, demoInverterPower, renewablesDemoInverters,
  renewablesDemoRatedKw, renewablesDemoSiteId, renewablesDemoStep, type RenewablesDemoFrame } from './renewablesDemo'
import { demoSolarTotals, solarTime, solarTimezone, solarValue } from './solarEnergy'
import { useEnergyFrames } from './useEnergyFrames'
import { useSolarSite } from './useSolarSite'

defineProps<{ display?: boolean }>()
const panel = useSolarSite()
const { usePlant, delivery, plantView, inverters } = panel
const { site, query, demo, synthetic, pending, error, refresh, canRead, localAssets, devices, position } = panel
const modelSite = computed(() => demoWeatherLocation(site.value?.id ?? renewablesDemoSiteId, position.value))
const { current: frame, readings, standalone, source } = useEnergyFrames(synthetic, modelSite)
const chartRange = computed(() => {
  const start = beijingDayStart(frame.value?.timestamp ?? 0)
  return { start, end: start + HOUR * 24 }
})
const samples = computed(() => readings.value.filter(sample => sample.timestamp >= chartRange.value.start))

const catalog = computed(() => localAssets.value.filter(asset => asset.category === '光伏逆变器'))
const deviceNames = computed(() => new Map(devices.value.map(item => [item.id, item.name])))
const devicesDemo = computed(() => standalone.value && frame.value ? renewablesDemoInverters.map(item => ({ ...item,
  power: demoInverterPower(frame.value!, item.id), energy: demoSolarTotals(samples.value, item.id).generated,
})) : [])
const requested = computed(() => isSolarProject ? '' : query.value.get('inverter') ?? '')
const gateway = useGatewayDevice(computed(() => requested.value ? undefined : site.value?.id), 'pv1')
const measured = (key: string) => gateway.value?.points.get(key)?.value
const sourceLabel = computed(() => requested.value && !selectedDemo.value ? '设备档案'
  : synthetic.value && frame.value ? source.value : gateway.value?.source ?? (synthetic.value ? source.value : '光伏实测未接入'))
const selectedDemo = computed(() => devicesDemo.value.find(item => item.id === requested.value))
const selectedAsset = computed(() => catalog.value.find(item => item.id === requested.value))
const selectedName = computed(() => selectedDemo.value?.name ?? selectedAsset.value?.name)
const siteParams = computed(() => ({ site: site.value?.id, project: query.value.get('project') }))
const monitorHref = computed(() => routeHref('solar-monitoring', siteParams.value))
const analysisHref = computed(() => routeHref('solar-analysis', {
  ...siteParams.value, ...(!requested.value && plantView.value), inverter: selectedDemo.value?.id,
}))
const forecastHref = computed(() => routeHref('asset-management', { tab: 'map', site: site.value?.id, focus: 'solar' }))
const inverterHref = (inverter: string) => routeHref('solar-monitoring', { ...siteParams.value, inverter })
const totalEnergy = computed(() => samples.value.length > 1 ? demoSolarTotals(samples.value) : undefined)
const standby = computed(() => frame.value && frame.value.solarKw <= 0)
const powerQualityHref = routeHref('power-quality', { mode: 'site' })

const measures = [
  { id: 'power', name: '交流有功功率', unit: 'kW' },
  { id: 'dcVoltage', name: '直流电压', unit: 'V' },
  { id: 'dcCurrent', name: '直流电流', unit: 'A' },
  { id: 'acVoltage', name: '交流线电压', unit: 'V' },
  { id: 'acCurrent', name: '交流电流', unit: 'A' },
  { id: 'frequency', name: '电网频率', unit: 'Hz' },
  { id: 'temperature', name: '机内温度', unit: '°C' },
] as const
type Measure = (typeof measures)[number]['id']
const selectedMeasure = computed(() => measures.find(item => item.id === query.value.get('metric')) ?? measures[0])

function inverterParameters(sample: RenewablesDemoFrame, inverter: NonNullable<typeof selectedDemo.value>): Record<Measure, number> {
  const power = demoInverterPower(sample, inverter.id) ?? 0
  const utilization = power / inverter.ratedKw
  const radians = sample.timestamp / HOUR * .8
  const dcVoltage = power > 0 ? 685 + 71 * utilization : 0
  const acVoltage = 398 + 5 * Math.cos(radians)
  return { power, dcVoltage, dcCurrent: power > 0 ? power * 1000 / 0.978 / dcVoltage : 0,
    acVoltage, acCurrent: power * 1000 / (Math.sqrt(3) * acVoltage * .98), frequency: Math.round((50 + .023 * Math.sin(radians)) * 100) / 100,
    temperature: 25 + 26 * utilization + 2.1 * Math.sin(radians * .4) }
}

const currentParameters = computed(() => selectedDemo.value && frame.value ? inverterParameters(frame.value, selectedDemo.value) : undefined)
const gridParameters = computed(() => devicesDemo.value[0] && frame.value ? inverterParameters(frame.value, devicesDemo.value[0]) : undefined)
const series = computed(() => {
  const device = selectedDemo.value
  if (device) return [{ id: device.id + selectedMeasure.value.id, name: selectedMeasure.value.name, color: 'var(--theme-chart-primary)', dash: '',
    samples: samples.value.map(sample => ({ time: sample.timestamp, value: inverterParameters(sample, device)[selectedMeasure.value.id] })) }]
  return synthetic.value ? [{ id: 'solar', name: '光伏有功', color: 'var(--theme-chart-primary)', dash: '',
    samples: energySamples(samples.value, 'solarKw') }] : []
})
const bindingLabel = (deviceId: string | null) => deviceId ? deviceNames.value.get(deviceId) ?? '已绑定 · ' + deviceId : '未关联采集设备'
</script>

<template>
  <main class="business-page solar-workspace" :class="{ 'solar-display': display }"
    :aria-labelledby="display ? undefined : 'solar-monitor-title'" :aria-label="display ? site?.name : undefined">
    <header v-if="!display" class="solar-page-head">
      <div class="solar-title">
        <h1 id="solar-monitor-title">{{ selectedName || (requested ? '逆变器详情' : '光伏监控') }}</h1>
        <p v-if="site && (!usePlant || requested)">{{ site.name }}<span v-if="selectedDemo"> · {{ selectedDemo.code }} · {{ selectedDemo.area }}</span>
          <span v-else-if="selectedAsset"> · {{ selectedAsset.code }}</span></p>
      </div>
      <div class="solar-toolbar">
        <SolarSiteContext v-if="!requested && !isSolarProject" :panel="panel" />
        <a v-if="requested" :href="monitorHref" class="button outline"><ArrowLeft :size="15" aria-hidden="true" />光伏监控</a>
        <a v-if="site && canOpen('solar-analysis')" :href="analysisHref" class="button outline">发电分析<ArrowRight :size="15" aria-hidden="true" /></a>
      </div>
    </header>
    <p v-if="!site" class="solar-surface solar-stat-empty" role="status">当前范围没有该站点，请选择可访问的站点。</p>
    <SolarPlant v-else-if="usePlant && !requested" :key="delivery?.gatewayId" :site="site" :delivery="delivery" :devices="inverters"
      :view="plantView" :display="display" />
    <p v-else-if="requested && !selectedName" class="solar-surface solar-stat-empty" role="status">
      {{ pending ? '正在读取逆变器档案…' : error ? '逆变器档案暂时无法读取。' : !canRead ? '当前账号没有逆变器档案查看权限。' : '该站点没有此逆变器档案。' }}
      <button v-if="error" type="button" class="button outline" @click="refresh">重试</button>
    </p>
    <div v-else class="solar-content">
      <dl v-if="!requested" class="solar-metrics" aria-label="站点光伏指标">
        <div><dt>实时有功功率</dt><dd><strong>{{ solarValue(gateway ? measured('p') : frame?.solarKw) }}</strong><small>kW</small></dd></div>
        <div><dt>今日发电量</dt><dd><strong>{{ solarValue(totalEnergy?.generated) }}</strong><small>kWh</small></dd></div>
        <template v-if="gateway">
          <div><dt>直流功率</dt><dd><strong>{{ solarValue(measured('pdc')) }}</strong><small>kW</small></dd></div>
          <div><dt>交流电流</dt><dd><strong>{{ solarValue(measured('i')) }}</strong><small>A</small></dd></div>
        </template>
        <template v-else>
          <div><dt>交流额定功率</dt><dd><strong>{{ solarValue(standalone ? renewablesDemoRatedKw : null) }}</strong><small>kW</small></dd></div>
          <div><dt>逆变器运行 / 台数</dt><dd><strong>{{ standalone ? `${standby ? 0 : devicesDemo.length} / ${devicesDemo.length}` : '—' }}</strong></dd></div>
        </template>
      </dl>
      <dl v-else class="solar-metrics" aria-label="逆变器关键指标">
        <div><dt>实时有功功率</dt><dd><strong>{{ solarValue(currentParameters?.power) }}</strong><small>kW</small></dd></div>
        <div><dt>今日发电量</dt><dd><strong>{{ solarValue(selectedDemo?.energy) }}</strong><small>kWh</small></dd></div>
        <div><dt>交流额定功率</dt><dd><strong>{{ solarValue(selectedDemo?.ratedKw) }}</strong><small>kW</small></dd></div>
        <div><dt>设备状态</dt><dd><strong>{{ selectedDemo ? (standby ? '待机' : '运行') : '—' }}</strong></dd></div>
      </dl>

      <GatewayEnergyStrip v-if="gateway" :device="gateway" />
      <section class="solar-surface solar-plot" aria-labelledby="solar-live-chart-title">
        <header class="solar-card-head"><h2 id="solar-live-chart-title">{{ requested ? '逆变器运行趋势' : '今日发电功率' }}</h2>
          <div class="solar-toolbar">
            <label v-if="selectedDemo">运行参数<select :value="selectedMeasure.id" @change="updateRouteQuery({ metric: ($event.target as HTMLSelectElement).value })">
              <option v-for="item in measures" :key="item.id" :value="item.id">{{ item.name }}</option>
            </select></label>
            <span v-if="sourceBadge(sourceLabel) || (frame && !selectedAsset)" class="solar-source" :data-demo="synthetic">{{ [sourceBadge(sourceLabel), frame && !selectedAsset ? solarTime(frame.timestamp) + ' 北京时间' : ''].filter(Boolean).join(' · ') }}</span>
          </div>
        </header>
        <CompareChart v-if="frame && (!requested || selectedDemo)" :series="series" :hours="24" :unit="selectedDemo ? selectedMeasure.unit : 'kW'" :window="chartRange"
          :sample-interval="renewablesDemoStep" :time-zone="solarTimezone" :zero-floor="!selectedDemo || selectedMeasure.id === 'power'"
          :label="requested ? '逆变器运行趋势' : '今日发电功率'" empty="此时段暂无光伏样本" />
        <p v-else class="solar-stat-empty" role="status">{{ requested ? '暂无逆变器分项遥测。' : gateway ? '暂无光伏功率历史' : demo ? '本站暂无光伏采集记录。' : '本站尚未接入光伏实测数据。' }}</p>
      </section>

      <div v-if="!requested" class="solar-site-observations">
        <section class="solar-surface" aria-labelledby="solar-weather-title">
          <header class="solar-card-head"><h2 id="solar-weather-title">站点天气</h2>
            <a v-if="localAssets.length && canOpen('asset-management')" :href="forecastHref" class="button outline">太阳辐射预报<ArrowRight :size="15" aria-hidden="true" /></a>
          </header>
          <AssetSiteWeather v-if="canRead" :site-id="site.id" :demo="demo" :location-revision="position?.revision" />
          <p v-else class="solar-stat-empty" role="status">当前账号没有站点气象查看权限。</p>
        </section>
        <section class="solar-surface" aria-labelledby="solar-grid-title">
          <header class="solar-card-head"><h2 id="solar-grid-title">并网电能质量</h2>
            <a v-if="synthetic && canOpen('power-quality')" :href="powerQualityHref" class="button outline">站级电能质量<ArrowRight :size="15" aria-hidden="true" /></a>
          </header>
          <dl v-if="gateway" class="solar-field-table solar-grid-fields">
            <div><dt>交流线电压</dt><dd>{{ solarValue(measured('u'), 'V') }}</dd></div>
            <div><dt>电网频率</dt><dd>{{ gatewayReading(gateway, 'f') }} Hz</dd></div>
            <div><dt>功率因数</dt><dd>{{ gatewayReading(gateway, 'pf') }}</dd></div>
          </dl>
          <dl v-else-if="gridParameters" class="solar-field-table solar-grid-fields">
            <div><dt>交流线电压</dt><dd>{{ solarValue(gridParameters.acVoltage, 'V') }}</dd></div>
            <div><dt>电网频率</dt><dd>{{ gridParameters.frequency.toFixed(2) }} Hz</dd></div>
            <div><dt>功率因数</dt><dd>{{ standby ? '—' : '0.98' }}</dd></div>
          </dl>
          <p v-else class="solar-stat-empty" role="status">暂无光伏并网电能质量数据。</p>
        </section>
      </div>

      <section v-if="requested" class="solar-surface" aria-labelledby="solar-device-points-title">
        <header class="solar-card-head"><h2 id="solar-device-points-title">{{ selectedDemo ? '实时参数' : '设备档案' }}</h2></header>
        <dl v-if="selectedDemo && currentParameters" class="solar-field-table">
          <div v-for="measure in measures" :key="measure.id"><dt>{{ measure.name }}</dt><dd>{{ solarValue(currentParameters[measure.id], measure.unit) }}</dd></div>
          <div><dt>直流安装容量</dt><dd>{{ solarValue(selectedDemo.dcKwp, 'kWp') }}</dd></div>
        </dl>
        <dl v-else-if="selectedAsset" class="solar-field-table">
          <div><dt>档案状态</dt><dd>{{ assetStatuses[selectedAsset.status] }}</dd></div>
          <div><dt>采集设备</dt><dd>{{ bindingLabel(selectedAsset.deviceId) }}</dd></div>
          <div><dt>投运日期</dt><dd>{{ selectedAsset.commissionedOn || '—' }}</dd></div>
          <div><dt>责任人</dt><dd>{{ selectedAsset.owner || '—' }}</dd></div>
        </dl>
      </section>

      <section v-else class="solar-surface" aria-labelledby="solar-inverter-table-title">
        <header class="solar-card-head"><h2 id="solar-inverter-table-title">逆变器设备</h2>
          <button v-if="error" type="button" class="button outline" @click="refresh"><RotateCw :size="14" aria-hidden="true" />重试</button>
        </header>
        <div v-if="devicesDemo.length || catalog.length" class="solar-table-scroll" role="region" tabindex="0" aria-label="光伏逆变器设备表">
          <table class="solar-table">
            <thead><tr><th scope="col">设备</th><th scope="col">{{ standalone ? '安装区域' : '关联设备' }}</th><th scope="col">{{ standalone ? '运行状态' : '档案状态' }}</th>
              <th scope="col">实时有功功率</th><th scope="col">今日发电量</th></tr></thead>
            <tbody v-if="standalone">
              <tr v-for="inverter in devicesDemo" :key="inverter.id"><th scope="row"><a class="detail-link" :href="inverterHref(inverter.id)">{{ inverter.name }}</a><small>{{ inverter.code }}</small></th>
                <td>{{ inverter.area }}</td><td :class="standby ? 'solar-waiting' : 'solar-operating'">{{ standby ? '待机' : '运行' }}</td>
                <td>{{ solarValue(inverter.power, 'kW') }}</td><td>{{ solarValue(inverter.energy, 'kWh') }}</td></tr>
            </tbody>
            <tbody v-else>
              <tr v-for="asset in catalog" :key="asset.id"><th scope="row"><a class="detail-link" :href="inverterHref(asset.id)">{{ asset.name }}</a><small>{{ asset.code }}</small></th>
                <td>{{ bindingLabel(asset.deviceId) }}</td><td>{{ assetStatuses[asset.status] }}</td><td>—</td><td>—</td></tr>
            </tbody>
          </table>
        </div>
        <p v-else class="solar-stat-empty" :class="{ 'solar-stat-error': error }" role="status">
          {{ pending ? '正在读取逆变器档案…' : error || (!canRead ? '当前账号没有逆变器档案查看权限。' : '该站点暂无逆变器档案。') }}
        </p>
      </section>
    </div>
  </main>
</template>
