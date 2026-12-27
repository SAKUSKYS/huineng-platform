<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ArrowRight, Download } from 'lucide-vue-next'
import { downloadReportCsv, type EnergyHours, type Span } from './energy'
import { siteDateTime, siteDayStart } from './energyCalendar'
import { demandWindow } from './demandAnalysis'
import type { HistorySample } from './useMonitoringFeed'
import type { ComparisonBook } from './tariffComparison'
import { shiftCsv, shiftError, shiftPlan, shiftWindows, shiftWeek, shiftSchedule, scheduleLabel, quarterLabel, type ShiftTerms } from './tariffShift'

const props = defineProps<{
  samples: HistorySample[]; hours: EnergyHours; span: Span; book: ComparisonBook
  point: string; source: string; stale: boolean
}>()
const side = ref<keyof ComparisonBook>('current')
const mode = ref<ShiftTerms['mode']>('spread')
const defaults = () => ({ ratio: '20', power: '', limit: '', unitCost: '0' })
const form = reactive(defaults())
const schedule = reactive(shiftSchedule())
const ranges = [['out','移出'],['into','移入']] as const
const boundaries = [[0,'开始'],[1,'结束']] as const
const fields = [
  ['ratio', '可移比例 / %', '0 至 100'],
  ['power', '可移功率 / kW', '按比例'],
  ['limit', '移入上限 / kW', '当日观测峰值'],
  ['unitCost', '移峰成本（元/kWh）', '请输入成本'],
] as const
const decimal = (v: string) => /^(?:\d+\.?\d*|\.\d+)$/.test(v.trim()) ? Number(v) : NaN
const optional = (v: string) => v.trim() === '' ? null : decimal(v)
const terms = computed<ShiftTerms>(() => ({
  ratio: decimal(form.ratio), power: optional(form.power), limit: optional(form.limit),
  unitCost: decimal(form.unitCost), mode: mode.value, schedule,
}))
const windows = computed(() => shiftWindows(props.samples, props.hours, props.span, props.book, side.value))
const error = computed(() => !windows.value ? '采样时间重复或乱序，请刷新历史' : shiftError(terms.value))
const plan = computed(() => windows.value && !props.stale ? shiftPlan(windows.value, terms.value) : null)
const date = ref('')
const active = computed(() => plan.value?.days.find(d => d.date === date.value) ??
  plan.value?.days.reduce((a,b) => b.net > a.net || b.net === a.net && b.slots.length > a.slots.length ? b : a, plan.value.days[0]))
const selected = ref<number>()
const preview = computed(() => active.value?.slots.find(r => r.start === selected.value))
function stepBar(event: KeyboardEvent, direction: number) {
  const button = event.currentTarget as HTMLButtonElement
  const next = direction > 0 ? button.nextElementSibling : button.previousElementSibling
  if (next instanceof HTMLButtonElement) next.focus()
}
const axis = computed(() => Math.max(active.value?.peak ?? 0, .01))
const replay = computed(() => props.samples.some(s => s.backfilled))
const sourceLabel = computed(() => props.source + (replay.value ? ' · 含离线补传' : ''))
const reason = computed(() => {
  const day = active.value
  if (!day?.slots.length) return '当天没有完整的正向用电窗口'
  if (!day.enabled) return '当日未安排作业'
  if (day.spread === null) return '指定作业时段内缺少可配对的窗口'
  if (day.spread <= terms.value.unitCost + 1e-9) return '当天最大价差未超过移峰成本'
  return '现有负荷及移入上限下，没有可节省电费的组合'
})
const money = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const fmt = (n?: number | null) => n == null ? '—' : money.format(n)
const clock = (t: number) => siteDateTime(t).slice(11)
const range = (t: number) => clock(t) + '–' + (clock(t + demandWindow) === '00:00' ? '24:00' : clock(t + demandWindow))
const left = (date: string, start: number) => (start - siteDayStart(date)!) / demandWindow * 100 / 96 + '%'
watch(() => [props.point, props.hours, side.value], () => { date.value = '' })
watch(() => active.value?.date, () => { selected.value = undefined })
function reset() {
  Object.assign(form, defaults())
  Object.assign(schedule, shiftSchedule())
  mode.value = 'spread'
  date.value = ''
}
function download() {
  if (plan.value?.count) downloadReportCsv(shiftCsv(plan.value, terms.value, side.value, props.span, props.point, sourceLabel.value),
    '日内移峰-' + props.point + '-' + props.hours + 'h.csv')
}
</script>

<template>
  <div class="tariff-shift">
    <div class="shift-head">
      <div class="business-segments" role="group" aria-label="移峰电价">
        <button :aria-pressed="side === 'current'" @click="side = 'current'">当前电价</button>
        <button :aria-pressed="side === 'alternative'" @click="side = 'alternative'">备选电价</button>
      </div>
      <span v-if="plan" :class="{ warn: plan.missing || plan.reverse }" role="status">
        纳入 {{ plan.count }} / {{ plan.total }} 窗口 · 缺测 {{ plan.missing }} · 含反送 {{ plan.reverse }}{{ replay ? ' · 含离线补传' : '' }}
      </span>
      <button class="shift-export" :disabled="!plan?.count" @click="download"><Download :size="14" />导出移峰明细</button>
    </div>
    <div class="shift-summary business-surface" aria-live="polite">
      <div><span>移峰电量 / kWh</span><strong>{{ fmt(plan?.count ? plan.moved : null) }}</strong></div>
      <div><span>原电量费 / 元</span><strong>{{ fmt(plan?.before) }}</strong></div>
      <div><span>调整后含成本 / 元</span><strong>{{ fmt(plan?.after) }}</strong></div>
      <div><span>净节省 / 元</span><strong :class="{ gain: plan?.net }">{{ fmt(plan?.net) }}</strong></div>
    </div>

    <div class="shift-workspace">
      <section class="business-surface">
        <header><h2>移峰条件</h2><button class="reset" @click="reset">重置</button></header>
        <div class="shift-form">
          <label class="wide">移峰范围
            <select v-model="mode"><option value="spread">日内全部价差</option><option value="peak-valley">尖峰、峰 → 谷、深谷</option></select>
          </label>
          <label v-for="[key, name, hint] in fields" :key="key">{{ name }}
            <input v-model="form[key]" type="text" inputmode="decimal" :placeholder="hint" maxlength="14" />
          </label>
        </div>
        <details class="work-hours">
          <summary>作业时段 <span>{{ scheduleLabel(schedule) }}</span></summary>
          <div role="group" aria-label="每周作业日" class="week">
            <button v-for="(name,i) in shiftWeek" :key="name" :aria-label="'周'+name" :aria-pressed="schedule.weekdays[i]"
              @click="schedule.weekdays[i] = !schedule.weekdays[i]">{{ name }}</button>
          </div>
          <div v-for="[key,label] in ranges" :key="key" class="work-range">
            <span>{{ label }}</span>
            <select v-for="[i,suffix] in boundaries" :key="i" v-model.number="schedule[key][i]" :aria-label="label+suffix">
              <option v-for="n in (96+i)" :key="n" :value="n-1">{{ quarterLabel(n-1) }}</option>
            </select>
          </div>
          <small>允许跨零点，按北京时间同一自然日配对。</small>
        </details>
        <p v-if="error" class="warn" role="alert">{{ error }}</p>
        <p>以窗口最低负荷计可移比例。移入后不超过当日观测峰值及设定上限。</p>
        <div class="spread"><span>价差收益 <b>{{ fmt(plan?.gross) }}</b></span><span>移峰成本 <b>{{ fmt(plan?.cost) }}</b></span>
          <span v-if="plan?.breakEven != null">已配对电量盈亏平衡成本 <b>{{ plan.breakEven.toFixed(4) }} 元/kWh</b></span>
        </div>
      </section>
      <section class="business-surface">
        <header>
          <h2>日内负荷 <small>15 分钟均值 · kW</small></h2>
          <select v-if="active" aria-label="移峰日期" :value="active.date" @change="date = ($event.target as HTMLSelectElement).value">
            <option v-for="d in plan?.days" :key="d.date" :value="d.date">{{ d.date }} · {{ d.slots.length }}/{{ d.total }}</option>
          </select>
        </header>
        <div v-if="active?.slots.length" class="shift-profile">
          <div class="day-meta">
            <span>峰值 <b>{{ fmt(active.peak) }} → {{ fmt(active.afterPeak) }}</b></span>
            <span>移峰 <b>{{ fmt(active.moved) }} kWh</b></span>
            <span>当日净节省 <b class="gain">{{ fmt(active.net) }} 元</b></span>
          </div>
          <div class="bars" role="group" :aria-label="active.date + ' 日内负荷'">
            <div v-for="f in [0,.5,1]" :key="f" class="guide" :style="{bottom:f*100+'%'}"><span>{{ fmt(f*axis) }}</span></div>
            <button v-for="r in active.slots" :key="r.start" :style="{ left: left(active.date,r.start) }"
              :class="{ selected: selected === r.start }" :tabindex="r === (preview ?? active.slots[0]) ? 0 : -1"
              @keydown.right.prevent="stepBar($event,1)" @keydown.left.prevent="stepBar($event,-1)"
              :aria-label="range(r.start)+' '+fmt(r.kw)+' 至 '+fmt(r.kw+r.delta)+' kW'"
              @mouseenter="selected=r.start" @focus="selected=r.start" @click="selected=r.start">
              <i :style="{ height:Math.min(r.kw, r.kw+r.delta)/axis*100+'%' }"></i>
              <i v-if="r.delta" :class="r.delta > 0 ? 'add' : 'cut'" :style="{
                bottom:Math.min(r.kw, r.kw+r.delta)/axis*100+'%',height:Math.abs(r.delta)/axis*100+'%' }"></i>
            </button>
            <span v-for="h in [0,6,12,18,24]" :key="h" class="hour" :style="{left:h/24*100+'%'}">{{ String(h).padStart(2,'0') }}:00</span>
          </div>
          <div class="legend">
            <span><i></i>保留</span><span><i class="cut"></i>移出</span><span><i class="add"></i>移入</span>
            <b v-if="preview">{{ range(preview.start) }} · {{ preview.band }} · {{ fmt(preview.kw) }} → {{ fmt(preview.kw+preview.delta) }} kW</b>
            <span v-else>{{ active.slots[0].rule }}</span>
          </div>
        </div>
        <p v-else class="empty" role="status">{{ stale ? '历史或电价已失效，刷新后重新测算' : error || '暂无完整的正向用电窗口' }}</p>
      </section>
    </div>

    <section v-if="active" class="business-surface">
      <header><h2>时段配对 <small>{{ active.date }}</small></h2><span>{{ active.pairs.length }} 组 · 北京时间</span></header>
      <div v-if="active.pairs.length" class="shift-scroll" role="region" aria-label="移峰配对明细" tabindex="0">
        <table>
          <thead><tr><th>移出窗口</th><th></th><th>移入窗口</th><th>价差（元/kWh）</th><th>功率 / kW</th><th>电量 / kWh</th><th>净节省 / 元</th></tr></thead>
          <tbody>
            <tr v-for="p in active.pairs" :key="p.from.start+'-'+p.to.start">
              <td>{{ range(p.from.start) }} <small>{{ p.from.band }}</small></td>
              <td><ArrowRight :size="14"/></td>
              <td>{{ range(p.to.start) }} <small>{{ p.to.band }}</small></td>
              <td>{{ (p.from.price - p.to.price).toFixed(4) }}</td>
              <td>{{ fmt(p.kw) }}</td><td>{{ fmt(p.kwh) }}</td><td class="gain">{{ fmt(p.net) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else role="status">{{ reason }}</p>
    </section>
    <p class="shift-note">仅计完整正向窗口，采样间隔不超过 5 分钟。同日可提前或延后，按 15 分钟等功率转移。原费、收益和成本各自汇总至分。未计基本电费及力调，不下发设备。</p>
  </div>
</template>
<style scoped src="./tariffShift.css"></style>
