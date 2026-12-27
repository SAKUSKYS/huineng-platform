<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Download } from 'lucide-vue-next'
import { coverageText, downloadReportCsv, HOUR, type EnergyHours, type Span } from './energy'
import { siteDate, siteDateTime } from './energyCalendar'
import type { HistorySample } from './useMonitoringFeed'
import type { ComparisonBook } from './tariffComparison'
import { exchangeRows, sumExchange, exchangeDays, exchangeCsv, parseSalePrice, sides, type Direction, type Side } from './tariffExchange'

const props = defineProps<{
  samples: HistorySample[]; hours: EnergyHours; span: Span; book: ComparisonBook; point: string; source: string; stale: boolean
}>()
const direction = ref<Direction>(1)
const raw = ref('')
const price = computed(() => parseSalePrice(raw.value))
const invalid = computed(() => Number.isNaN(price.value))
const sale = computed(() => invalid.value ? null : price.value)
const rows = computed(() => exchangeRows(props.samples, props.hours, props.span, props.book, direction.value))
const total = computed(() => sumExchange(rows.value, sale.value))
const replay = computed(() => props.samples.some(s => s.backfilled))
const sourceState = computed(() => [props.source, props.point, props.stale && '上次快照', replay.value && '含补传'].filter(Boolean).join(' · '))
const label = { current: '当前', alternative: '备选' }
const side = ref<Side>('current')
const date = ref('')
const band = ref('')
watch([side, date, () => props.book], () => { band.value = '' })
watch(() => [props.hours, props.point], () => { date.value = band.value = '' })
watch(() => props.point, () => { direction.value = 1; raw.value = '' })
const days = computed(() => exchangeDays(rows.value).map(day => ({ ...day, ...sumExchange(day.rows, sale.value) })))
watch(days, items => {
  if (date.value && !items.some(item => item.date === date.value)) date.value = ''
})
const profile = computed(() => {
  const groups = new Map<number, typeof rows.value>()
  for (const row of rows.value) {
    const hour = Math.floor(row.start / HOUR)
    if (!groups.has(hour)) groups.set(hour, [])
    groups.get(hour)!.push(row)
  }
  return [...groups.values()].map(group => ({
    start: group[0].start, end: group[group.length - 1].end, ...sumExchange(group, null),
  }))
})
const volumeMax = computed(() => Math.max(...profile.value.flatMap(g => [g.purchased ?? 0, g.sent ?? 0]), 1e-9))
const largest = computed(() => Math.max(...days.value.flatMap(day => [day.purchased ?? 0, day.sent ?? 0]), 1e-9))
const period = computed(() => days.value.find(d => d.date === date.value)?.rows ?? rows.value)
const bands = computed(() => [...new Set(period.value.map(r => r[side.value].kind))])
watch(bands, items => {
  if (band.value && !items.some(level => level === band.value)) band.value = ''
})
const detail = computed(() => period.value.filter(r => !band.value || r[side.value].kind === band.value).map(row =>
  ({ ...row, rate: row[side.value], amount: sumExchange([row], sale.value) })))
const subtotal = computed(() => sumExchange(detail.value, sale.value))
const currency = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const energy = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 })
const money = (v: number | null) => v == null ? '—' : currency.format(Math.abs(v) < .005 ? 0 : v)
const kwh = (v: number | null) => v == null ? '—' : energy.format(Math.abs(v) < .0005 ? 0 : v)
const rate = (v: number | null) => v == null ? '—' : v.toFixed(5)
function periodText(r: Span) {
  const end = siteDate(r.start) === siteDate(r.end) ? siteDateTime(r.end, true).slice(11) : '24:00:00'
  return siteDateTime(r.start, true).slice(5) + ' – ' + end
}
function download() {
  if (invalid.value || !total.value.covered) return
  downloadReportCsv(exchangeCsv(rows.value, sale.value, direction.value, sourceState.value),
    '购售电测算-' + props.point + '-' + siteDate(props.span.end - 1) + '.csv')
}
</script>

<template>
  <div class="exchange">
    <div class="energy-toolbar">
      <div class="energy-filters">
        <label class="energy-field">功率方向
          <select v-model="direction" aria-label="购电方向"><option :value="1">正值购电</option><option :value="-1">负值购电</option></select>
        </label>
        <label class="energy-field">售电价（元/kWh）
          <input v-model="raw" aria-label="售电价（元/kWh）" inputmode="decimal" maxlength="15" placeholder="暂不计价" :aria-invalid="invalid" />
        </label>
        <span v-if="invalid" role="alert" class="warn">最多 5 位整数、8 位小数</span>
        <span v-else-if="total.sent && sale === null" class="warn" role="status">售电价待填 · 净费用待算</span>
      </div>
      <button class="energy-button" type="button" :disabled="invalid || !total.covered" @click="download">
        <Download :size="14" />导出购售电明细
      </button>
    </div>
    <section class="business-surface summary" aria-label="购售电测算">
      <div class="volume">
        <div><span>购电量 / kWh</span><strong class="in">{{ kwh(total.purchased) }}</strong></div>
        <div><span>送出量 / kWh</span><strong class="out">{{ kwh(total.sent) }}</strong></div>
        <div><span>净购电量 / kWh</span><strong>{{ kwh(total.energy) }}</strong></div>
        <div><span>售电收益 / 元</span><strong>{{ money(total.revenue) }}</strong></div>
      </div>
      <div class="status">
        <span>{{ sourceState }}</span>
        <span :class="{ warn: total.coverage < 1 }">有效覆盖 {{ coverageText(total.coverage) }}{{ !total.covered ? ' · 无有效区间' : total.coverage < 1 ? ' · 缺测未计' : '' }}</span>
      </div>
    </section>
    <div class="comparison">
      <section class="business-surface daily">
        <header class="head"><h2>每日流向</h2><span>kWh</span>
          <button type="button" class="range" :aria-pressed="!date" @click="date = ''">全部日期</button>
        </header>
        <div class="flow columns"><span>日期</span><span class="in">购电</span><span></span><span class="out">送出</span><span>覆盖率</span></div>
        <button v-for="d in days" :key="d.date" class="flow" type="button" :aria-pressed="date === d.date"
          @click="date = date === d.date ? '' : d.date">
          <time :datetime="d.date">{{ d.date.slice(5) }}</time>
          <b>{{ kwh(d.purchased) }}</b>
          <span class="tracks" aria-hidden="true"><i :style="{ width: 100 * (d.purchased ?? 0) / largest + '%' }"></i>
            <i :style="{ width: 100 * (d.sent ?? 0) / largest + '%' }"></i></span>
          <b>{{ kwh(d.sent) }}</b>
          <span :class="{ warn: d.coverage < 1 }">{{ coverageText(d.coverage) }}</span>
        </button>
        <div v-if="hours === 24 && profile.length" class="hourly">
          <div><span>逐时电量 / kWh</span><span class="in">↑ 购电</span><span class="out">↓ 送出</span></div>
          <div class="exchange-bars" role="img" aria-label="按小时对比购电量与送出量">
            <span v-for="g in profile" :key="g.start" :class="{ gap: g.coverage < 1 }"
              :title="periodText(g) + ' · 购电 ' + kwh(g.purchased) + ' kWh · 送出 ' + kwh(g.sent) + ' kWh · 覆盖 ' + coverageText(g.coverage)">
              <i :style="{ height: 50 * (g.purchased ?? 0) / volumeMax + '%' }"></i>
              <i :style="{ height: 50 * (g.sent ?? 0) / volumeMax + '%' }"></i>
            </span>
          </div>
          <div class="ticks"><span>{{ siteDateTime(span.start).slice(11) }}</span>
            <span v-if="total.coverage < 1">斜纹 · 覆盖不足</span><span>{{ siteDateTime(span.end).slice(11) }}</span></div>
        </div>
      </section>
      <section class="business-surface costs">
        <header class="head"><h2>全时段费用</h2><span>元</span></header>
        <table>
          <thead><tr><th>费用项目</th><th v-for="key in sides" :key="key">{{ label[key] }}方案</th></tr></thead>
          <tbody>
            <tr><th>分时购电费</th><td v-for="key in sides" :key="key">{{ money(total[key].expense) }}</td></tr>
            <tr><th>购电均价 <small>元/kWh</small></th><td v-for="key in sides" :key="key">{{ rate(total[key].average) }}</td></tr>
            <tr class="net"><th>净费用</th><td v-for="key in sides" :key="key">{{ money(total[key].net) }}</td></tr>
            <tr><th>同价净计</th><td v-for="key in sides" :key="key">{{ money(total[key].samePrice) }}</td></tr>
            <tr><th>净费用 − 同价净计</th><td v-for="key in sides" :key="key">{{ money(total[key].difference) }}</td></tr>
            <tr v-if="total.sent"><th>抵平购电费的售电价 <small>元/kWh</small></th>
              <td v-for="key in sides" :key="key">{{ rate(total[key].breakEven) }}</td>
            </tr>
            <tr v-if="total.sent"><th>与同价净计等效的售电价 <small>元/kWh</small></th>
              <td v-for="key in sides" :key="key">{{ rate(total[key].equivalent) }}</td>
            </tr>
          </tbody>
        </table>
        <p class="note">同价净计按各时段购电价抵扣送出量。净费用按填写的统一售电价抵扣。</p>
      </section>
    </div>
    <section class="business-surface details">
      <header class="head">
        <h2>{{ date || '全时段' }}明细</h2>
        <div class="business-segments" role="group" aria-label="明细电价方案">
          <button v-for="key in sides" :key="key" type="button" :aria-pressed="side === key" @click="side = key">{{ label[key] }}方案</button>
        </div>
        <div class="business-segments" role="group" aria-label="电价档位">
          <button v-for="level in ['', ...bands]" :key="level" type="button" :aria-pressed="band === level" @click="band = level">{{ level || '全部档位' }}</button>
        </div>
      </header>
      <div class="overflow" role="region" tabindex="0" aria-label="购售电时段明细">
        <table>
          <thead><tr><th>时段（北京）</th><th>规则 / 档</th><th>元/kWh</th><th>购电 kWh</th><th>送出 kWh</th><th>购电费 / 元</th><th>收益 / 元</th><th>净费用 / 元</th><th>覆盖率</th></tr></thead>
          <tbody>
            <tr v-for="r in detail" :key="r.start">
              <th scope="row">{{ periodText(r) }}</th><td>{{ r.rate.rule.name }} · {{ r.rate.kind }}</td><td>{{ r.rate.price }}</td>
              <td>{{ kwh(r.purchased) }}</td><td>{{ kwh(r.sent) }}</td><td>{{ money(r.amount[side].expense) }}</td>
              <td>{{ money(r.amount.revenue) }}</td><td>{{ money(r.amount[side].net) }}</td>
              <td :class="{ warn: r.amount.coverage < 1 }">{{ coverageText(r.amount.coverage) }}</td>
            </tr>
          </tbody>
          <tfoot><tr><th colspan="3">所列合计</th><td>{{ kwh(subtotal.purchased) }}</td><td>{{ kwh(subtotal.sent) }}</td>
            <td>{{ money(subtotal[side].expense) }}</td><td>{{ money(subtotal.revenue) }}</td>
            <td>{{ money(subtotal[side].net) }}</td><td>{{ coverageText(subtotal.coverage) }}</td>
          </tr></tfoot>
        </table>
      </div>
    </section>
    <p class="note">送出按反向功率积分，实际可结算电量以并网计量为准。间隔超过 {{ hours === 24 ? 4 : 24 }} 分钟不计，汇总后舍入。</p>
  </div>
</template>

<style scoped src="./energy.css"></style>
<style scoped src="./tariffExchange.css"></style>
