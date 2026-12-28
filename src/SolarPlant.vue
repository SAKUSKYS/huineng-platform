<script setup lang="ts">
import { vRowSelection } from './rowSelection'
import { sourceBadge } from './readingEvidence'
import { computed, ref, watch } from 'vue'
import { Activity, Download, Gauge, RefreshCw, Sun, Zap } from 'lucide-vue-next'
import CompareChart from './CompareChart.vue'
import ReportPdfButton from './ReportPdfButton.vue'
import SiteSolarForecast from './SiteSolarForecast.vue'
import { allows, canReadHistory } from './permissions'
import SolarPlantReadings from './SolarPlantReadings.vue'
import SolarDiagnosis from './SolarDiagnosis.vue'
import RenewableBoard from './RenewableBoard.vue'
import { gatewayReading } from './GatewayEnergyStrip.vue'
import { coverageText, downloadReportCsv, type EnergyHours } from './energy'
import { DAY, siteDate, siteDateTime, siteDayStart } from './energyCalendar'
import type { Delivery } from './model'
import { routeHref, updateRouteQuery } from './navigation'
import type { SolarPlantView } from './useSolarSite'
import { pvStep, reusableSolarInputs, solarDecimal as fmt, solarNumber, summarizePlant } from './solarPlant'
import { projectedGeneration, useSolarOptions } from './solarSettings'
import { dayGeneration, plantRating, solarFrame, solarHistory, type SolarDevice, type SolarKey } from './solarFleet'
import { useSolarHistory } from './useSolarHistory'
import './solar-plant.css'

const props = defineProps<{ site: { id: string; name: string }; devices: SolarDevice[]
  delivery?: Delivery; analysis?: boolean; display?: boolean; view?: SolarPlantView }>()
const multiple = computed(() => props.devices.length > 1)
const device = computed(() => props.devices.find(d => d.code === props.view?.pvDevice) ?? (!multiple.value ? props.devices[0] : undefined))
const scope = computed(() => device.value ? [device.value] : props.devices)
const aggregate = computed(() => multiple.value && !device.value)
const gateway = computed(() => solarFrame(scope.value))
const rating = computed(() => plantRating(scope.value))
const scopeName = computed(() => aggregate.value ? '全站合计' : device.value?.name ?? props.site.name)
const siteName = computed(() => props.site.name + (multiple.value ? ' · ' + scopeName.value : ''))
const reported = computed(() => device.value ? device.value.link?.sentAt : props.delivery?.sentAt)
const active = computed(() => props.devices.filter(d => d.points.has('p')))
const subtotal = computed(() => active.value.length ? active.value.reduce((n,d) => n + d.points.get('p')!.value!,0) : null)
const selectDevice = (pvDevice?: string) => updateRouteQuery({ pvDevice: pvDevice || null })
const simulated = computed(() => props.delivery?.mode === 'simulation')
const source = computed(() => simulated.value ? '网关生成' : props.delivery ? '设备上报' : '等待网关')
const read = (key: string) => gateway.value?.points.get(key)?.value
const text = (key: string) => gateway.value ? gatewayReading(gateway.value, key) : '—'
const generating = computed(() => (read('p') ?? 0) > 0)
const hours = computed<EnergyHours>(() => props.analysis && props.view?.pvDays === 7 ? 168 : 24)
const tariff = ref<number | string>('')
const sunHours = ref<number | string>('')
const assumedPr = ref<number | string>('')
const installed = ref<number | string>('')
const options = useSolarOptions()
const { remote, readOnly, state, revision, warning, reload } = options.record
const { permitted } = options
const trialAllowed = computed(() => !remote.value || (state.value === 'ready' && !readOnly.value))
watch([options.key, options.record.value, revision, permitted, () => device.value?.code], () => {
  const value = options.current.value
  tariff.value = value.price
  sunHours.value = value.hours
  assumedPr.value = value.pr
  installed.value = options.fixed.value || (multiple.value && device.value) ? '' : value.installed
}, { immediate: true })
const capacity = computed(() => rating.value.dc ?? (solarNumber(installed.value) || undefined))
const price = computed(() => solarNumber(tariff.value))
const historyAllowed = computed(canReadHistory)
const revenue = (energy?: number | null) => energy == null || price.value == null ? null : energy * price.value

const { data: history, pending, error, retry } = useSolarHistory(computed(() => props.devices), hours, historyAllowed)
const curves = computed(() => ({
  p: solarHistory(scope.value, history.value, 'p'),
  pdc: solarHistory(scope.value, history.value, 'pdc'),
  irr: solarHistory(scope.value, history.value, 'irr'),
}))
const samples = computed(() => ({ p: curves.value.p.samples, pdc: curves.value.pdc.samples, irr: curves.value.irr.samples }))
const powerSamples = computed(() => samples.value.p)
const today = computed(() => dayGeneration(scope.value, history.value, 'today'))
const yesterday = computed(() => dayGeneration(scope.value, history.value, 'yesterday'))
const inverterRows = computed(() => props.devices.map(item => {
  const feed = history.value.get(item.code + '.p')
  const day = dayGeneration([item], history.value, 'today')
  const alarm = [...item.points.values()].some(p => p.quality === 'alarm')
  const status = !item.points.size ? item.source : alarm ? '越限' : item.points.size < item.keys.size ? '部分失效' : '在线'
  return { item, status, day, recovered: !!(feed?.backfillRanges?.length || feed?.samples.some(s => s.backfilled)) }
}))
const wallFleet = computed(() => aggregate.value ? inverterRows.value.map(({item, status, day}) => ({
  id: item.code, name: item.name, gateway: item.gatewayId, status, power: gatewayReading(item, 'p'),
  day: fmt(day?.energy), coverage: '采样覆盖 ' + (day ? coverageText(day.coverage) : '—'),
})) : undefined)
const partialDay = computed(() => !rolling.value && hours.value === 24 && today.value?.partial)
const archiveEnd = computed(() => samples.value.p.at(-1)?.time ?? samples.value.irr.at(-1)?.time ?? Date.now())
// Before the first generation of the day, prefer a window with measured PV output.
// Only the analysis page changes its initial period. The live page always shows today.
const preferRolling = ref<boolean>()
watch(() => device.value?.code, () => { preferRolling.value = undefined })
watch(powerSamples, rows => {
  if (!props.analysis || !rows?.length || preferRolling.value !== undefined) return
  const midnight = siteDayStart(siteDate(archiveEnd.value))!
  const last = rows.filter(row => row.value != null && row.value > 0).at(-1)
  preferRolling.value = last != null && last.time < midnight && last.time >= archiveEnd.value - DAY
}, { immediate: true })
const rolling = computed(() => props.analysis && (props.view?.pvDays === 'rolling' || (!props.view?.pvDays && preferRolling.value)))
const range = computed(() => {
  const end = archiveEnd.value
  return { start: rolling.value ? end - DAY : siteDayStart(siteDate(end))! - (hours.value === 168 ? 6 : 0) * DAY, end }
})
const report = computed(() => summarizePlant(samples.value, range.value, hours.value, capacity.value))
const lastDay = computed(() => ({ start: range.value.end - DAY, end: range.value.end }))
const zoom = ref<number>()
const chartPanel = ref<HTMLElement>()
const zoomRow = computed(() => report.value.rows.find(row => row.start === zoom.value))
watch([hours, rolling, () => device.value?.code], () => { zoom.value = undefined })
function zoomTo(start: number) {
  zoom.value = zoom.value === start ? undefined : start
  chartPanel.value?.scrollIntoView({ block: 'nearest' })
}
const chartWindow = computed(() => props.analysis && range.value.end > range.value.start ? zoomRow.value ?? range.value : lastDay.value)
const chartHours = computed(() => !zoomRow.value ? hours.value : hours.value === 24 ? 1 : 24)
const recent = computed(() => summarizePlant(samples.value, lastDay.value, 24, capacity.value).total)
const canReuse = computed(() => hours.value === 24 && reusableSolarInputs(recent.value))
function reuseRadiation() {
  if (!canReuse.value) return
  sunHours.value = canReuse.value.hours
  assumedPr.value = canReuse.value.pr
}
const total = computed(() => {
  const result = report.value.total
  const day = today.value
  if (hours.value !== 24 || rolling.value || !day) return result
  return { ...result, ...day, yieldHours: !day.partial && day.energy != null && capacity.value ? day.energy / capacity.value : null }
})
const period = computed(() => rolling.value ? '近 24 小时' : hours.value === 24 ? '今日' : '近七日')
const projected = computed(() => projectedGeneration(capacity.value, sunHours.value, assumedPr.value, total.value.pr))
const views = { benchmark: '辐照对标', acdc: '交直流', irradiance: '辐照度' } as const
const wallChart = ref<keyof typeof views>()
const defaultChart = computed(() => simulated.value ? 'benchmark' : 'acdc')
const chart = computed(() => {
  const choice = (props.display ? wallChart.value : props.view?.pvChart) ?? defaultChart.value
  return choice === 'benchmark' && !capacity.value ? 'acdc' : choice
})
const series = computed(() => {
  const { start, end } = chartWindow.value
  const line = (key: SolarKey) => ({ id: (gateway.value?.code ?? 'station') + '.' + key,
    samples: samples.value[key].filter(row => row.time >= start && row.time <= end), backfillRanges: curves.value[key].backfillRanges })
  const acLine = { ...line('p'), name: '交流有功', color: 'var(--theme-chart-primary)', dash: '' }
  const irradiance = { ...line('irr'), name: '组件面辐照度', color: 'var(--theme-chart-3)', dash: '' }
  if (chart.value === 'irradiance') return [irradiance]
  const kwp = capacity.value
  if (chart.value === 'benchmark' && kwp) return [acLine, { ...irradiance, name: '辐照参考功率', dash: '5 4',
    samples: irradiance.samples.map(({ value, ...sample }) => ({ ...sample, value: value === null ? null : value * kwp / 1000 })) }]
  return [acLine, { ...line('pdc'), name: '直流输入', color: 'var(--theme-chart-3)', dash: '5 4' }]
})
const sections = [
  { name: '光伏阵列', image: 'solar', fields: [['irr','面辐照度'],['panel','组件温度'],['pdc','直流功率'],['udc','直流电压'],['idc','直流电流']] },
  { name: '逆变器', image: 'string-inverter', fields: [['eff','逆变效率'],['temp','设备温度'],['p','交流有功'],['q','无功功率'],['kva','视在功率']] },
  { name: '并网点', image: 'power-meter', fields: [['u','交流线电压'],['f','电网频率'],['ia','A 相电流'],['ib','B 相电流'],['ic','C 相电流']] },
]
const section = computed(() => props.view?.pvArea === 'grid' ? 2 : props.view?.pvArea === 'inverter' ? 1 : 0)
const selected = computed(() => aggregate.value
  ? { image: 'solar', name: '全站光伏阵列', fields: [['irr','平均面辐照度'],['panel','组件最高温度'],['pdc','直流总功率'],['p','交流总功率'],['eff','逆变效率']] }
  : sections[section.value]!)
const gridFields = computed(() => {
  const common = [['i','交流电流'],['pf','功率因数']]
  if (props.display) return [sections[2]!.fields[0], ...common, sections[2]!.fields[1],
    ...sections[1]!.fields.filter(([key]) => ['q','eff','temp'].includes(key))]
  return [...sections.filter(item => item !== selected.value).flatMap(item => item.fields), ...common]
})
const diagnosis = computed(() => {
  if (aggregate.value && active.value.length < props.devices.length) return ['全站数据不完整', '有效有功小计 ' + fmt(subtotal.value, 3) + ' kW']
  const p = read('p'), input = read('pdc'), irr = read('irr'), closed = read('s')
  if (p == null || input == null || irr == null) return ['待核实', '功率或辐照数据缺失']
  const times = ['p','pdc','irr'].map(key => gateway.value!.points.get(key)!.time)
  if (Math.max(...times) - Math.min(...times) > (props.delivery?.intervalMs ?? 0)) return ['采样不同步', '功率与辐照相差超过一个采集周期']
  if (closed === 0) return ['开关分位', '核对运行计划和开关反馈']
  if (p > input) return ['功率偏差', '交流输出高于直流输入，需核对采样与倍率']
  if (p <= 0 && input > 0) return ['无交流输出', '直流侧有输入，需核查逆变器与并网条件']
  if (p <= 0 && irr > 0) return ['尚未发电', '已有辐照，需核查逆变器启动条件']
  if (p <= 0) return ['无辐照待机', '']
  if (!irr) return ['辐照缺失', '逆变器有输出，需核对辐照传感器']
  return ['发电中', '转换损耗 ' + fmt(input - p, 3) + ' kW']
})
const pdfReport = computed(() => ({
  title: '光伏发电明细',
  subtitle: [siteName.value, source.value, siteDateTime(range.value.start, true) + ' 至 ' + siteDateTime(range.value.end, true),
    '北京时间'].join('   /   '),
  filename: '光伏发电-' + siteDate(range.value.start) + '-' + siteDate(range.value.end),
  metrics: [
    { label: partialDay.value ? '已采小计 (kWh)' : '发电量 (kWh)', value: fmt(total.value.energy) },
    { label: '峰值功率 (kW)', value: fmt(total.value.peak?.value) },
    { label: '功率覆盖率', value: coverageText(total.value.coverage) },
    { label: '估算收益 (元)', value: fmt(revenue(total.value.energy)) },
  ],
  columns: ['统计时段', '覆盖率', '发电量 (kWh)', '峰值 (kW)', '辐照量 (kWh/m²)', 'PR (%)', '逆变效率 (%)', '收益 (元)'],
  rows: report.value.rows.map(r => [siteDateTime(r.start, true) + '\n至 ' + siteDateTime(r.end, true),
    coverageText(r.coverage), fmt(r.energy), fmt(r.peak?.value), fmt(r.irradiation, 3), fmt(r.pr), fmt(r.efficiency), fmt(revenue(r.energy))]),
  note: (capacity.value ? '直流装机 ' + fmt(capacity.value) + ' kWp。' : '') +
    (price.value == null ? '未设置电价，暂不估算收益。' : '收益按综合电价 ' + fmt(price.value, 4) + ' 元/kWh 估算，仅供参考。') +
    ((today.value && !rolling.value && hours.value === 24) ? '今日电量来自原始采样，分时明细按 5 分钟趋势估算。' : '') + '缺测或参数不足以 — 标记。',
}))
function exportRows() {
  const round = (n: number | null | undefined) => n == null ? null : Number(n.toFixed(4))
  downloadReportCsv([['电站','来源','开始（北京时间）','截止（北京时间）','功率覆盖率','发电量(kWh)','峰值(kW)','辐照量(kWh/m²)','直流容量(kWp)','PR(%)','逆变效率(%)','综合电价(元/kWh)','估算收益(元)'],
    ...report.value.rows.map(r => [siteName.value,source.value,siteDateTime(r.start,true),siteDateTime(r.end,true),coverageText(r.coverage),
      round(r.energy),round(r.peak?.value),round(r.irradiation),capacity.value ?? null,round(r.pr),round(r.efficiency),price.value,round(revenue(r.energy))])],
    '光伏发电-' + siteDate(range.value.start) + '-' + siteDate(range.value.end) + '.csv')
}
</script>

<template>
  <RenewableBoard v-if="display" solar :fleet="wallFleet" :code="gateway?.code" :points="gateway?.points" :source="gateway?.source || source"
    :time="reported" :interval="delivery?.intervalMs" :status="diagnosis[0]"
    :note="diagnosis[1] || (rating.dc && rating.ac ? '直流装机 ' + rating.dc + ' kWp · 额定交流 ' + rating.ac + ' kW' : '')"
    :summary="[
      [partialDay ? '已采小计' : '发电量',fmt(total.energy),'kWh'],['峰值功率',fmt(total.peak?.value),'kW'],
      ['峰值时刻', total.peak?.value ? siteDateTime(total.peak.time).slice(11) : '—',''],
      ['辐照量',fmt(total.irradiation,3),'kWh/m²'],['性能比 PR',fmt(total.pr),'%'],
      ['等效小时',fmt(total.yieldHours),'h'],['采样覆盖',coverageText(total.coverage),'']
    ]">
    <template v-if="multiple" #devices>
      <select data-native-select class="pv-wall-device" aria-label="逆变器范围" :value="device?.code ?? ''" @change="selectDevice(($event.target as HTMLSelectElement).value)">
        <option value="">全站合计</option>
        <option v-for="d in devices" :key="d.code" :value="d.code">{{ d.name }}</option>
      </select>
    </template>
    <template #modes>
      <button v-for="(label,id) in views" :key="id" type="button" :aria-pressed="chart===id" :disabled="id==='benchmark' && !capacity" @click="wallChart=id">{{ label }}</button>
    </template>
    <div class="legend"><span v-for="s in series" :key="s.id"><i :style="{color:s.color,borderStyle:s.dash?'dashed':'solid'}"/>{{ s.name }}</span>
      <span v-if="chart==='benchmark'">装机 {{ capacity }} kWp</span></div>
    <CompareChart :series="series" :hours="chartHours" :sample-interval="pvStep" :window="chartWindow" :unit="chart === 'irradiance' ? 'W/m²' : 'kW'"
      time-zone="Asia/Shanghai" label="光伏发电与辐照趋势" :loading-message="pending ? '正在读取网关记录…' : undefined"
      :error="error" :empty="!historyAllowed ? '当前账号没有历史读取权限' : error ? '历史读取失败' : '此时段暂无有效采样'" zero-floor />
    <p v-if="error">部分测点历史读取失败 <button class="retry" @click="retry">重试</button></p>
  </RenewableBoard>
  <div v-else class="solar-content pv-plant">
    <div class="pv-status">
      <span><Activity :size="16" />{{ [sourceBadge(source), multiple ? scopeName : device?.code.toUpperCase()].filter(Boolean).join(' · ') }}
        <b v-if="gateway?.source && sourceBadge(gateway.source) && gateway.source !== source" :class="{ 'pv-ok': aggregate && active.length === devices.length }">{{ gateway.source }}</b>
        <template v-if="reported"> · {{ siteDateTime(reported, true).slice(5) }} 北京时间</template>
      </span>
      <span v-if="rating.dc && rating.ac">直流 {{ rating.dc }} kWp · 交流 {{ rating.ac }} kW<template v-if="rating.tilt"> · 正南 {{ rating.tilt }}°</template></span>
      <div v-if="analysis" class="business-segments">
        <button type="button" :aria-pressed="!rolling && hours === 24" @click="updateRouteQuery({ pvDays: preferRolling === false ? null : 1 })">今日逐时</button>
        <button type="button" :aria-pressed="rolling" @click="updateRouteQuery({ pvDays: 'rolling' })">近 24 小时</button>
        <button type="button" :aria-pressed="hours === 168" @click="updateRouteQuery({ pvDays: 7 })">近七日逐日</button>
      </div>
    </div>
    <div v-if="multiple" class="business-segments" aria-label="逆变器范围">
      <button type="button" :aria-pressed="aggregate" @click="selectDevice()">全站合计</button>
      <button v-for="d in devices" :key="d.code" type="button" :aria-pressed="device?.code === d.code"
        @click="selectDevice(d.code)">{{ d.name }}</button>
    </div>
    <dl class="solar-metrics pv-metrics">
      <div v-if="!analysis"><dt>实时有功功率</dt><dd><strong>{{ text('p') }}</strong><small>kW</small></dd>
        <dd v-if="aggregate && active.length < devices.length">有效小计 {{ fmt(subtotal,3) }} kW · {{ active.length }}/{{ devices.length }} 台</dd>
        <dd v-else>{{ read('s') === 1 ? '并网开关闭合' : read('s') === 0 ? '并网开关分位' : '开关状态未知' }}</dd></div>
      <div><dt>{{ period }}{{ partialDay ? '发电量（已采小计）' : '发电量' }}</dt><dd><strong>{{ fmt(total.energy) }}</strong><small>kWh</small></dd><dd>采样覆盖 {{ coverageText(total.coverage) }}<template v-if="yesterday && !rolling && hours === 24"> · 昨日同期{{ yesterday.partial ? '小计' : '' }} {{ fmt(yesterday.energy) }} kWh</template></dd></div>
      <div><dt>{{ period }}峰值功率</dt><dd><strong>{{ fmt(total.peak?.value) }}</strong><small>kW</small></dd><dd>{{ total.peak ? total.peak.value ? siteDateTime(total.peak.time).slice(5) : '未发电' : '暂无样本' }}</dd></div>
      <div><dt>组件面辐照量</dt><dd><strong>{{ fmt(total.irradiation, 3) }}</strong><small>kWh/m²</small></dd><dd>峰值日照 {{ fmt(total.irradiation, 2) }} h</dd></div>
      <div><dt>系统性能比 PR</dt><dd><strong>{{ fmt(total.pr) }}</strong><small>%</small></dd><dd>等效小时 {{ fmt(total.yieldHours) }} h</dd></div>
      <div v-if="analysis"><dt>估算收益</dt><dd><strong>{{ fmt(revenue(total.energy)) }}</strong><small>元</small></dd><dd>{{ price == null ? '请填写综合电价' : price + ' 元/kWh' }}</dd></div>
    </dl>
    <div class="pv-split" :class="{ 'pv-reverse': analysis }">
      <section v-if="!analysis" class="solar-surface pv-scene">
        <header class="solar-card-head">
          <h2>电站现场</h2>
          <div v-if="!display && !aggregate" class="business-segments">
            <button v-for="(item,i) in sections" :key="item.name" :aria-pressed="i === section"
              @click="updateRouteQuery({ pvArea: i === 2 ? 'grid' : i === 1 ? 'inverter' : null })">{{ item.name }}</button>
          </div>
          <span v-else>{{ scopeName }} · 光伏阵列</span>
        </header>
        <div class="pv-machine">
          <figure><img :src="'/twin-preview/' + selected.image + '.webp'" :alt="selected.name + '示意图'" />
          </figure>
          <SolarPlantReadings :fields="selected.fields" :gateway="gateway" :display="display" />
        </div>
        <div class="pv-diagnosis" :class="{ running: generating && diagnosis[0] === '发电中' }">
          <b><Gauge :size="16" />{{ diagnosis[0] }}</b>{{ diagnosis[1] }}
        </div>
      </section>
      <section ref="chartPanel" class="solar-surface solar-plot pv-chart">
        <header class="solar-card-head"><h2>{{ zoomRow ? siteDateTime(zoomRow.start).slice(5, hours === 24 ? 16 : 10) : analysis ? period : '近 24 小时' }}出力曲线</h2>
          <button v-if="zoomRow" class="pv-zoom" type="button" @click="zoom = undefined">恢复全时段</button>
          <div v-if="!display" class="business-segments">
            <button v-for="(label,id) in views" :key="id" :aria-pressed="chart === id" :disabled="id === 'benchmark' && !capacity"
              @click="updateRouteQuery({ pvChart: id === defaultChart ? null : id })">{{ label }}</button>
          </div>
        </header>
        <div class="solar-chart-legend"><span v-for="s in series" :key="s.id" :style="{ '--solar-series-color': s.color }"><i />{{ s.name }}</span></div>
        <CompareChart :series="series" :hours="chartHours" :sample-interval="pvStep" :window="chartWindow" :unit="chart === 'irradiance' ? 'W/m²' : 'kW'"
          time-zone="Asia/Shanghai" label="光伏发电与辐照趋势" :loading-message="pending ? '正在读取网关记录…' : undefined"
          :error="error" :empty="!historyAllowed ? '当前账号没有历史读取权限' : error ? '历史读取失败' : '此时段暂无有效采样'" zero-floor />
        <p v-if="error" class="solar-stat-error" role="status">部分测点历史读取失败 <button class="button outline" @click="retry">重试</button></p>
        <p v-else-if="chart === 'benchmark' && capacity">参考功率 = 组件面辐照度 × {{ capacity }} kWp ÷ 1,000</p>
      </section>
      <section v-if="analysis" class="solar-surface pv-performance">
        <header class="solar-card-head"><h2>发电绩效</h2><Sun :size="17" /></header>
        <dl>
          <div v-for="[label,val] in [['系统性能比',total.pr],['逆变效率',total.efficiency],['功率采样覆盖率',total.coverage * 100]] as const" :key="label">
            <dt>{{ label }}</dt><dd>{{ fmt(val) }} %</dd><meter v-if="val != null" min="0" max="100" :value="val" :aria-label="label" />
          </div>
        </dl>
        <details class="pv-formulas"><summary>计算口径</summary>
          <p v-if="today">今日电量来自原始采样，分时明细按 5 分钟趋势估算，合计可能有差异。</p>
          <p>性能比 = 交流发电量 ÷ 辐照参考电量</p><p>逆变效率 = 交流发电量 ÷ 直流输入电量</p><p>仅计两侧同步有效时段</p>
        </details>
      </section>
    </div>
    <SolarDiagnosis v-if="analysis && permitted && historyAllowed"
      :site="site.id" :device="device?.code" :devices="devices" :scope="scopeName" :hours="hours"
      :history="history" :range="range" :periods="report.rows" :samples="samples" :capacity="capacity"
      :rated="rating.ac" :price="price" :performance="assumedPr" :pending="pending" :error="error"
      @select="selectDevice" @locate="zoomTo" />
    <section v-if="multiple" class="solar-surface pv-fleet" aria-label="逆变器清单">
      <header class="solar-card-head"><h2>逆变器清单</h2><span class="solar-source">有功有效 {{ active.length }} / {{ devices.length }} 台</span></header>
      <div class="solar-table-scroll">
        <table class="solar-table">
          <thead><tr><th>设备 / 编号</th><th>网关 / 地址</th><th>状态</th><th>有效测点</th><th>有功 (kW)</th><th>交流额定 (kW)</th>
            <th>今日发电 (kWh)</th><th>今日覆盖</th><th>最近上报</th></tr></thead>
          <tbody>
            <tr v-row-selection v-for="{item,status,day,recovered} in inverterRows" :key="item.code" :data-inverter="item.code">
              <th><button data-row-select type="button" class="pv-zoom" :aria-pressed="device?.code === item.code" @click="selectDevice(item.code)">{{ item.name }}</button><small>{{ item.code }}</small></th>
              <td>{{ item.gatewayId }}<small v-if="item.binding">地址 {{ item.binding.address }}</small></td>
              <td :class="{ 'pv-warning': status !== '在线' }">{{ status }}<small v-if="recovered">含离线补传</small></td>
              <td>{{ item.points.size }} / {{ item.keys.size }}</td><td>{{ gatewayReading(item,'p') }}</td><td>{{ fmt(item.binding?.ratedKw) }}</td>
              <td>{{ fmt(day?.energy) }}</td><td>{{ day ? coverageText(day.coverage) : '—' }}</td>
              <td>{{ item.link?.sentAt ? siteDateTime(item.link.sentAt,true).slice(5) : '—' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>全站曲线仅汇总各台均有有效采样的时段，辐照度{{ plantRating(devices).dc ? '按直流装机加权' : '取各台均值' }}。今日电量按各台实际采样积分相加，覆盖率取各台平均值，缺测不补零。</p>
    </section>
    <section v-if="!analysis && !aggregate" class="solar-surface pv-grid" aria-label="光伏逆变器实时参数">
      <header class="solar-card-head"><h2>{{ display ? '逆变器 · 交流侧' : '关联测点' }}</h2></header>
      <SolarPlantReadings :fields="gridFields" :gateway="gateway" :display="display" />
    </section>
    <section v-if="!display && !permitted" class="solar-surface pv-plan"><p>发电与收益测算 · 当前账号无分析权限</p></section>
    <section v-else-if="!display" class="solar-surface pv-plan">
      <header class="solar-card-head"><h2><Zap :size="16" /> 发电与收益测算</h2>
        <span v-if="remote" class="solar-source" role="status">个人参数 · {{ state === 'reading' ? '读取中' :
          state === 'stale' ? '待核对' : revision ? 'V' + revision : '默认值' }}{{ readOnly ? ' · 只读' : '' }}</span>
        <button v-if="canReuse && trialAllowed" class="button outline" @click="reuseRadiation">采用近 24 小时辐照量与性能比</button>
        <a :href="routeHref('settings', { tab: 'solar' })">测算设置</a>
        <button v-if="remote" type="button" class="button outline" :disabled="state === 'reading'" @click="reload">
          <RefreshCw :size="14" aria-hidden="true" />刷新参数</button>
      </header>
      <p v-if="warning" class="pv-warning" role="alert">{{ warning }}</p>
      <div class="pv-inputs">
        <label v-if="!rating.dc">直流装机（kWp）<input v-model="installed" :readonly="!trialAllowed || simulated" type="number" min="0" placeholder="请输入" /></label>
        <label>峰值日照（h）<input v-model="sunHours" :readonly="!trialAllowed" type="number" min="0" max="24" step="0.1" placeholder="请输入" /></label>
        <label>性能比（%）<input v-model="assumedPr" :readonly="!trialAllowed" type="number" min="0" max="100" step="0.1" :placeholder="total.pr == null ? '请输入' : period + ' ' + fmt(total.pr)" /></label>
        <label>综合电价（元/kWh）<input v-model="tariff" :readonly="!trialAllowed" type="number" min="0" step="0.01" placeholder="请输入" /></label>
        <div><span>预计日发电量</span><b>{{ fmt(projected) }} kWh</b></div>
        <div><span>预计日收益</span><b>{{ fmt(revenue(projected)) }} 元</b></div>
        <div><span>{{ period }}已采集电量收益</span><b>{{ fmt(revenue(total.energy)) }} 元</b></div>
      </div>
      <details class="pv-formulas"><summary>试算口径</summary>
        <p>日发电量 = 直流装机 × 峰值日照 × 性能比，留空采用当期性能比。</p><p>日收益 = 日发电量 × 综合电价，仅供估算。</p>
      </details>
    </section>
    <SiteSolarForecast v-if="analysis && allows('devices.view')" class="solar-surface" :site="site"
      :plant="simulated && rating.dc && rating.ac ? { installedKwp: rating.dc, ratedKw: rating.ac, efficiency: .86 } : undefined" />
    <section v-if="analysis" class="solar-surface">
      <header class="solar-card-head"><h2>{{ period }}发电明细</h2><div class="solar-toolbar">
        <ReportPdfButton :report="pdfReport" :disabled="pending || total.energy == null" />
        <button class="button outline" :disabled="total.energy == null" @click="exportRows"><Download :size="15" />导出 CSV</button>
      </div></header>
      <div class="solar-table-scroll">
        <table class="solar-table"><thead><tr><th>北京时间</th><th>覆盖率</th><th>发电量 (kWh)</th><th>峰值 (kW)</th><th>辐照量 (kWh/m²)</th><th>PR (%)</th><th>逆变效率 (%)</th><th>收益 (元)</th></tr></thead>
          <tbody><tr v-for="r in report.rows" :key="r.start">
            <th><button type="button" class="pv-zoom" :aria-pressed="r === zoomRow" :disabled="!r.peak && r.irradiation == null"
              @click="zoomTo(r.start)">{{ hours === 24 ? siteDateTime(r.start).slice(rolling ? 5 : 11) : siteDate(r.start) }}</button></th><td>{{ coverageText(r.coverage) }}</td>
            <td>{{ fmt(r.energy) }}</td><td>{{ fmt(r.peak?.value) }}</td><td>{{ fmt(r.irradiation,3) }}</td><td>{{ fmt(r.pr) }}</td>
            <td>{{ fmt(r.efficiency) }}</td><td>{{ fmt(revenue(r.energy)) }}</td>
          </tr></tbody>
        </table>
      </div>
    </section>
  </div>
</template>
