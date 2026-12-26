<script setup lang="ts">
import './solar-workspace.css'
import { computed, ref, watch } from 'vue'
import { ArrowRight, Download } from 'lucide-vue-next'
import CompareChart from './CompareChart.vue'
import ReportPdfButton from './ReportPdfButton.vue'
import SolarSiteContext from './SolarSiteContext.vue'
import SolarPlant from './SolarPlant.vue'
import { useGatewayDevice } from './GatewayEnergyStrip.vue'
import { isSolarProject } from './projectProfile'
import SiteSolarForecast from './SiteSolarForecast.vue'
import SolarPerformancePanel from './SolarPerformancePanel.vue'
import SolarSchemePanel from './SolarSchemePanel.vue'
import { demoWeatherLocation } from './demoWeather'
import { downloadReportCsv, HOUR } from './energy'
import { DAY, siteDate, siteDateTime } from './energyCalendar'
import { routeHref, updateRouteQuery } from './navigation'
import { canOpen } from './permissions'
import { demoInverterPower, renewablesDemoFrame, renewablesDemoHistory, renewablesDemoInverters, renewablesDemoPlant,
  renewablesDemoSiteId, renewablesDemoStep } from './renewablesDemo'
import { demoSolarBuckets, demoSolarToday, solarPeriodStart, solarTimezone, solarValue, solarWindow, type SolarPeriod } from './solarEnergy'
import { percent, solarRatings } from './solarPerformance'
import { useSolarSite } from './useSolarSite'
import { defaultSolarOptions, useSolarOptions } from './solarSettings'

const panel = useSolarSite(false)
const { demo, site, query, synthetic, canRead, position } = panel
const { usePlant, delivery, plantView } = panel
const gateway = useGatewayDevice(computed(() => site.value?.id), 'pv1')
const modelSite = computed(() => demoWeatherLocation(site.value?.id ?? renewablesDemoSiteId, position.value))
const forecastSite = computed(() => site.value ? { id: site.value.id, name: site.value.name, latitude: position.value?.latitude,
  longitude: position.value?.longitude, coordinateSystem: position.value?.coordinateSystem } : undefined)
const periods = [{ id: 'day', label: '日' }, { id: 'month', label: '月' }, { id: 'year', label: '年' }] as const
const views = [{ id: 'power', label: '功率分析' }, { id: 'energy', label: '电量分析' }, { id: 'performance', label: '发电绩效' },
  { id: 'scheme', label: '方案测算' }, { id: 'revenue', label: '收益报表' }] as const
const period = computed(() => periods.find(item => item.id === query.value.get('period'))?.id ?? 'day')
const view = computed(() => views.find(item => item.id === query.value.get('view'))?.id ?? 'energy')
const historyEnd = computed(() => synthetic.value ? renewablesDemoFrame().timestamp : 0)
const today = siteDate(Date.now())
const maxDate = computed(() => periodDate(period.value, today))
const defaultDate = computed(() => period.value === 'day' && synthetic.value && !demoSolarToday(historyEnd.value, undefined, modelSite.value).generated ?
  siteDate(historyEnd.value - DAY) : maxDate.value)
const date = computed(() => {
  const selected = query.value.get('date') ?? ''
  return selected <= maxDate.value && solarPeriodStart(period.value, selected) !== null ? selected : defaultDate.value
})
const window = computed(() => solarWindow(period.value, date.value, historyEnd.value))
const inverter = computed(() => synthetic.value ? renewablesDemoInverters.find(item => item.id === query.value.get('inverter')) : undefined)
const rows = computed(() => synthetic.value && window.value ? demoSolarBuckets(period.value, window.value, inverter.value?.id, modelSite.value) : [])
const totals = computed(() => rows.value.reduce((sum, row) => ({ generated: sum.generated + row.generated, selfUsed: sum.selfUsed + row.selfUsed,
  exported: sum.exported + row.exported, peak: Math.max(sum.peak, row.peak) }), { generated: 0, selfUsed: 0, exported: 0, peak: 0 }))
const ratings = computed(() => solarRatings(inverter.value?.id))
const glance = computed(() => [
  { label: '发电量', value: totals.value.generated, unit: 'kWh' },
  { label: '自用电量', value: totals.value.selfUsed, unit: 'kWh' },
  { label: '上网电量', value: totals.value.exported, unit: 'kWh' },
  { label: '峰值有功功率', value: totals.value.peak, unit: 'kW' },
  { label: '单位装机发电', value: ratings.value ? totals.value.generated / ratings.value.installedKwp : null, unit: 'kWh/kWp' },
  { label: '光伏就地利用率', value: percent(totals.value.selfUsed, totals.value.generated), unit: '%' },
])
const slotLabel = computed(() => period.value === 'day' ? '小时' : period.value === 'month' ? '日期' : '月份')
const dateLabel = computed(() => period.value === 'day' ? '统计日期' : period.value === 'month' ? '统计月份' : '统计年份')
const powerPoints = computed(() => {
  if (!synthetic.value || !window.value) return []
  if (period.value !== 'day') return rows.value.map(row => ({ time: row.start, value: row.peak }))
  return renewablesDemoHistory(window.value, renewablesDemoStep, modelSite.value).map(sample => ({ time: sample.timestamp,
    value: inverter.value ? demoInverterPower(sample, inverter.value.id) : sample.solarKw }))
})
const powerChart = computed(() => [{ id: inverter.value?.id ?? 'solar-station', name: period.value === 'day' ? '有功功率' : '峰值功率',
  color: 'var(--theme-chart-primary)', dash: '', samples: powerPoints.value }])
const powerDuration = computed(() => window.value ? Math.max(1, (window.value.end - window.value.start) / HOUR) : 24)
const barTop = computed(() => {
  const maximum = Math.max(1, ...rows.value.map(row => row.generated))
  const factor = 10 ** Math.floor(Math.log10(maximum / 4))
  const tick = ([1, 2, 2.5, 5, 10].find(item => factor * item >= maximum / 4) ?? 10) * factor
  return tick * 4
})
const options = useSolarOptions()
const saved = computed(() => synthetic.value ? options.read().value : defaultSolarOptions())
const tariffs = ref<{ selfUsed: number | string; exported: number | string }>({ selfUsed: '', exported: '' })
watch(saved, value => { tariffs.value = { selfUsed: value.selfUsed, exported: value.exported } }, { immediate: true })
const acceptedPrice = (input: string | number) => String(input).trim() !== '' && Number.isFinite(Number(input)) && Number(input) >= 0
const selfUsedRevenue = computed(() => totals.value.selfUsed * Number(tariffs.value.selfUsed))
const exportRevenue = computed(() => totals.value.exported * Number(tariffs.value.exported))
const validTariffs = computed(() => acceptedPrice(tariffs.value.selfUsed) && acceptedPrice(tariffs.value.exported) &&
  Number.isFinite(selfUsedRevenue.value + exportRevenue.value))
const revenueReady = computed(() => rows.value.length > 0 && validTariffs.value)
const dataTitle = computed(() => view.value === 'revenue' ? '收益明细' : view.value === 'power' ? '峰值功率明细' : '发电量明细')

function periodDate(period: SolarPeriod, fullDate: string) {
  return fullDate.slice(0, period === 'day' ? 10 : period === 'month' ? 7 : 4)
}

function changePeriod(next: SolarPeriod) {
  if (!query.value.has('date')) { updateRouteQuery({ period: next, date: null }, { replace: false }); return }
  const start = solarPeriodStart(period.value, date.value)
  const anchor = start === null || date.value === maxDate.value ? today : siteDate(start)
  updateRouteQuery({ period: next, date: periodDate(next, anchor) }, { replace: false })
}

function changeDate(input: HTMLInputElement) {
  if (input.value <= maxDate.value && solarPeriodStart(period.value, input.value) !== null) {
    updateRouteQuery({ date: input.value }, { replace: false })
  } else input.value = date.value
}

function exportReport() {
  if (!rows.value.length || (view.value === 'revenue' && !revenueReady.value)) return
  const money = view.value === 'revenue'
  const power = view.value === 'power'
  const headers = ['站点', '逆变器', '数据来源', '起始时间（北京时间）', '截止时间（北京时间）']
  const values = power ? ['峰值功率(kW)'] : ['发电量(kWh)', '自用电量(kWh)', '上网电量(kWh)']
  const charges = money ? ['自用电价(元/kWh)', '上网电价(元/kWh)', '自用节省(元)', '上网收益(元)', '合计(元)'] : []
  downloadReportCsv([[...headers, ...values, ...charges], ...rows.value.map(row => {
    const readings = power ? [row.peak] : [row.generated, row.selfUsed, row.exported]
    const credits = money ? [Number(tariffs.value.selfUsed), Number(tariffs.value.exported), row.selfUsed * Number(tariffs.value.selfUsed),
      row.exported * Number(tariffs.value.exported), calculateRevenue(row.selfUsed, row.exported)] : []
    return [site.value?.name ?? '', inverter.value?.name ?? '全站', '演示仿真', siteDateTime(row.start), siteDateTime(row.end),
      ...[...readings, ...credits].map(value => Number(value.toFixed(3)))]
  })], `光伏${dataTitle.value}-${date.value}.csv`)
}

const calculateRevenue = (selfUsed: number, exported: number) => selfUsed * Number(tariffs.value.selfUsed) + exported * Number(tariffs.value.exported)
const pdfReport = computed(() => {
  const power = view.value === 'power', revenue = view.value === 'revenue'
  return {
    title: '光伏' + dataTitle.value,
    subtitle: [site.value?.name, inverter.value?.name ?? '全站', date.value, '演示仿真', '北京时间'].join('   /   '),
    filename: '光伏' + dataTitle.value + '-' + date.value,
    metrics: glance.value.slice(0, 4).map(item => ({ label: item.label + ' (' + item.unit + ')', value: solarValue(item.value) })),
    columns: ['统计时段', ...(power ? ['峰值功率 (kW)'] : ['发电量 (kWh)', '自用电量 (kWh)', '上网电量 (kWh)']),
      ...(revenue ? ['自用节省 (元)', '上网收益 (元)', '合计 (元)'] : [])],
    rows: rows.value.map(r => [siteDateTime(r.start) + '\n至 ' + siteDateTime(r.end),
      ...(power ? [r.peak] : [r.generated, r.selfUsed, r.exported]).map(n => solarValue(n)),
      ...(revenue ? [(r.selfUsed * Number(tariffs.value.selfUsed)).toFixed(2), (r.exported * Number(tariffs.value.exported)).toFixed(2),
        calculateRevenue(r.selfUsed, r.exported).toFixed(2)] : [])]),
    note: revenue ? '自用电价 ' + tariffs.value.selfUsed + ' 元/kWh，上网电价 ' + tariffs.value.exported + ' 元/kWh。演示估算仅供参考。'
      : '按所选电站和逆变器范围统计，首末时段按实际统计区间截取。',
  }
})
</script>

<template>
  <main class="business-page solar-workspace" aria-labelledby="solar-analysis-title">
    <header class="solar-page-head">
      <div class="solar-title"><h1 id="solar-analysis-title">光伏分析</h1>
        <p v-if="site && !usePlant">{{ site.name }}<span v-if="synthetic"> · 仿真数据 · 北京时间</span></p>
      </div>
      <div class="solar-toolbar"><SolarSiteContext v-if="!isSolarProject" :panel="panel" />
        <a v-if="site && canOpen('solar-monitoring')" :href="routeHref('solar-monitoring', { site: site.id, project: query.get('project'), ...plantView, inverter: inverter?.id })"
          class="button outline">光伏监控<ArrowRight :size="15" aria-hidden="true" /></a></div>
    </header>

    <p v-if="!site" class="solar-surface solar-stat-empty" role="status">当前范围没有该站点，请选择可访问的站点。</p>
    <SolarPlant v-else-if="usePlant" :key="delivery?.gatewayId" :site="site" :delivery="delivery" :gateway="gateway" :view="plantView" analysis />
    <div v-else class="solar-content">
      <section class="solar-surface" aria-label="光伏分析条件">
        <div class="solar-card-head solar-analysis-filters">
          <div class="business-segments" role="group" aria-label="分析视图">
            <button v-for="item in views" :key="item.id" type="button" :aria-pressed="view === item.id" @click="updateRouteQuery({ view: item.id }, { replace: false })">{{ item.label }}</button>
          </div>
          <div class="solar-toolbar">
            <div class="business-segments" role="group" aria-label="统计周期">
              <button v-for="item in periods" :key="item.id" type="button" :aria-pressed="period === item.id" @click="changePeriod(item.id)">{{ item.label }}</button>
            </div>
            <label>{{ dateLabel }}<input :key="period + date" :type="period === 'day' ? 'date' : period === 'month' ? 'month' : 'number'" :value="date"
              :min="period === 'year' ? '2000' : undefined" :max="maxDate" @change="changeDate($event.target as HTMLInputElement)" /></label>
            <label v-if="synthetic && view !== 'scheme'">逆变器<select :value="inverter?.id || ''" @change="updateRouteQuery({ inverter: ($event.target as HTMLSelectElement).value || null }, { replace: false })">
              <option value="">全站</option><option v-for="item in renewablesDemoInverters" :key="item.id" :value="item.id">{{ item.name }}</option>
            </select></label>
          </div>
        </div>
        <div v-if="synthetic && view === 'revenue'" class="solar-card-head solar-price-bar">
          <div class="solar-toolbar">
            <label>自用电价（元/kWh）<input v-model="tariffs.selfUsed" type="number" min="0" step="0.01" /></label>
            <label>上网电价（元/kWh）<input v-model="tariffs.exported" type="number" min="0" step="0.01" /></label>
          </div>
          <p v-if="validTariffs">按当前输入电价估算仿真期间收益。</p>
          <p v-else class="solar-stat-error" role="status">请为两项电价输入有效的非负数值。</p>
        </div>
      </section>

      <section v-if="synthetic && rows.length && (view === 'energy' || view === 'power') && window" class="solar-surface" aria-labelledby="solar-glance-title">
        <header class="solar-card-head solar-glance-head"><h2 id="solar-glance-title">本期发电</h2>
          <span class="solar-source">{{ inverter?.name ?? '全站' }} · 历史仿真 · 截至 {{ siteDateTime(window.end) }} 北京时间</span></header>
        <dl class="solar-metrics solar-glance" aria-label="发电统计指标">
          <div v-for="item in glance" :key="item.label"><dt>{{ item.label }}</dt><dd><strong>{{ solarValue(item.value) }}</strong><small>{{ item.unit }}</small></dd></div>
        </dl>
      </section>
      <SiteSolarForecast v-if="forecastSite && canRead && view !== 'performance' && view !== 'scheme'" :key="forecastSite.id"
        class="solar-surface" :site="forecastSite" :demo="demo" :plant="synthetic ? renewablesDemoPlant : undefined" expanded />

      <p v-if="!synthetic" class="solar-surface solar-stat-empty" role="status">{{ demo ? '此演示站没有光伏发电样本。' : '本站尚未接入光伏实测数据，暂无可用发电或收益记录。' }}</p>
      <p v-else-if="!rows.length" class="solar-surface solar-stat-empty" role="status">这个统计时段尚无光伏仿真样本。</p>
      <SolarPerformancePanel v-else-if="view === 'performance' && window" :period="period" :window="window" :location="modelSite" :site-name="site.name"
        :inverter-id="inverter?.id" :inverter-name="inverter?.name" />
      <SolarSchemePanel v-else-if="view === 'scheme' && window" :key="site.id" :period="period" :window="window" :location="modelSite" :site-name="site.name" :initial="saved.scheme" />
      <template v-else>
        <dl v-if="view === 'revenue'" class="solar-metrics" aria-label="仿真收益指标">
          <div><dt>估算合计收益</dt><dd><strong>{{ solarValue(revenueReady ? selfUsedRevenue + exportRevenue : null) }}</strong><small>元</small></dd></div>
          <div><dt>自用节省</dt><dd><strong>{{ solarValue(revenueReady ? selfUsedRevenue : null) }}</strong><small>元</small></dd></div>
          <div><dt>上网收益</dt><dd><strong>{{ solarValue(revenueReady ? exportRevenue : null) }}</strong><small>元</small></dd></div>
          <div><dt>累计发电量</dt><dd><strong>{{ solarValue(totals.generated) }}</strong><small>kWh</small></dd></div>
        </dl>

        <section v-if="view === 'power'" class="solar-surface solar-plot" aria-labelledby="solar-power-title">
          <header class="solar-card-head"><h2 id="solar-power-title">{{ period === 'day' ? '有功功率趋势' : period === 'month' ? '每日峰值功率' : '每月峰值功率' }}</h2>
            <span class="solar-source" data-demo="true">仿真 · 北京时间</span>
          </header>
          <CompareChart :series="powerChart" :hours="powerDuration" :window="window" :time-zone="solarTimezone"
            :sample-interval="period === 'day' ? renewablesDemoStep : period === 'month' ? 24 * HOUR : 31 * 24 * HOUR"
            label="光伏有功功率趋势" unit="kW" empty="此时段暂无光伏样本" zero-floor />
        </section>

        <section v-else-if="view === 'energy'" class="solar-surface" aria-labelledby="solar-energy-chart-title">
          <header class="solar-card-head"><h2 id="solar-energy-chart-title">发电量构成</h2>
            <span class="solar-source" data-demo="true">仿真 · 北京时间</span>
          </header>
          <div class="solar-chart-legend solar-energy-legend" aria-hidden="true">
            <span style="--solar-series-color: var(--theme-chart-primary)"><i></i>自用电量</span>
            <span style="--solar-series-color: var(--theme-chart-3)"><i></i>上网电量</span>
          </div>
          <div class="solar-energy-chart" role="img" :aria-label="`${date}，${inverter?.name || '全站'}发电量 ${solarValue(totals.generated, 'kWh')}；具体数值见发电量明细。`">
            <div class="solar-energy-axis" aria-hidden="true"><span>kWh</span><span v-for="fraction in [1, .75, .5, .25, 0]" :key="fraction">{{ solarValue(barTop * fraction) }}</span></div>
            <div class="solar-energy-columns" :style="{ '--solar-row-count': rows.length }" aria-hidden="true">
              <div v-for="(row, index) in rows" :key="row.start" class="solar-energy-column"
                :title="`${row.label} · 自用 ${solarValue(row.selfUsed, 'kWh')} · 上网 ${solarValue(row.exported, 'kWh')}`">
                <div class="solar-energy-stack"><i class="solar-energy-export" :style="{ height: `${row.exported / barTop * 100}%` }" /><i class="solar-energy-own" :style="{ height: `${row.selfUsed / barTop * 100}%` }" /></div>
                <span v-if="rows.length <= 10 || index % (rows.length <= 12 ? 2 : 4) === 0">{{ row.label }}</span>
              </div>
            </div>
          </div>
        </section>

        <section class="solar-surface" aria-labelledby="solar-analysis-data-title">
          <header class="solar-card-head"><h2 id="solar-analysis-data-title">{{ dataTitle }}</h2>
            <div class="solar-toolbar">
            <ReportPdfButton :report="pdfReport" :disabled="view === 'revenue' && !revenueReady" />
            <button type="button" class="button outline" :disabled="view === 'revenue' && !revenueReady" @click="exportReport"><Download :size="15" aria-hidden="true" />导出 CSV</button>
            </div>
          </header>
          <div class="solar-table-scroll solar-analysis-scroll" role="region" tabindex="0" :aria-label="dataTitle">
            <table class="solar-table">
              <thead><tr><th scope="col">{{ slotLabel }}</th>
                <th v-if="view === 'power'" scope="col">峰值功率（kW）</th>
                <template v-else><th scope="col">发电量（kWh）</th><th scope="col">自用电量（kWh）</th><th scope="col">上网电量（kWh）</th></template>
                <template v-if="view === 'revenue'"><th scope="col">自用节省（元）</th><th scope="col">上网收益（元）</th><th scope="col">合计（元）</th></template>
              </tr></thead>
              <tbody><tr v-for="row in rows" :key="row.start"><th scope="row">{{ row.label }}</th>
                <td v-if="view === 'power'">{{ solarValue(row.peak) }}</td>
                <template v-else><td>{{ solarValue(row.generated) }}</td><td>{{ solarValue(row.selfUsed) }}</td><td>{{ solarValue(row.exported) }}</td></template>
                <template v-if="view === 'revenue'"><td>{{ solarValue(revenueReady ? row.selfUsed * Number(tariffs.selfUsed) : null) }}</td>
                  <td>{{ solarValue(revenueReady ? row.exported * Number(tariffs.exported) : null) }}</td><td>{{ solarValue(revenueReady ? calculateRevenue(row.selfUsed, row.exported) : null) }}</td></template>
              </tr></tbody>
            </table>
          </div>
        </section>
      </template>
    </div>
  </main>
</template>

<style scoped>
.solar-analysis-filters { justify-content: space-between; }
.solar-analysis-filters > .business-segments { flex-wrap: wrap; }
.solar-glance-head { min-height: 34px; }
.solar-workspace .solar-glance { grid-template-columns: repeat(6, minmax(0, 1fr)); border: 0; }
.solar-workspace .solar-glance > div { padding: 7px 10px; }
.solar-workspace .solar-glance strong { font-size: clamp(19px, 2.1vw, 25px); }
@media (max-width: 800px) { .solar-workspace .solar-glance { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (max-width: 480px) {
  .solar-workspace .solar-glance { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .solar-workspace .solar-glance dt { font-size: 12px; }
  .solar-workspace .solar-glance > div { padding: 8px; }
  .solar-analysis-filters > .business-segments { width: 100%; }
  .solar-analysis-filters > .business-segments button { flex: 1 0 28%; }
}
.solar-analysis-filters:last-child, .solar-price-bar:last-child { border-bottom: 0; }
.solar-price-bar input { width: 82px; }
.solar-card-head .solar-stat-error { color: var(--theme-danger); }
.solar-analysis-scroll { max-height: 370px; }
.solar-analysis-scroll thead { position: sticky; z-index: 1; top: 0; }
.solar-energy-chart { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 6px; height: 212px; padding: 5px 12px 8px; color: var(--theme-text-muted); font-size: 11px; }
.solar-energy-axis { display: flex; flex-direction: column; align-items: end; justify-content: space-between; gap: 2px; padding-bottom: 18px; }
.solar-energy-columns { position: relative; display: grid; grid-template-columns: repeat(var(--solar-row-count), minmax(0, 1fr)); gap: clamp(1px, .36vw, 7px); padding-top: 17px; }
.solar-energy-columns::before { content: ''; position: absolute; inset: 17px 0; pointer-events: none; border-bottom: 1px solid var(--theme-chart-grid);
  background-image: repeating-linear-gradient(to bottom, var(--theme-chart-grid) 0, var(--theme-chart-grid) 1px, transparent 1px, transparent 25%); }
.solar-energy-column { position: relative; display: grid; grid-template: minmax(0, 1fr) 17px / minmax(0, 1fr); min-width: 0; text-align: center; }
.solar-energy-column span { justify-self: center; align-self: end; white-space: nowrap; }
.solar-energy-stack { display: flex; flex-direction: column; justify-content: end; width: min(100%, 50px); height: 100%; justify-self: center; }
.solar-energy-stack i { display: block; }
.solar-energy-own { background: var(--theme-chart-primary); }
.solar-energy-export { background: var(--theme-chart-3); }
@media (max-width: 600px) {
  .solar-energy-chart { height: 196px; padding-inline: 8px; }
}
</style>
