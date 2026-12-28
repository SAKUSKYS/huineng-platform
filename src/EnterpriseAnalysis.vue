<script setup lang="ts">
import { vRowSelection } from './rowSelection'
import { computed, ref } from 'vue'
import { ArrowDownUp, Download } from 'lucide-vue-next'
import { analyseSites, analysisDays, channelLabel, channels, checkPricing, examplePricing, modes, rankRows, splitBands, summarize,
  type Mode, type AnalysisRow, type Summary } from './enterpriseAnalysis'
import { downloadReportCsv } from './energy'
import { DAY, siteDate, siteDateTime, tariffKinds } from './energyCalendar'
import { meta, serviceState, type Snapshot } from './enterpriseOperations'

const props = defineProps<{ snapshot: Snapshot }>()
const available = computed(() => analysisDays(props.snapshot))
const start = ref('')
const end = ref('')
const firstDate = computed(() => siteDate(available.value[0]))
const lastDate = computed(() => siteDate(available.value.at(-1)!))
const left = computed(() => start.value || firstDate.value)
const right = computed(() => end.value || lastDate.value)
const from = ref(0)
const until = ref(24)
const mode = ref<Mode>('energy')
const focusKey = ref('')
const focusDay = ref<number>()
const hour = ref<number>()
const descending = ref(true)
const plan = ref(examplePricing())
const changed = computed(() => JSON.stringify(plan.value) !== JSON.stringify(examplePricing()))
const days = computed(() => available.value.filter(day => siteDate(day) >= left.value && siteDate(day) <= right.value))
const error = computed(() => left.value < firstDate.value || right.value > lastDate.value || !days.value.length
  ? '请选择最近七个自然日内连续的起止日期。' : from.value >= until.value ? '当日结束时间需晚于开始时间。' : checkPricing(plan.value))
const rows = computed(() => error.value ? [] : analyseSites(props.snapshot, days.value, from.value, until.value, plan.value))
const ranking = computed(() => rankRows(rows.value, mode.value, descending.value))
const focus = computed(() => rows.value.find(row => row.key === focusKey.value) ?? rows.value.find(row => row.valid) ?? rows.value[0])
const current = computed(() => {
  const daily = focus.value?.daily ?? []
  return daily.find(day => day.day === focusDay.value) ?? [...daily].reverse().find(day => day.valid) ?? daily.at(-1)
})
const hours = computed(() => {
  const slots = current.value?.slots ?? []
  const groups = []
  for (let i = 0; i < slots.length; i += 4) groups.push({ hour: from.value + i / 4, ...summarize(slots.slice(i, i + 4)) })
  return groups
})
const selectedHour = computed(() => hours.value.find(item => item.hour === hour.value) ?? hours.value.find(item => item.valid && item.peak === current.value?.peak) ?? hours.value[0])
const peak = computed(() => Math.max(0, ...hours.value.map(item => Math.abs(item[mode.value] ?? 0))))
const dailyMax = computed(() => Math.max(0, ...rows.value.flatMap(row => row.daily.map(item => Math.abs(item[mode.value] ?? 0)))))
const bands = computed(() => current.value ? splitBands(current.value) : [])
const two = (value: number) => String(value).padStart(2, '0')
const clock = (value?: number) => value == null ? '—' : siteDateTime(value).slice(11)
const fmt = (value?: number | null) => value == null ? '—' : value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
const ratio = (entry: Summary) => entry.valid + ' / ' + entry.slots.length
const size = (entry: Summary, max: number) => (max ? Math.abs(entry[mode.value] ?? 0) * 100 / max : 0) + '%'
const subtitle = computed(() => left.value + ' 至 ' + right.value + ' · 每日 ' + two(from.value) + ':00–' + two(until.value) + ':00 · 北京时间')
const note = '已结束的 15 分钟区间按均功率 × 0.25 小时估算，缺段跳过。区间内缺测时长未知，储能按区间净功率拆分。各项独立试算，未作站间加总。'
function reset() {
  start.value = end.value = ''
  from.value = 0
  until.value = 24
  focusDay.value = hour.value = undefined
}
function choose(row: AnalysisRow, day?: number) {
  focusKey.value = row.key
  focusDay.value = day
  hour.value = undefined
}
function exportCsv() {
  const series = rows.value.map(row => row.slots.map(slot => [channelLabel(row.site, row.channel), siteDateTime(slot.time), slot.kind,
    slot.rate, slot.power, slot.energy, slot.cost, slot.power === null ? '缺测' : '有值']))
  const csv: (string | number | null)[][] = [
    ['多站分析', subtitle.value, changed.value ? '自定义试算电价' : '参考电价', '快照 ' + siteDateTime(props.snapshot.timestamp, true)],
    [note], ['项目', '来源', '有效区间', '总区间', '电量 (kWh)', '峰值 (kW)', '峰值时刻', '试算项', '试算 (元)'],
    ...ranking.value.map(({ row }) => [channelLabel(row.site, row.channel), row.site.source === 'simulation' ? '网关生成' : serviceState[row.site.status],
      row.valid, row.slots.length, row.energy, row.peak, row.peakAt == null ? null : siteDateTime(row.peakAt), channels[row.channel].money, row.cost]),
    [], ['项目', '日期', '有效区间', '总区间', '电量 (kWh)', '峰值 (kW)', '均值 (kW)', '试算 (元)'],
    ...rows.value.flatMap(row => row.daily.map(day => [channelLabel(row.site, row.channel), siteDate(day.day), day.valid, day.slots.length, day.energy, day.peak, day.mean, day.cost])),
    [], ['项目', '区间起点', '时段', '单价 (元/kWh)', '平均功率 (kW)', '电量 (kWh)', '试算 (元)', '状态'], ...series.flat(),
  ]
  downloadReportCsv(csv.map(row => row.map(cell => typeof cell === 'number' ? Number(cell.toFixed(8)) : cell)),
    '多站分析-' + left.value + '-' + right.value + '.csv')
}
</script>

<template>
  <section class="enterprise-analysis" aria-label="多站分析">
    <div class="business-surface analysis-settings">
      <div class="analysis-line">
        <div class="business-segments" aria-label="分析指标">
          <button v-for="(option, key) in modes" :key="key" type="button" :aria-pressed="key === mode" @click="mode = key">{{ option.name }}</button>
        </div>
        <label>起 <input type="date" aria-label="分析起始日期" :min="firstDate" :max="lastDate" :value="left" @change="start = ($event.target as HTMLInputElement).value" /></label>
        <label>止 <input type="date" aria-label="分析截止日期" :min="firstDate" :max="lastDate" :value="right" @change="end = ($event.target as HTMLInputElement).value" /></label>
        <label>每日 <select v-model="from" aria-label="每日开始时间"><option v-for="h in 24" :key="h" :value="h-1">{{ two(h-1) }}:00</option></select></label>
        <label>至 <select v-model="until" aria-label="每日结束时间"><option v-for="h in 24" :key="h" :value="h">{{ two(h) }}:00</option></select></label>
        <button class="ea-button" type="button" @click="reset">近 7 日</button>
        <button class="ea-button ea-download" type="button" :disabled="!rows.some(row => row.valid)" @click="exportCsv"><Download :size="14"/>导出明细 CSV</button>
      </div>
      <details>
        <summary>{{ changed ? '自定义试算电价' : '默认分时电价' }} · 调整单价和峰平谷时段</summary>
        <div class="ea-pricing">
          <div>
            <div class="ea-prices"><b>元 / kWh</b><b v-for="kind in tariffKinds" :key="kind">{{ kind }}</b></div>
            <div v-for="(channel, key) in channels" :key="key" class="ea-prices">
              <span>{{ channel.money }}</span>
              <input v-for="kind in tariffKinds" :key="kind" v-model.number="plan.rates[key][kind]" :aria-label="channel.money + kind + '价'" type="number" min="0" step="0.01" />
            </div>
          </div>
          <div>
            <div v-for="(band, index) in plan.bands" :key="index" class="ea-band">
              <input v-model="band.start" maxlength="5" :aria-label="'第' + (index+1) + '段开始'" /> 至
              <input v-model="band.end" maxlength="5" :aria-label="'第' + (index+1) + '段结束'" />
              <select v-model="band.kind" :aria-label="'第' + (index+1) + '段类型'"><option v-for="kind in tariffKinds" :key="kind">{{ kind }}</option></select>
            </div>
          </div>
          <div><button type="button" class="ea-button" @click="plan = examplePricing()">恢复默认</button><p>本次试算 · 离开重置</p></div>
        </div>
      </details>
      <p v-if="error" role="alert">{{ error }}</p>
    </div>

    <template v-if="focus && current">
      <div class="business-surface">
        <header class="analysis-line">
          <h2>分站排行与日趋势 <small>{{ modes[mode].unit }}</small></h2>
          <span>{{ subtitle }}</span>
          <button type="button" class="ea-button" @click="descending = !descending"><ArrowDownUp :size="14"/>{{ descending ? '从高到低' : '从低到高' }}</button>
        </header>
        <div class="ea-scroll">
          <table>
            <thead><tr><th>排名</th><th>站点 / 方向</th><th>有效区间</th><th>{{ modes[mode].name }}</th>
              <th v-for="day in days" :key="day">{{ siteDate(day).slice(5) }}</th>
            </tr></thead>
            <tbody><tr v-row-selection v-for="{ row, rank } in ranking" :key="row.key" :style="{ '--ea-tone': meta[row.site.profile].tone }" :class="{ focused: focus.key === row.key }">
              <td>{{ rank ?? '—' }}</td>
              <th><button data-row-select type="button" class="ea-name" @click="choose(row)">{{ row.site.name || row.site.id }}
                <small>{{ mode === 'cost' ? channels[row.channel].money : channels[row.channel].label }} {{ row.site.status !== 'online' ? '· ' + serviceState[row.site.status] : '' }}</small>
              </button></th>
              <td>{{ ratio(row) }}</td>
              <td><b>{{ fmt(row[mode]) }}</b></td>
              <td v-for="day in row.daily" :key="day.day" class="ea-cell">
                <button type="button" :aria-label="channelLabel(row.site, row.channel) + ' ' + siteDate(day.day)" :aria-pressed="focus.key === row.key && day.day === current.day"
                  :title="siteDate(day.day) + ' · 有效区间 ' + ratio(day)" @click="choose(row, day.day)">
                  {{ fmt(day[mode]) }}{{ day.valid && !day.complete ? '*' : '' }}
                  <i :style="{ width: size(day, dailyMax) }" />
                </button>
              </td>
            </tr></tbody>
          </table>
        </div>
        <footer>* 部分时段缺测，不参与排名</footer>
      </div>
      <section class="business-surface ea-breakdown" :style="{ '--ea-tone': meta[focus.site.profile].tone }" aria-label="选定站点明细">
        <header class="analysis-line">
          <h2>{{ channelLabel(focus.site, focus.channel) }}</h2>
          <button class="ea-button" type="button" :disabled="current.day === days[0]" @click="choose(focus, current.day - DAY)">前一天</button>
          <b>{{ siteDate(current.day) }}</b>
          <button class="ea-button" type="button" :disabled="current.day === days.at(-1)" @click="choose(focus, current.day + DAY)">后一天</button>
          <span>有效区间 {{ ratio(current) }}</span>
        </header>
        <div class="analysis-line ea-values">
          <span>{{ channels[focus.channel].amount }} <b>{{ fmt(current.energy) }}</b> kWh</span>
          <span>平均功率 <b>{{ fmt(current.mean) }}</b> kW</span>
          <span>区间峰值 <b>{{ fmt(current.peak) }}</b> kW · {{ clock(current.peakAt) }}</span>
          <span>{{ channels[focus.channel].money }} <b>{{ fmt(current.cost) }}</b> 元</span>
        </div>
        <div class="ea-split">
          <div>
            <div v-if="hours.length" class="ea-hours" role="group" aria-label="分小时趋势">
              <button v-for="item in hours" :key="item.hour" :aria-pressed="item.hour === selectedHour?.hour" :aria-label="two(item.hour) + '时 ' + fmt(item[mode]) + modes[mode].unit"
                :title="two(item.hour) + '时 · ' + fmt(item[mode]) + ' ' + modes[mode].unit + ' · ' + ratio(item)" type="button" @click="hour = item.hour">
                <span v-if="!item.valid">—</span>
                <i v-else :class="{ partial: !item.complete }" :style="{ height: size(item, peak) }"></i><small>{{ two(item.hour) }}</small>
              </button>
            </div>
            <p v-else>该时段尚无已结束的采样区间。</p>
            <footer>每小时{{ modes[mode].name }}（{{ modes[mode].unit }}） · 斜纹为部分缺测</footer>
            <div class="ea-scroll">
              <table><thead><tr><th>电价时段</th><th>有效区间</th><th>电量 (kWh)</th><th>占比</th><th>试算 (元)</th></tr></thead>
                <tbody><tr v-for="band in bands" :key="band.kind"><th>{{ band.kind }}</th><td>{{ ratio(band) }}</td><td>{{ fmt(band.energy) }}</td>
                  <td>{{ current.energy && band.energy != null ? fmt(100 * band.energy / current.energy) + '%' : '—' }}</td><td>{{ fmt(band.cost) }}</td></tr></tbody>
              </table>
            </div>
          </div>
          <div v-if="selectedHour" class="ea-scroll">
            <div class="analysis-line"><h3>{{ two(selectedHour.hour) }} 时区间明细</h3><span>{{ fmt(selectedHour[mode]) }} {{ modes[mode].unit }}</span></div>
            <table><thead><tr><th>起点</th><th>元/kWh</th><th>kW</th><th>kWh</th><th>元</th></tr></thead>
              <tbody><tr v-for="slot in selectedHour.slots" :key="slot.time"><th>{{ clock(slot.time) }}</th><td>{{ slot.kind }} {{ slot.rate }}</td>
                <td>{{ fmt(slot.power) }}</td><td>{{ fmt(slot.energy) }}</td><td>{{ fmt(slot.cost) }}</td></tr></tbody>
            </table>
          </div>
        </div>
        <footer>{{ note }}</footer>
      </section>
    </template>
    <p v-else-if="!error">当前组合暂无可分析的站点。</p>
  </section>
</template>

<style scoped src="./enterprise-analysis.css"></style>
