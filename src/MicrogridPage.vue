<script setup lang="ts">
import { sourceBadge } from './readingEvidence'
import './business-page.css'
import './microgrid.css'
import { computed, ref } from 'vue'
import { ArrowUpRight, BatteryCharging, Download, PlugZap, Sun } from 'lucide-vue-next'
import AssetSiteWeather from './AssetSiteWeather.vue'
import CompareChart from './CompareChart.vue'
import ReportPdfButton from './ReportPdfButton.vue'
import MicrogridCharging from './MicrogridCharging.vue'
import MicrogridDispatch from './MicrogridDispatch.vue'
import MicrogridEnergyFlow from './MicrogridEnergyFlow.vue'
import OpsDialog from './OpsDialog.vue'
import { assetScenario, assetScenarios, assetStatuses } from './assetManagement'
import { queryStatistics } from './dataQuery'
import { coverageText, downloadReportCsv, HOUR } from './energy'
import { energyNumber, energyTime, microgridSeries, microgridTimeZone, microgridTotals } from './microgridAnalysis'
import { demoDispatchRecords } from './microgridRecords'
import { routeHref, updateRouteQuery, useMonitorQuery } from './navigation'
import { canOpen } from './permissions'
import { renewablesDemoHistory, renewablesDemoStep } from './renewablesDemo'
import { estimatedGridCosts } from './storageAnalytics'
import { microgridPeriods, useMicrogridWorkspace } from './useMicrogridWorkspace'

const props = defineProps<{ analysis?: boolean }>()
const query = useMonitorQuery('microgrid', 'microgrid-analysis')
const monitorViews = [{ id: 'overview', label: '微网看板' }, { id: 'charging', label: '充电桩监测' }, { id: 'nodes', label: '微网节点' },
  { id: 'strategy', label: '控制策略' }, { id: 'records', label: '策略记录' }] as const
const analysisViews = [{ id: 'power', label: '功率分析' }, { id: 'energy', label: '电量分析' }, { id: 'returns', label: '收益报表' },
  { id: 'report', label: '分析报告' }, { id: 'strategy', label: '策略推演' }] as const
const views = computed(() => props.analysis ? analysisViews : monitorViews)
const tab = computed(() => views.value.find(view => view.id === query.value.get('tab'))?.id ?? views.value[0].id)
const { demo, hours, setHours, siteAvailable, siteId, siteName, current, window, readings, totals, siteAssets, devices,
  positions, canRead, pending, error, refresh, weatherLocation, standalone, source, account } =
  useMicrogridWorkspace()
const positionRevision = computed(() => positions.value.find(position => position.siteId === siteId.value)?.revision)
const charging = computed(() => siteAssets.value.filter(asset => assetScenario(asset.category) === 'charging'))
const selectedNode = ref<string>()
const node = computed(() => siteAssets.value.find(asset => asset.id === selectedNode.value))
const chargingHref = computed(() => canRead.value ? routeHref('asset-management', { site: siteId.value, scenario: 'charging' }) : undefined)
const records = computed(() => account.value ? demoDispatchRecords(account.value) : [])
const powerKeys = ['solarKw', 'loadKw', 'batteryKw', 'gridKw'] as const
const hidden = ref<string[]>([])
const series = computed(() => microgridSeries(readings.value, [...powerKeys]))
const visible = computed(() => series.value.filter(line => !hidden.value.includes(line.id)))
const time = computed(() => current.value?.timestamp)
const readingPeriod = computed(() => time.value === undefined ? '' : energyTime(window.value.start) + ' 至 ' + energyTime(window.value.end))

function toggleSeries(id: string) {
  hidden.value = hidden.value.includes(id) ? hidden.value.filter(key => key !== id) : [...hidden.value, id]
}

function valueSince(start: number, end: number) {
  return estimatedGridCosts(renewablesDemoHistory({ start, end }, renewablesDemoStep, weatherLocation.value).slice(0, -1)).savings
}

const lifetime = computed(() => {
  const end = time.value
  if (!standalone.value || tab.value !== 'overview' || end === undefined) return
  const offset = 8 * 3_600_000
  const beijing = new Date(end + offset)
  const year = Date.UTC(beijing.getUTCFullYear(), 0, 1) - offset
  const month = Date.UTC(beijing.getUTCFullYear(), beijing.getUTCMonth(), 1) - offset
  const start = Date.UTC(beijing.getUTCFullYear() - 1, 0, 1) - offset
  return { month: valueSince(month, end), year: valueSince(year, end), total: valueSince(start, end),
    since: beijing.getUTCFullYear() - 1 + ' 年 01 月 01 日' }
})
const archiveSource = computed(() => standalone.value ? '本地测算' : source.value)
const periodName = computed(() => hours.value === 24 ? '近 24 小时' : '近 7 天')
const coverage = computed(() => coverageText((totals.value?.duration ?? 0) / (hours.value * HOUR)))
const reportRows = computed(() => {
  const count = hours.value === 24 ? 6 : 7
  const width = hours.value * HOUR / count
  return Array.from({ length: count }, (_, index) => {
    const start = window.value.start + index * width
    const span = { start, end: start + width }
    const label = energyTime(start) + ' 至 ' + energyTime(span.end)
    const result = microgridTotals(readings.value, true, span)
    return { label, coverage: coverageText(result.duration / width), ...result, ...estimatedGridCosts(readings.value, span) }
  })
})
const costs = computed(() => estimatedGridCosts(readings.value, window.value))
const reportColumns = ['光伏发电 (kWh)', '用电 (kWh)', '充电 (kWh)', '放电 (kWh)', '购电 (kWh)',
  '上网 (kWh)', '购电峰值 (kW)', '储能节省 (元)']
const reportValues = computed(() => reportRows.value.map(row => ({
  label: row.label, coverage: row.coverage,
  values: [row.solar, row.load, row.charge, row.discharge, row.imported, row.exported, row.peakImport, row.savings]
    .map(value => row.duration ? value : null),
})))
const pdfReport = computed(() => ({
  title: '微网分析报告',
  subtitle: [siteName.value, archiveSource.value, readingPeriod.value, '北京时间'].join('   /   '),
  columns: ['统计时段', '覆盖率', ...reportColumns],
  rows: reportValues.value.map(row => [row.label.replace(' 至 ', '\n至 '), row.coverage, ...row.values.map(n => n?.toFixed(2) ?? '—')]),
  note: '仅计有效采样时段。节省按默认分时电价估算，购电 0.36 / 0.74 / 1.16 元/kWh，上网 0.32 元/kWh。',
}))
const powerStats = computed(() => visible.value.map(line => ({
  ...line, ...queryStatistics(line.samples, { start: window.value.start, end: window.value.end + 1 }, renewablesDemoStep),
})))
const marker = ref<{time:number;label:string}>()
const money = (value: number) => value.toFixed(2)

function exportReport() {
  if (!totals.value) return
  downloadReportCsv([
    ['站点', '来源', '北京时间', '覆盖率', ...reportColumns, '估算电价'],
    ...reportValues.value.map(row => [siteName.value, archiveSource.value, row.label, row.coverage,
      ...row.values, '购电 0.36/0.74/1.16，上网 0.32 元/kWh']),
  ], '微网分析报告-' + archiveSource.value + '.csv')
}
</script>

<template>
  <main class="business-page microgrid-page" aria-labelledby="microgrid-title">
    <header class="microgrid-heading">
      <h1 id="microgrid-title">{{ analysis ? '微网分析' : '微电网' }}</h1>
      <div v-if="siteAvailable && sourceBadge(source)" class="microgrid-context"><span class="microgrid-source">{{ sourceBadge(source) }}</span></div>
    </header>

    <p v-if="!siteAvailable" class="business-surface microgrid-empty" role="status">所选站点暂无可显示的微网数据。</p>
    <template v-else>
    <div class="business-surface microgrid-workspace-tabs" role="group" aria-label="微网视图">
      <button v-for="view in views" :key="view.id" type="button" :aria-pressed="view.id === tab"
        @click="updateRouteQuery({ tab: view.id === views[0].id ? null : view.id })">{{ view.label }}</button>
      <a v-if="canOpen(analysis ? 'microgrid' : 'microgrid-analysis')" class="microgrid-link mg-switch"
        :href="routeHref(analysis ? 'microgrid' : 'microgrid-analysis', { hours, site: siteId })">
        {{ analysis ? '微网看板' : '微网分析' }}<ArrowUpRight :size="14" />
      </a>
    </div>

    <template v-if="tab === 'overview'">
      <section v-if="current" class="microgrid-metrics" aria-label="微网运行指标">
        <article class="business-surface microgrid-metric"><span><Sun :size="15" aria-hidden="true" />光伏功率</span>
          <strong>{{ energyNumber(current.solarKw) }}<small>kW</small></strong><span>{{ totals ? periodName + '发电 ' + energyNumber(totals.solar) + ' kWh' : '' }}</span></article>
        <article class="business-surface microgrid-metric"><span><PlugZap :size="15" aria-hidden="true" />园区负荷</span>
          <strong>{{ energyNumber(current.loadKw) }}<small>kW</small></strong><span>{{ totals ? periodName + '用电 ' + energyNumber(totals.load) + ' kWh' : '' }}</span></article>
        <article class="business-surface microgrid-metric"><span><BatteryCharging :size="15" aria-hidden="true" />储能 SOC</span>
          <strong>{{ energyNumber(current.soc) }}<small>%</small></strong>
          <span :class="{ 'microgrid-measured': current.batteryKw }">{{ current.batteryKw < 0 ? '充电中' : current.batteryKw > 0 ? '放电中' : '待机' }}</span></article>
        <article class="business-surface microgrid-metric"><span>并网交换功率</span>
          <strong>{{ energyNumber(Math.abs(current.gridKw)) }}<small>kW</small></strong>
          <span>{{ current.gridKw < 0 ? '上网' : current.gridKw > 0 ? '购电' : '无交换' }}</span></article>
      </section>
      <div class="microgrid-split">
        <section class="business-surface microgrid-panel" aria-labelledby="microgrid-flow-title">
          <header class="microgrid-panel-header">
            <h2 id="microgrid-flow-title">微网能量流</h2><span v-if="current" class="microgrid-source">{{ energyTime(current.timestamp) }} 北京时间</span>
          </header>
          <MicrogridEnergyFlow v-if="current" :frame="current" />
          <p v-else class="microgrid-empty" role="status">暂无微网功率读数。</p>
        </section>
        <div class="microgrid-page">
          <section class="business-surface microgrid-panel" aria-labelledby="microgrid-site-title">
            <header class="microgrid-panel-header"><h2 id="microgrid-site-title">站点环境与并网</h2></header>
            <AssetSiteWeather v-if="canRead" :site-id="siteId" :location-revision="positionRevision" :demo="demo" />
            <div class="microgrid-site-link-row">
              <a v-if="canOpen('power-quality')" class="microgrid-link" :href="demo ? routeHref('power-quality') : routeHref('power-quality', { mode: 'site' })">
                {{ demo ? '电能质量回放' : '并网电能质量' }} <ArrowUpRight :size="14" aria-hidden="true" /></a>
              <a v-if="canOpen('storage')" class="microgrid-link" :href="routeHref('storage', { site: siteId })">储能监控 <ArrowUpRight :size="14" /></a>
              <a v-if="canOpen('solar-monitoring')" class="microgrid-link" :href="routeHref('solar-monitoring', { site: siteId })">光伏监测 <ArrowUpRight :size="14" aria-hidden="true" /></a>
            </div>
          </section>
          <section class="business-surface microgrid-panel" aria-labelledby="microgrid-savings-title">
            <header class="microgrid-panel-header"><h2 id="microgrid-savings-title">储能节省电费估算</h2>
              <a v-if="canOpen('microgrid-analysis')" class="microgrid-link" :href="routeHref('microgrid-analysis', { tab: 'returns', hours })">
                收益报表 <ArrowUpRight :size="14" />
              </a>
            </header>
            <dl v-if="lifetime" class="microgrid-stat-line">
              <div><dt>本月</dt><dd>{{ energyNumber(lifetime.month) }} 元</dd></div>
              <div><dt>本年</dt><dd>{{ energyNumber(lifetime.year) }} 元</dd></div>
              <div><dt>累计估算</dt><dd>{{ energyNumber(lifetime.total) }} 元</dd></div>
            </dl>
            <p v-if="lifetime" class="microgrid-chart-meta">统计起点 {{ lifetime.since }}</p>
            <template v-else-if="totals">
              <dl class="microgrid-stat-line mg-costs">
                <div><dt>无储能 (元)</dt><dd>{{ money(costs.withoutStorage) }}</dd></div>
                <div><dt>有储能 (元)</dt><dd>{{ money(costs.withStorage) }}</dd></div>
                <div><dt>节省 (元)</dt><dd>{{ money(costs.savings) }}</dd></div>
              </dl>
              <p class="microgrid-chart-meta">{{ periodName }} · 时长覆盖 {{ coverage }} · 默认分时电价</p>
            </template>
            <p v-else class="microgrid-empty">暂无连续的功率记录。</p>
          </section>
        </div>
      </div>
    </template>

    <MicrogridCharging v-else-if="tab === 'charging'" :current="standalone ? current : undefined" :rows="standalone ? readings : []" :assets="charging"
      :window="window" :hours="hours" :ledger-href="chargingHref" :can-read="canRead" :pending="pending" :error="error" />

    <section v-else-if="tab === 'nodes'" class="business-surface microgrid-panel" aria-labelledby="microgrid-nodes-title">
      <header class="microgrid-panel-header"><h2 id="microgrid-nodes-title">微网节点</h2>
        <a v-if="canRead" class="microgrid-link" :href="routeHref('asset-management', { site: siteId })">查看本站资产 <ArrowUpRight :size="14" aria-hidden="true" /></a>
      </header>
      <p v-if="pending" class="microgrid-empty" role="status">正在读取本站档案…</p>
      <p v-else-if="error" class="microgrid-empty" role="alert">{{ error }} <button type="button" class="button outline" @click="refresh">重试</button></p>
      <p v-else-if="!canRead" class="microgrid-empty" role="status">当前账号没有设备档案的查看权限。</p>
      <p v-else-if="!siteAssets.length" class="microgrid-empty">本站暂无已登记的节点档案。</p>
      <div v-if="siteAssets.length" class="microgrid-table-scroll" role="region" aria-label="微网节点档案" tabindex="0">
        <table class="microgrid-table">
          <thead><tr><th scope="col">节点档案</th><th scope="col">场景</th><th scope="col">关联设备</th><th scope="col">档案状态</th></tr></thead>
          <tbody><tr v-for="asset in siteAssets" :key="asset.id">
            <th scope="row"><button type="button" class="microgrid-link detail-link" @click="selectedNode = asset.id">
              {{ asset.name }} <ArrowUpRight :size="13" aria-hidden="true" /></button><small>{{ asset.code }}</small></th>
            <td>{{ assetScenarios[assetScenario(asset.category)] }}</td>
            <td>{{ devices.find(device => device.id === asset.deviceId)?.name ?? asset.deviceId ?? '未关联' }}</td>
            <td>{{ assetStatuses[asset.status] }}</td>
          </tr></tbody>
        </table>
      </div>
      <OpsDialog v-if="node" title="微网节点详情" :subtitle="node.name + ' · ' + node.code" @close="selectedNode = undefined">
        <dl class="ops-grid microgrid-dialog-readings">
          <div><dt>站点</dt><dd>{{ siteName }}</dd></div><div><dt>资产类别</dt><dd>{{ node.category }}</dd></div>
          <div><dt>档案状态</dt><dd>{{ assetStatuses[node.status] }}</dd></div>
          <div><dt>关联设备</dt><dd>{{ devices.find(device => device.id === node?.deviceId)?.name ?? node.deviceId ?? '未关联' }}</dd></div>
        </dl>
        <div v-if="node.notes" class="microgrid-chart-meta">{{ node.notes }}</div>
      </OpsDialog>
    </section>

    <MicrogridDispatch v-else-if="tab === 'strategy'" :key="account" :readings="readings" :account="account" :source="source" />

    <section v-else-if="tab === 'records'" class="business-surface microgrid-panel" aria-labelledby="microgrid-records-title">
      <header class="microgrid-panel-header"><h2 id="microgrid-records-title">控制策略记录</h2><span v-if="account" class="microgrid-source">本浏览器中的推演记录</span></header>
      <p v-if="!records.length" class="microgrid-empty">{{ demo ? '暂无推演记录。' : '本站暂无控制策略运行记录。' }}</p>
      <div v-else class="microgrid-table-scroll" role="region" aria-label="微网推演记录列表" tabindex="0">
        <table class="microgrid-table">
          <thead><tr><th scope="col">北京时间</th><th scope="col">策略</th><th scope="col">最低 SOC</th>
            <th scope="col">购电峰值（kW）</th><th scope="col">购电量（kWh）</th><th scope="col">估算差额（元）</th></tr></thead>
          <tbody><tr v-for="entry in records" :key="entry.id">
            <th scope="row">{{ energyTime(entry.timestamp) }}</th>
            <td>{{ entry.mode }}<small v-if="entry.target !== null"> · 目标 {{ entry.target }} kW</small><small v-if="entry.end">截止 {{ energyTime(entry.end) }} · 覆盖 {{ coverageText(entry.coverage ?? 0) }}</small></td><td>{{ entry.reserve }}%</td>
            <td>{{ energyNumber(entry.peakBefore) }} → {{ energyNumber(entry.peakAfter) }}</td>
            <td>{{ energyNumber(entry.importBefore) }} → {{ energyNumber(entry.importAfter) }}</td><td>{{ energyNumber(entry.estimatedSavings) }}</td>
          </tr></tbody>
        </table>
      </div>
    </section>

    <section v-if="(analysis && tab !== 'strategy') || (tab === 'overview' && current && !standalone && totals)"
      class="business-surface microgrid-panel" aria-labelledby="microgrid-analysis-title">
      <header class="microgrid-panel-header">
        <h2 id="microgrid-analysis-title">{{ tab === 'overview' ? '功率趋势' : views.find(view => view.id === tab)?.label }}</h2>
        <div v-if="demo || totals" class="microgrid-tools">
          <div class="business-segments" role="group" aria-label="微网分析统计周期">
            <button v-for="period in microgridPeriods" :key="period.hours" type="button"
              :aria-pressed="hours === period.hours" @click="setHours(period.hours)">{{ period.label }}</button>
          </div>
          <button v-if="tab === 'report'" :disabled="!totals" type="button" class="button outline" @click="exportReport"><Download :size="15" aria-hidden="true" />导出 CSV</button>
          <ReportPdfButton v-if="tab === 'report'" :disabled="!totals" :report="pdfReport" />
        </div>
      </header>
      <p v-if="!totals" class="microgrid-empty" role="status">本站暂无已接入的微网历史计量。</p>
      <template v-else>
        <p class="microgrid-chart-meta">{{ readingPeriod }} 北京时间 · 时长覆盖 {{ coverage }}
          <span v-if="tab === 'power' || tab === 'overview'">正值为放电或购电，负值为充电或上网</span>
        </p>
        <template v-if="tab === 'power' || tab === 'overview'">
          <div class="microgrid-legend" role="group" aria-label="选择功率曲线">
            <button v-for="line in series" :key="line.id" type="button" :aria-pressed="!hidden.includes(line.id)"
              :disabled="!hidden.includes(line.id) && visible.length === 1" @click="toggleSeries(line.id)">
              <i :style="{ '--line-color': line.color }" />{{ line.name }}
            </button>
          </div>
          <CompareChart class="microgrid-plot" :series="visible" :window="window" :hours="hours" :time-zone="microgridTimeZone"
            :sample-interval="renewablesDemoStep" label="微网功率曲线" unit="kW" empty="暂无微网功率" :markers="marker ? [marker] : []" />
          <div v-if="analysis" class="microgrid-table-scroll" tabindex="0" role="region" aria-label="微网功率极值">
            <table class="microgrid-table mg-wide">
              <thead><tr><th>功率 (kW)</th><th>最大值</th><th>发生时刻</th><th>最小值</th><th>发生时刻</th><th>样本均值</th></tr></thead>
              <tbody><tr v-for="line in powerStats" :key="line.id"><th>{{ line.name }}</th>
                <template v-for="key in (['max','min'] as const)" :key="key">
                  <td>{{ line[key]?.value == null ? '—' : energyNumber(line[key]!.value!) }}</td>
                  <td><button v-if="line[key]" type="button" class="microgrid-link"
                    @click="marker = marker?.time === line[key]?.time ? undefined : { time: line[key]!.time, label: key === 'max' ? '峰' : '谷' }">
                    {{ energyTime(line[key]!.time) }}</button></td>
                </template>
                <td>{{ line.average == null ? '—' : energyNumber(line.average) }}</td>
              </tr></tbody>
            </table>
          </div>
        </template>
        <template v-else>
          <dl v-if="tab === 'returns'" class="microgrid-stat-line" aria-label="储能收益报表汇总">
            <div><dt>无储能净电费</dt><dd>{{ money(costs.withoutStorage) }} 元</dd></div>
            <div><dt>储能后净电费</dt><dd>{{ money(costs.withStorage) }} 元</dd></div>
            <div><dt>储能估算节省</dt><dd>{{ money(costs.savings) }} 元</dd></div>
          </dl>
          <dl v-else class="microgrid-stat-line" aria-label="微网电量汇总">
            <div><dt>光伏发电</dt><dd>{{ energyNumber(totals.solar) }} kWh</dd></div>
            <div><dt>园区用电</dt><dd>{{ energyNumber(totals.load) }} kWh</dd></div>
            <div><dt>光伏就地消纳率</dt><dd>{{ totals.selfUse === null ? '—' : energyNumber(totals.selfUse) + '%' }}</dd></div>
            <div><dt>购电 / 上网</dt><dd>{{ energyNumber(totals.imported) }} / {{ energyNumber(totals.exported) }} kWh</dd></div>
          </dl>
          <dl v-if="tab === 'report'" class="microgrid-stat-line">
            <div><dt>购电峰值</dt><dd>{{ energyNumber(totals.peakImport) }} kW</dd></div>
            <div><dt>充入 / 放出</dt><dd>{{ energyNumber(totals.charge) }} / {{ energyNumber(totals.discharge) }} kWh</dd></div>
            <div><dt>参考电价节省</dt><dd>{{ money(costs.savings) }} 元</dd></div>
          </dl>
          <div class="microgrid-table-scroll" role="region" :aria-label="tab === 'returns' ? '收益报表明细' : '微网电量明细'" tabindex="0">
            <table class="microgrid-table mg-wide">
              <thead>
                <tr v-if="tab === 'returns'"><th scope="col">北京时间</th><th>覆盖率</th><th scope="col">无储能净电费（元）</th>
                  <th scope="col">储能后净电费（元）</th><th scope="col">节省（元）</th></tr>
                <tr v-else><th scope="col">北京时间</th><th>覆盖率</th><th scope="col">发电（kWh）</th><th scope="col">用电（kWh）</th>
                  <th scope="col">充电 / 放电（kWh）</th><th scope="col">购电 / 上网（kWh）</th></tr>
              </thead>
              <tbody><tr v-for="row in reportRows" :key="row.label">
                <th scope="row">{{ row.label }}</th><td>{{ row.coverage }}</td>
                <template v-if="!row.duration"><td v-for="i in tab === 'returns' ? 3 : 4" :key="i">—</td></template>
                <template v-else-if="tab === 'returns'">
                  <td>{{ money(row.withoutStorage) }}</td><td>{{ money(row.withStorage) }}</td><td>{{ money(row.savings) }}</td>
                </template>
                <template v-else>
                  <td>{{ energyNumber(row.solar) }}</td><td>{{ energyNumber(row.load) }}</td>
                  <td>{{ energyNumber(row.charge) }} / {{ energyNumber(row.discharge) }}</td>
                  <td>{{ energyNumber(row.imported) }} / {{ energyNumber(row.exported) }}</td>
                </template>
              </tr></tbody>
            </table>
          </div>
          <p v-if="tab === 'returns'" class="microgrid-chart-meta">参考电价 · 购电 0.36 / 0.74 / 1.16 元/kWh · 上网 0.32 元/kWh</p>
        </template>
      </template>
    </section>
    </template>
  </main>
</template>


<style scoped>
.mg-switch { margin-inline-start: auto; align-self: center; padding-inline: 8px; }
.mg-wide { white-space: nowrap; }
.mg-wide :is(th, td):not(:first-child) { text-align: end; }
.mg-costs { grid-template-columns: repeat(3, minmax(0, 1fr)); padding-block: 16px; }
.mg-costs dd { font-size: 18px; }
.mg-costs > div:last-child dd { color: var(--theme-link); }
</style>
