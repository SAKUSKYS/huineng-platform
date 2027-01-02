<script setup lang="ts">
import { vRowSelection } from './rowSelection'
import './business-page.css'
import { useMonitorQuery } from './navigation'
import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import { ArrowUpRight, BatteryCharging, BellRing, Building2, Download, Pause, Play, RadioTower, RefreshCw, Sun, Zap } from 'lucide-vue-next'
import MetricValue from './MetricValue.vue'
import StationSparkline from './StationSparkline.vue'
import { customerRequest } from './customerAccess'
import { activeScenes, sceneNames } from './projectScenes'
import { canOpen, allows } from './permissions'
import { platformRouteRestriction } from './platformAuthorization'
import { downloadReportCsv } from './energy'
import { clock, fmt, step, signedValue, stationSeries, incidents, siteHistory, meta, monitoringState, movement, pct, quantity, siteName, siteUrl, type Site, type Snapshot } from './enterpriseOperations'
import { readPreferences } from './observingPreferences'
// Keep both views in the same route chunk so switching tabs never waits on another JS or CSS request.
import EnterpriseAnalysis from './EnterpriseAnalysis.vue'
import EnterpriseTrend from './EnterpriseTrend.vue'
import ReportPdfButton from './ReportPdfButton.vue'
import type { PdfReport } from './reportPdf'

const snapshot = shallowRef<Snapshot>()
const busy = ref(false)
const issue = ref(false)
const selected = ref('')
const preferences = readPreferences()
const playing = ref(preferences.cycle > 0)
const details = ref<'stations' | 'extrema' | 'alarms'>(preferences.panel)
const hours = ref<number>(preferences.hours)
const trend = ref<InstanceType<typeof EnterpriseTrend>>()
const list = ref<HTMLElement>()
const sites = computed(() => snapshot.value?.sites.filter(s => activeScenes.includes(s.profile) && Object.hasOwn(meta, s.profile)) ?? [])
const intervalEnd = computed(() => Math.floor((snapshot.value?.timestamp ?? 0) / step) * step)
const series = computed(() => sites.value.map(s => stationSeries(s, intervalEnd.value, hours.value)))
const periodName = computed(() => hours.value === 168 ? '7 天' : hours.value + ' 小时')
const query = useMonitorQuery('project-hub')
const canAnalyze = computed(() => canOpen('reports') && !platformRouteRestriction('reports'))
const analysis = computed(() => query.value.get('view') === 'analysis' && canAnalyze.value)
const filteredSnapshot = computed(() => snapshot.value && { ...snapshot.value, sites: sites.value })
const focus = computed(() => sites.value.find(s => s.id === selected.value) ?? sites.value[0])
const profileIcons = { distribution: Zap, solar: Sun, storage: BatteryCharging }
const shape = ref(document.documentElement.dataset.shape)
const clarity = computed(() => shape.value === 'clarity')
function syncAppearance() { shape.value = document.documentElement.dataset.shape }
onMounted(() => window.addEventListener('huineng-appearance', syncAppearance))
onUnmounted(() => window.removeEventListener('huineng-appearance', syncAppearance))
const available = computed(() => sites.value.filter(s => s.status === 'online'))
const events = computed(() => sites.value.flatMap(incidents).sort((a,b) => b.priority - a.priority || b.time - a.time))
const last = computed(() => clock(snapshot.value?.timestamp, true))
const devices = computed(() => {
  const counts = available.value.reduce((a, s) => ({ online: a.online + (s.onlineDevices ?? 0), total: a.total + (s.totalDevices ?? 0) }), { online: 0, total: 0 })
  return { ...counts, rate: counts.total ? pct(counts.online / counts.total) : '—' }
})
const pdfReport = computed<PdfReport>(() => ({
  title: '企业运行日报', subtitle: '北京时间 ' + last.value + (available.value.some(s => s.source === 'simulation') ? '  ·  网关生成' : ''),
  metrics: [{ label: '子站在线', value: available.value.length + ' / ' + sites.value.length }, { label: '设备在线率', value: devices.value.rate },
    { label: '异常与未恢复告警', value: String(events.value.length) }],
  columns: ['项目', '采集状态', '功率 (kW)', '今日 (kWh)', '昨日同期 (kWh)', '变化', '今日覆盖', '未恢复'],
  rows: sites.value.map(s => [siteName(s), monitoringState(s), fmt(s.powerKw), quantity(s, 'today'), quantity(s, 'yesterday'), movement(s), pct(s.today.coverage), s.alarms?.length ?? null]),
  note: '储能电量按充电 / 放电展示，功率正放负充，变化按放电量计算。两期覆盖均达到 90% 且基期大于零时计算变化。设备在线率仅统计已返回的站点。',
}))
function csv() {
  const doc = pdfReport.value
  downloadReportCsv([[doc.title, doc.subtitle ?? ''], [...doc.columns], ...doc.rows.map(row => row.map(cell => cell ?? null)), [doc.note ?? '']], '汇能智能-企业运行日报.csv')
}
const eventSite = ref('')
const visibleEvents = computed(() => events.value.filter(e => !eventSite.value || e.site.id === eventSite.value))
function filterSite() {
  const selectedSite = sites.value.find(s => s.id === eventSite.value)
  if (selectedSite) selectSite(selectedSite)
}
function openEvents(site?: Site) {
  details.value = 'alarms'
  eventSite.value = site?.id ?? ''
  if (site) selectSite(site)
  list.value?.scrollIntoView({ block:'nearest' })
}
function showTime(site: Site, time: number, difference = false) {
  selectSite(site)
  void trend.value?.locate(time, difference)
}
function exportExtrema() {
  downloadReportCsv([
    ['项目', '区间起点 (北京时间)', '截至 (不含)', '峰值 (kW)', '峰值时间', '谷值 (kW)', '谷值时间', '均值 (kW)', '有值区间', '已结束区间',
      ...(hours.value < 168 ? ['较昨日最大偏差 (kW)', '偏差时间', '可比区间'] : [])],
    ...series.value.map(row => [siteName(row.site), clock(row.data[0].time, true), clock(intervalEnd.value, true),
      row.peak?.value ?? null, clock(row.peak?.time,true), row.valley?.value ?? null, clock(row.valley?.time,true),
      row.mean == null ? null : Number(row.mean.toFixed(3)), row.valid, row.data.length - 1,
      ...(hours.value < 168 ? [row.deviation ? Number(row.deviation.value.toFixed(3)) : null, clock(row.deviation?.time,true), row.pairs] : [])]),
  ], '汇能智能-分站功率极值-' + periodName.value + '.csv')
}
function elapsed(time: number) {
  if (!time || !snapshot.value) return '—'
  const minutes = Math.floor((snapshot.value.timestamp - time) / 60000)
  if (minutes < 1) return '< 1 分钟'
  return (minutes >= 60 ? Math.floor(minutes / 60) + ' 小时 ' : '') + minutes % 60 + ' 分'
}
function dailyChange(s: Site) {
  if (s.status !== 'online') return '—'
  if ((s.today.coverage ?? 0) < .9 || (s.yesterday.coverage ?? 0) < .9) return '覆盖不足'
  const metric = s.profile === 'storage' ? 'dischargeKwh' : 'energyKwh'
  if (s.yesterday[metric] === 0) return '基期为零'
  return movement(s)
}
const canViewHistory = computed(() => allows('analysis.view') && !platformRouteRestriction('history'))
const canViewDevices = computed(() => allows('devices.view') && !platformRouteRestriction('devices'))
const canViewTwin = computed(() => allows('monitor.view') && !platformRouteRestriction('twin'))
const canConfigure = computed(() => allows('notifications.manage') && allows('alarms.view'))
function selectSite(s: Site) { playing.value = false; selected.value = s.id }
function advance() {
  if (analysis.value || !playing.value || document.hidden || sites.value.length < 2) return
  const index = sites.value.findIndex(s => s.id === focus.value?.id)
  selected.value = sites.value[(index + 1) % sites.value.length]!.id
}
let refreshTimer: number | undefined, cycleTimer: number | undefined
let current: AbortController | undefined
async function refresh() {
  if (busy.value || document.hidden) return
  busy.value = true
  const controller = current = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), 7500)
  try {
    const result = await customerRequest<Snapshot>('/api/enterprise-operations', { signal: controller.signal })
    if (!Array.isArray(result.sites) || !Number.isFinite(result.timestamp)) throw new Error('项目数据不完整')
    snapshot.value = result
    if (!sites.value.some(s => s.id === eventSite.value)) eventSite.value = ''
    if (!selected.value || !sites.value.some(s => s.id === selected.value)) {
      const preferred = preferences.first === 'issues'
        ? sites.value.find(site => incidents(site).length)
        : sites.value.find(site => site.profile === preferences.first)
      selected.value = (preferred || sites.value[0])?.id || ''
    }
    issue.value = false
  } catch {
    snapshot.value = undefined
    issue.value = true
  } finally { clearTimeout(timer); busy.value = false }
}
onMounted(() => {
  void refresh()
  refreshTimer = window.setInterval(refresh, preferences.refresh * 1000)
  cycleTimer = window.setInterval(advance, (preferences.cycle || 12) * 1000)
  document.addEventListener('visibilitychange', refresh)
})
onUnmounted(() => {
  current?.abort()
  clearInterval(refreshTimer)
  clearInterval(cycleTimer)
  document.removeEventListener('visibilitychange', refresh)
})
</script>
<template>
  <main class="business-page enterprise-overview">
    <header class="enterprise-heading">
      <div><h1>{{ analysis ? '多站分析' : '企业总览' }}</h1><span v-if="snapshot && sites.length" class="site-state" :class="{ abnormal: available.length < sites.length }">{{ available.length }} / {{ sites.length }} 站在线</span></div>
      <div>
        <span v-if="snapshot">{{ last }} 更新</span>
        <a v-if="canAnalyze" class="button" :href="analysis ? '#/project-hub' : '#/project-hub?view=analysis'">
          {{ analysis ? '返回总览' : '多站分析' }}
        </a>
        <a v-if="!analysis" class="button compact-projects" href="#/project-hub?view=projects"><Building2 :size="15"/>项目中心</a>
        <button class="button" :disabled="busy" @click="refresh"><RefreshCw :size="15"/>刷新</button>
        <button v-if="!analysis && sites.length" class="button" @click="csv"><Download :size="15"/>CSV</button>
        <ReportPdfButton v-if="!analysis && sites.length" :report="pdfReport" />
      </div>
    </header>
    <div v-if="issue" class="business-surface group-empty" role="alert">无法读取项目运行数据，请检查连接后刷新。</div>
    <div v-else-if="!snapshot" class="business-surface group-empty" role="status">正在读取子站数据…</div>
    <div v-else-if="!sites.length" class="business-surface group-empty">
      <span>当前组合没有独立子站</span>
      <a v-if="activeScenes.includes('microgrid') && canOpen('microgrid') && !platformRouteRestriction('microgrid')" href="#/microgrid">查看微电网运行</a>
      <a href="#/project-hub?view=projects">选择项目</a>
    </div>
    <EnterpriseAnalysis v-else-if="analysis && filteredSnapshot" :snapshot="filteredSnapshot" />
    <template v-else-if="focus">
      <div class="business-surface enterprise-trends">
        <div class="enterprise-metrics" :style="{ '--count': sites.length }">
          <button v-for="(site, index) in sites" :key="site.id" :data-profile="site.profile" :aria-pressed="site.id === focus.id"
            :style="{ '--tone': meta[site.profile].tone }" :title="siteName(site)" @click="selectSite(site)">
            <span><component v-if="clarity" :is="profileIcons[site.profile]" :size="17" aria-hidden="true" />{{ meta[site.profile].title }}</span>
            <strong><MetricValue :value="fmt(site.powerKw)" /><small>kW</small></strong>
            <StationSparkline v-if="clarity && series[index]" :series="series[index]" />
            <span class="metric-caption abnormal" v-if="monitoringState(site) !== '正常'">{{ monitoringState(site) }}</span>
            <span class="metric-caption" v-else-if="site.profile === 'storage'">SOC {{ site.soc == null ? '—' : fmt(site.soc) + '%' }} · {{ site.powerKw! < 0 ? '充电' : site.powerKw! > 0 ? '放电' : '待机' }}</span>
            <span class="metric-caption" v-else>今日{{ meta[site.profile].energy }} {{ quantity(site, 'today') }} kWh</span>
          </button>
        </div>
        <div class="online-metric" title="仅统计已返回设备数据的子站">
          <div><span><RadioTower v-if="clarity" :size="17" aria-hidden="true" />设备在线率</span><strong>{{ devices.rate }}</strong>
            <span class="metric-caption">{{ devices.total ? devices.online + ' / ' + devices.total + ' 台在线' : '无设备数据' }}</span></div>
          <button :class="{ abnormal:events.length }" @click="openEvents()"><span><BellRing v-if="clarity" :size="17" aria-hidden="true" />异常跟踪</span><strong>{{ events.length }}</strong>
            <span class="metric-caption">{{ events.length ? '涉及 ' + sites.filter(s => incidents(s).length).length + ' 站' : '无未恢复告警' }}</span></button>
        </div>
        <EnterpriseTrend ref="trend" v-model:hours="hours" :series="series" :sites="sites" :timestamp="snapshot.timestamp" :focus="focus" :can-view-history="canViewHistory"
          @select="selectSite" @interact="playing = false"/>
        <section class="patrol-column">
          <div class="enterprise-scene">
          <header class="group-row">
            <h2>子站巡视</h2>
            <div class="business-segments">
              <button v-for="s in sites" :key="s.id" :aria-pressed="focus.id === s.id" @click="selectSite(s)">{{ sceneNames[s.profile] }}</button>
              <button v-if="sites.length > 1" :aria-pressed="playing" :aria-label="playing ? '暂停轮播' : '开始轮播'" :title="playing ? '暂停轮播' : '开始轮播'" @click="playing = !playing"><component :is="playing ? Pause : Play" :size="13"/></button>
            </div>
          </header>
          <div class="scene-viewport">
            <Transition name="patrol" :css="clarity || shape === 'electric-v2'">
              <img :key="focus.id" :src="'/twin-preview/' + meta[focus.profile].image + '.webp'" :alt="sceneNames[focus.profile] + '场景示意图'" />
            </Transition>
          </div>
          <div class="scene-desc">
            <div><b>{{ siteName(focus) }}</b><a v-if="siteUrl(focus)" :href="siteUrl(focus)" target="_blank" rel="noopener noreferrer">进入子站<ArrowUpRight :size="15"/></a></div>
            <div><span class="site-state" :class="{ abnormal: monitoringState(focus) !== '正常' }">{{ monitoringState(focus) }}</span><span>设备 {{ focus.onlineDevices ?? '—' }} / {{ focus.totalDevices ?? '—' }}</span><span>采集 {{ clock(focus.updatedAt) }}</span></div>
          </div>
          </div>
          <nav v-if="siteUrl(focus) && focus.status === 'online'" class="scene-shortcuts" aria-label="子站快捷入口">
            <a v-if="canViewTwin" :href="siteUrl(focus,'#/twin')" target="_blank" rel="noopener noreferrer">三维看板<ArrowUpRight :size="14"/></a>
            <a v-if="canViewDevices" :href="siteUrl(focus,'#/devices')" target="_blank" rel="noopener noreferrer">设备台账<ArrowUpRight :size="14"/></a>
            <button :class="{ abnormal:incidents(focus).length }" @click="openEvents(focus)">本站异常 {{ incidents(focus).length }}</button>
          </nav>
        </section>
      </div>
      <section ref="list" class="business-surface enterprise-list">
        <header class="group-row">
          <div class="enterprise-tabs">
            <button :aria-pressed="details === 'stations'" @click="details = 'stations'">分站电量</button>
            <button :aria-pressed="details === 'extrema'" @click="details = 'extrema'">功率极值</button>
            <button :aria-pressed="details === 'alarms'" @click="openEvents()">异常跟踪 <b :class="{ abnormal: events.length }">{{ events.length }}</b></button>
          </div>
          <select v-if="details === 'alarms'" v-model="eventSite" @change="filterSite" aria-label="异常站点">
            <option value="">全部子站</option>
            <option v-for="s in sites" :key="s.id" :value="s.id">{{ siteName(s) }} ({{ incidents(s).length }})</option>
          </select>
          <template v-if="details === 'extrema'">
            <span>{{ periodName }} · 15 分钟均值 (kW)</span>
            <button class="export-extrema" @click="exportExtrema">导出极值</button>
          </template>
          <a v-else-if="canConfigure" href="#/settings?tab=station-notifications">子站告警策略</a>
        </header>
        <div v-if="details === 'stations'" class="enterprise-table">
          <table>
            <thead><tr><th>项目名称</th><th>采集状态</th><th>计量项</th><th>今日 (kWh)</th><th>昨日同期 (kWh)</th><th title="两期覆盖均达 90%，基期大于零。储能按放电量比较">较昨日同期</th><th>今日 / 昨日覆盖</th><th>未恢复告警</th></tr></thead>
            <tbody><tr v-row-selection v-for="s in sites" :key="s.id" :class="{ 'is-focus': focus.id === s.id }" :style="{ '--tone': meta[s.profile].tone }">
              <td><a v-if="siteUrl(s)" :href="siteUrl(s)" target="_blank" rel="noopener noreferrer">{{ siteName(s) }}<ArrowUpRight :size="14" /></a><b v-else>{{ siteName(s) }}</b></td>
              <td><span class="site-state" :class="{ abnormal: monitoringState(s) !== '正常' }">{{ monitoringState(s) }}</span></td>
              <td><button data-row-select class="select-site" :title="'巡视' + siteName(s)" @click="selectSite(s)">{{ meta[s.profile].energy }}</button></td><td><b>{{ quantity(s, 'today') }}</b></td><td>{{ quantity(s, 'yesterday') }}</td>
              <td :title="s.profile === 'storage' ? '放电量变化' : '两期覆盖均达 90% 时计算'">{{ dailyChange(s) }}</td>
              <td :class="{ partial: (s.today.coverage ?? 0) < .9 || (s.yesterday.coverage ?? 0) < .9 }">{{ pct(s.today.coverage) }} / {{ pct(s.yesterday.coverage) }}</td>
              <td><button v-if="s.alarms?.length" class="abnormal" @click="openEvents(s)">{{ s.alarms.length }}</button><span v-else>{{ s.alarms?.length ?? '—' }}</span></td>
            </tr></tbody>
          </table>
        </div>
        <div v-else-if="details === 'extrema'" class="enterprise-table extremes">
          <table>
            <thead><tr><th>项目名称</th><th>峰值 / 时刻</th><th>谷值 / 时刻</th><th>峰谷差</th><th>均值</th>
              <th v-if="hours < 168" title="按绝对值选取，保留正负方向">较昨日最大偏差</th><th>有效 / 已结束</th></tr></thead>
            <tbody><tr v-row-selection v-for="s in series" :key="s.id" :class="{ 'is-focus': focus.id === s.id }" :style="{ '--tone':s.color }">
              <td><button data-row-select class="select-site" @click="selectSite(s.site)">{{ siteName(s.site) }}</button></td>
              <td v-for="(v,i) in [s.peak,s.valley]" :key="i"><button v-if="v" @click="showTime(s.site, v.time)">
                {{ fmt(v.value) }} <time>{{ clock(v.time,true).slice(0,11) }}</time></button><span v-else>—</span></td>
              <td>{{ s.peak && s.valley && s.valid > 1 ? fmt(s.peak.value - s.valley.value) : '—' }}</td><td>{{ fmt(s.mean) }}</td>
              <td v-if="hours < 168"><button v-if="s.deviation" :title="'可比区间 ' + s.pairs" @click="showTime(s.site, s.deviation.time,true)">
                {{ signedValue(s.deviation.value) }} <time>{{ clock(s.deviation.time,true).slice(0,11) }}</time></button><span v-else>—</span></td>
              <td :class="{partial:s.valid < s.data.length - 1}">{{ s.valid }} / {{ s.data.length - 1 }}</td>
            </tr></tbody>
          </table>
        </div>
        <div v-else-if="visibleEvents.length" class="enterprise-table event-queue">
          <table><thead><tr><th>项目名称</th><th>级别</th><th>异常内容</th><th>设备</th><th>开始时间</th><th>持续时间</th><th>追溯</th></tr></thead>
            <tbody><tr v-for="event in visibleEvents" :key="event.site.id + '/' + event.id">
              <td><button class="select-site" @click="selectSite(event.site)">{{ siteName(event.site) }}</button></td>
              <td><b :data-level="event.level">{{ event.level }}</b></td><td>{{ event.message }}</td>
              <td><a v-if="canViewDevices && event.point && siteUrl(event.site)" :href="siteUrl(event.site, '#/device?device=' + encodeURIComponent(event.device))"
                target="_blank" rel="noopener noreferrer">{{ event.device }}</a><span v-else>{{ event.device }}</span></td>
              <td>{{ clock(event.time, true) }}</td><td>{{ elapsed(event.time) }}</td>
              <td><a v-if="canViewHistory && event.point && siteUrl(event.site) && snapshot.timestamp - event.time < 168 * 3600000"
                :href="siteHistory(event.site, event.point, snapshot.timestamp - event.time < 24 * 3600000 ? 24 : 168, event.time)" target="_blank" rel="noopener noreferrer">趋势</a>
                <a v-if="event.url && (event.time ? allows('alarms.view') : canViewDevices)" :href="event.url" target="_blank" rel="noopener noreferrer">{{ event.time ? '告警详情' : '设备台账' }}<ArrowUpRight :size="14"/></a>
                <span v-else>—</span></td>
            </tr></tbody>
          </table>
        </div>
        <div v-else class="group-empty" role="status">{{ eventSite ? '本站' : '当前' }}没有未恢复告警或通信异常</div>
      </section>
    </template>
  </main>
</template>
<style scoped src="./enterprise-overview.css"></style>
