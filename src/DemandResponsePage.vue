<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { Download, RefreshCw, Save } from 'lucide-vue-next'
import LoadAnalysisTabs from './LoadAnalysisTabs.vue'
import LoadProjectionChart from './LoadProjectionChart.vue'
import OpsDialog from './OpsDialog.vue'
import { coverageText, downloadReportCsv, numberText as rounded, type PowerCircuit } from './energy'
import { DAY, siteDate, siteDateTime, siteDayStart } from './energyCalendar'
import { slotLabel, type Power } from './loadPlanning'
import { updateRouteQuery, useMonitorQuery } from './navigation'
import type { HistorySample } from './useMonitoringFeed'
import { assessResponse, basisText, priorDay, readCases, responseError, responsePeriod, responseReadings,
  responseStates, responseStatistics, type ResponseCase, type ScenarioInput } from './demandResponse'

const props = defineProps<{
  circuits: PowerCircuit[]; circuit: PowerCircuit; site: string; storageKey?: string; samples?: HistorySample[]
  latest: number; clock: number; status: string; source: string; pending: boolean; error: boolean
}>()
defineEmits<{ refresh: [] }>()
const query = useMonitorQuery('load-analysis')
const today = computed(() => siteDate(props.latest))
const yesterday = computed(() => priorDay(today.value))
const earliest = computed(() => siteDate(props.latest - 6 * DAY))
const requested = query.value.get('date')
const initial = requested && siteDayStart(requested) !== null && requested >= earliest.value && requested <= today.value ? requested : yesterday.value
const settings = reactive<ScenarioInput>({
  date: initial, from: 28, to: 32, basis: 'mean', compare: priorDay(initial), target: 5, price: 1,
})
const times = Array.from({ length: 49 }, (_, i) => slotLabel(i))
const statistics = ref(query.value.get('view') === 'statistics')
const events = shallowRef<ResponseCase[]>([])
const opened = shallowRef<ResponseCase>()
const storageError = ref('')
const notice = ref('')
const naming = ref(false)
const name = ref('')
const search = ref('')
const state = ref('')
const year = ref('')
const ascending = ref(false)
const input = computed(() => opened.value ?? settings)
const formError = computed(() => {
  if (!opened.value && (!settings.date || settings.date < earliest.value || settings.date > today.value)) return '请选择近七日响应日期'
  if (!opened.value && settings.basis === 'date' && settings.compare < siteDate(props.latest - 7 * DAY)) return '基准日超出近七日历史范围'
  return responseError(input.value)
})
const readings = computed(() => opened.value?.readings ?? (props.samples && !formError.value
  ? responseReadings(props.samples, props.latest, settings.date, settings.basis, settings.compare) : []))
const result = computed(() => !formError.value && readings.value.length === 48 ? assessResponse(input.value, readings.value) : undefined)
const active = computed(() => input.value)
const initialIndex = Number(query.value.get('slot') ?? -1)
const index = ref(initialIndex >= 0 && initialIndex < 48 && Number.isInteger(initialIndex) ? initialIndex : settings.from)
const picked = computed(() => result.value?.slots[index.value])
const table = ref<HTMLElement>()
async function select(i: number) {
  index.value = i
  await nextTick()
  const el = table.value
  const row = el?.querySelector('tr.selected')
  if (!el || !row) return
  const bounds = el.getBoundingClientRect()
  const rect = row.getBoundingClientRect()
  if (rect.top < bounds.top + 36 || rect.bottom > bounds.bottom) el.scrollTop += rect.top - bounds.top - bounds.height / 2
}
watch(() => settings.date, date => {
  if (siteDayStart(date) !== null && settings.compare >= date) settings.compare = priorDay(date)
})
watch(settings, () => { notice.value = '' })
watch([() => settings.from, () => settings.to], () => { void select(settings.from) })

const stats = computed(() => responseStatistics(events.value.filter(e => !year.value || e.date.startsWith(year.value))))
const years = computed(() => Array.from(new Set(events.value.map(item => item.date.slice(0, 4)))).sort().reverse())
const visible = computed(() => stats.value.rows
  .filter(row => (!state.value || row.result.status === state.value) && row.item.name.toLowerCase().includes(search.value.trim().toLowerCase()))
  .sort((a,b) => (a.item.date.localeCompare(b.item.date) || a.item.from - b.item.from) * (ascending.value ? 1 : -1)))
const periods = computed(() => {
  const days = new Map<string, { net: number; target: number }>()
  for (const { item, result: r } of stats.value.counted) {
    const current = days.get(item.date) ?? { net: 0, target: 0 }
    days.set(item.date, { net: current.net + r.net!, target: current.target + r.targetEnergy })
  }
  const peak = Math.max(...[...days.values()].map(row => Math.max(row.target, Math.abs(row.net))))
  return [...days].sort(([a], [b]) => b.localeCompare(a)).map(([date, row]) =>
    ({ date, ...row, width: Math.abs(row.net) / peak * 100, marker: row.target / peak * 100 }))
})
// Keep the direction of small responses that would otherwise display as -0.0 kW.
const numberText = (value?: number | null) => value != null && value !== 0 && Math.abs(value) < 0.05
  ? Math.abs(value) < 0.005 ? value.toPrecision(2) : value.toFixed(2)
  : rounded(value === 0 ? 0 : value)
const rate = (n?: Power) => n == null ? '—' : numberText(n) + '%'
const money = (n?: Power) => n == null ? '—' : n.toFixed(2)
const metrics = computed(() => {
  if (statistics.value) {
    const s = stats.value
    return [
      ['有效方案', s.counted.length + ' / ' + s.rows.length, '个', s.met + ' 个达标'],
      ['目标电量', numberText(s.counted.length ? s.target : null), 'kWh', '不重复时段'],
      ['净响应电量', numberText(s.counted.length ? s.net : null), 'kWh', '综合达成率 ' + rate(s.achievement)],
      ['试算补贴', money(s.counted.length ? s.payout : null), '元', '按各方案单价'],
    ]
  }
  const r = result.value
  return [
    ['响应负荷', numberText(r?.average), 'kW', '目标削减 ' + numberText(active.value.target) + ' kW'],
    ['净响应电量', numberText(r?.net), 'kWh', '目标 ' + numberText(r?.targetEnergy) + ' kWh'],
    ['达成率', numberText(r?.achievement), '%', r ? r.status + ' · 有效 ' + r.valid + '/' + r.period.length + ' 段' : '待测算'],
    ['试算补贴', money(r?.payout), '元', money(active.value.price) + ' 元/kWh · 达标封顶'],
  ]
})
function loadEvents() {
  storageError.value = ''
  events.value = []
  if (!props.storageKey) return
  try { events.value = readCases(localStorage.getItem(props.storageKey)) }
  catch { storageError.value = '无法读取本机响应记录，请检查浏览器存储。' }
}
watch(() => props.storageKey, () => {
  loadEvents()
  naming.value = false
  opened.value = undefined
  year.value = state.value = search.value = notice.value = ''
}, { immediate: true })
function onStorage(e: StorageEvent) {
  if (!e.key || e.key === props.storageKey) loadEvents()
}
onMounted(() => window.addEventListener('storage', onStorage))
onBeforeUnmount(() => window.removeEventListener('storage', onStorage))
function beginSave() {
  name.value = settings.date.slice(5) + ' ' + responsePeriod(settings) + ' 削减 ' + settings.target + ' kW'
  naming.value = true
}
function save() {
  if (!props.storageKey || !name.value.trim() || !result.value || props.pending || props.error) return
  try {
    const prior = readCases(localStorage.getItem(props.storageKey))
    const item: ResponseCase = { ...settings, readings: readings.value, name: name.value.trim(),
      capturedAt: props.latest, savedAt: props.clock }
    const next = [item, ...prior]
    localStorage.setItem(props.storageKey, JSON.stringify(next))
    events.value = next
    naming.value = false
    notice.value = '已保存至本机 · ' + item.name
    year.value = state.value = search.value = ''
  } catch { storageError.value = '未能保存，请检查本机存储空间和已有记录。' }
}
function changeView(value: boolean) {
  statistics.value = value
  updateRouteQuery({ view: value ? 'statistics' : null })
}
function inspect(item: ResponseCase) {
  opened.value = item
  changeView(false)
  void select(item.from)
}
function editAgain() {
  if (opened.value) {
    const { date, from, to, basis, compare, price, target } = opened.value
    Object.assign(settings, { date, from, to, basis, compare, price, target })
  }
  opened.value = undefined
  void select(settings.from)
}
function exportCsv() {
  const common = [props.site, props.source, props.circuit.name, props.circuit.id]
  const header = ['站点', '来源', '回路', '测点', '本机试算方案', '日期（北京时间）', '响应时段', '基线', '削减目标 kW',
    '单价 元/kWh', '状态', '平均响应 kW', '净响应电量 kWh', '达成率 %', '试算补贴 元', '历史截至（北京时间）']
  function fields(s: ScenarioInput, r: ReturnType<typeof assessResponse>, label: string, time: number) {
    return [...common, label, s.date, responsePeriod(s), basisText(s), s.target, s.price,
      r.status, r.average, r.net, r.achievement, r.payout, siteDateTime(time, true)]
  }
  if (statistics.value) {
    downloadReportCsv([[...header, '统计口径'], ...visible.value.map(({ item, result, included, overlap }) =>
      [...fields(item, result, item.name, item.capturedAt), included ? '计入' : overlap ? '时段重叠' : '无效'])], '响应统计-' + props.circuit.id + '.csv')
  } else if (result.value) {
    const base = fields(active.value, result.value, opened.value?.name ?? '当前试算', opened.value?.capturedAt ?? props.latest)
    downloadReportCsv([[...header, '时段', '基线样本日', '基线 kW', '目标负荷 kW', '实绩 kW', '实绩覆盖 %', '削减 kW', '净电量 kWh'],
      ...result.value.period.map(r => [...base, r.label, r.samples, r.baseline, r.target, r.actual, r.coverage * 100, r.reduction,
        r.reduction === null ? null : r.reduction / 2])], '需求响应-' + props.circuit.id + '-' + active.value.date + '.csv')
  }
}
</script>

<template>
  <main class="business-page energy-view response" aria-labelledby="response-title">
    <header class="energy-header">
      <div class="energy-heading">
        <h1 id="response-title">需求响应</h1>
        <LoadAnalysisTabs active="response" :point="circuit.id" :date="active.date" :slot="index" />
      </div>
      <div class="energy-actions">
        <button class="energy-button" :disabled="pending" @click="$emit('refresh')"><RefreshCw :size="15" />刷新</button>
        <button class="energy-button" :disabled="statistics ? !visible.length : !result" @click="exportCsv"><Download :size="15" />导出 CSV</button>
        <button v-if="!statistics && !opened" class="energy-button energy-primary" :disabled="!storageKey || !result || !!storageError || pending || error" @click="beginSave"><Save :size="15" />保存方案</button>
      </div>
    </header>
    <div class="energy-toolbar">
      <div class="energy-filters">
        <div class="business-segments">
          <button :aria-pressed="!statistics" @click="changeView(false)">事件复盘</button>
          <button :aria-pressed="statistics" @click="changeView(true)">响应统计</button>
        </div>
        <label class="energy-field">回路<select :value="circuit.id" @change="updateRouteQuery({ point: ($event.target as HTMLSelectElement).value })">
          <option v-for="item in circuits" :key="item.id" :value="item.id">{{ item.name }}</option>
        </select></label>
        <label v-if="statistics" class="energy-field">年度<select v-model="year">
          <option value="">全部年度</option><option v-for="y in years" :key="y" :value="y">{{ y }} 年</option>
        </select></label>
        <span class="energy-source">本机试算 · 不申报、不下发</span>
      </div>
      <span class="energy-status" :class="{ warn: error }" role="status"><i />{{ status }}</span>
    </div>
    <p v-if="storageError" role="alert" class="warn feedback">{{ storageError }}</p>
    <template v-if="!statistics">
      <div v-if="opened" class="business-surface snapshot">
        <strong>{{ opened.name }}</strong>
        <span>{{ opened.date }} · {{ responsePeriod(opened) }} · 基线 {{ basisText(opened) }}</span>
        <span>历史快照 {{ siteDateTime(opened.capturedAt, true) }}</span>
        <button class="energy-link" @click="changeView(true)">返回统计</button>
        <button class="energy-button" @click="editAgain">复制试算</button>
      </div>
      <div v-else class="business-surface controls">
        <label class="energy-field">响应日<input type="date" v-model="settings.date" :min="earliest" :max="today"></label>
        <label class="energy-field">开始<select v-model="settings.from"><option v-for="(t, i) in times.slice(0,48)" :key="i" :value="i">{{ t }}</option></select></label>
        <label class="energy-field">结束<select v-model="settings.to"><option v-for="(t, i) in times.slice(1)" :key="i" :value="i+1">{{ t }}</option></select></label>
        <label class="energy-field">基线<select v-model="settings.basis">
          <option value="mean">同期均值</option><option value="prior">前日同期</option><option value="date">指定日期</option>
        </select></label>
        <label v-if="settings.basis === 'date'" class="energy-field">基准日<input type="date" v-model="settings.compare"
          :min="siteDate(latest - 7 * DAY)" :max="siteDayStart(settings.date) !== null ? priorDay(settings.date) : yesterday"></label>
        <label class="energy-field">削减目标<input type="number" min="0" step="any" v-model.number="settings.target">kW</label>
        <label class="energy-field">补贴单价<input type="number" min="0" step="any" v-model.number="settings.price">元/kWh</label>
      </div>
      <p class="feedback warn" role="alert" v-if="formError">{{ formError }}</p>
      <p class="feedback" v-else-if="notice && !opened" role="status">{{ notice }} <button class="energy-link" @click="changeView(true)">查看记录</button></p>
      <p class="feedback warn" v-else-if="result && !result.qualified" role="status">
        {{ result.status }} · 仅在响应时段全部结束、实绩完整、各段基线为正时计算达成率及补贴。
      </p>
    </template>
    <section v-if="statistics || result" class="business-surface energy-summary" aria-label="需求响应指标">
      <div class="energy-metric" v-for="[label, value, unit, note] in metrics" :key="label">
        <div><span>{{ label }}</span><strong>{{ value }} <small v-if="value !== '—'">{{ unit }}</small></strong><span class="metric-time">{{ note }}</span></div>
      </div>
    </section>
    <template v-if="statistics">
      <section v-if="periods.length" class="business-surface">
        <header class="energy-panel-head">
          <h2>每日响应电量 <small>kWh</small></h2><span>竖线为目标 · 负值表示用电增加</span>
        </header>
        <div class="daily">
          <div v-for="row in periods" :key="row.date">
            <span>{{ row.date }}</span>
            <div class="track"><i :class="{ negative: row.net < 0 }" :style="{ width: row.width + '%' }" /><b :style="{ left: row.marker + '%' }" /></div>
            <strong>{{ numberText(row.net) }} / {{ numberText(row.target) }}</strong>
          </div>
        </div>
      </section>
      <section class="business-surface detail-table">
        <header class="energy-panel-head"><h2>本机方案 <small>{{ visible.length }} 条</small></h2>
          <div class="energy-filters">
            <label class="energy-field">方案<input type="search" v-model="search" placeholder="按名称查询"></label>
            <label class="energy-field">状态<select v-model="state"><option value="">全部</option>
              <option v-for="s in responseStates" :key="s">{{ s }}</option>
            </select></label>
          </div>
        </header>
        <div class="report-table-scroll">
          <table class="report-table">
            <thead><tr><th>方案名称</th><th><button class="energy-link" @click="ascending = !ascending">日期 {{ ascending ? '↑' : '↓' }}</button></th><th>时段</th>
              <th>目标 kW</th><th>响应 kW</th><th>净电量 kWh</th><th>达成率</th><th>试算补贴 元</th><th>状态</th><th>统计</th></tr></thead>
            <tbody>
              <tr v-for="({ item, result: r, included, overlap }, i) in visible" :key="i" @click="inspect(item)">
                <th><button class="energy-link" :title="item.name"><SearchHit :text="item.name" :query="search" /></button></th><td>{{ item.date }}</td><td>{{ responsePeriod(item) }}</td>
                <td>{{ numberText(item.target) }}</td><td>{{ numberText(r.average) }}</td><td>{{ numberText(r.net) }}</td>
                <td>{{ rate(r.achievement) }}</td><td>{{ money(r.payout) }}</td><td :class="r.met ? 'ok' : 'warn'">{{ r.status }}</td>
                <td>{{ included ? '计入' : overlap ? '重叠' : '排除' }}</td>
              </tr>
            </tbody>
          </table>
          <p v-if="!visible.length" class="energy-empty">{{ events.length ? '没有匹配的方案' : '当前回路暂无方案，可在事件复盘中保存试算。' }}</p>
        </div>
      </section>
      <p class="energy-note">按回路和年度汇总 · 重叠方案仅计最新有效整单 · 名称和状态只筛选明细与导出</p>
    </template>
    <template v-else-if="result && picked">
      <div class="energy-grid">
        <section class="business-surface plot" data-route-motion="off">
          <LoadProjectionChart :slots="result.slots" :index="index" :selection="circuit.id + active.date + active.basis" :baseline="readings.map(r => r.baseline)" :period="active" @select="select" />
        </section>
        <section class="business-surface details">
          <header class="energy-panel-head"><h2>时段核对 <small>{{ picked.label }}</small></h2>
            <span :class="{ warn: picked.exceeded }">{{ !picked.active ? '响应外' : picked.reduction === null ? '不可比' : picked.exceeded ? '未达标' : '已达标' }}</span>
          </header>
          <dl>
            <div><dt>基线依据</dt><dd>{{ basisText(active) }}{{ active.basis === 'mean' ? ' · ' + picked.samples + '/5 天' : '' }}</dd></div>
            <div><dt>基线负荷</dt><dd>{{ numberText(picked.baseline) }} kW</dd></div>
            <div><dt>目标负荷</dt><dd>{{ numberText(picked.target) }} kW</dd></div>
            <div><dt>实绩负荷</dt><dd>{{ numberText(picked.actual) }} kW</dd></div>
            <div><dt>实绩覆盖</dt><dd>{{ coverageText(picked.coverage) }}</dd></div>
            <div><dt>负荷削减</dt><dd>{{ numberText(picked.reduction) }} kW</dd></div>
            <div><dt>时段达成率</dt><dd>{{ picked.active && picked.reduction !== null ? rate(picked.reduction / active.target * 100) : '—' }}</dd></div>
          </dl>
        </section>
      </div>
      <section class="business-surface detail-table">
        <header class="energy-panel-head">
          <h2>分时响应 <small>{{ active.date }} · {{ responsePeriod(active) }}</small></h2>
          <span>底部橙线标出未达标时段 · 整体按时段净值评估</span>
        </header>
        <div ref="table" class="report-table-scroll">
          <table class="report-table">
            <thead><tr><th>时段</th><th>基线 kW</th><th>目标负荷 kW</th><th>实绩 kW</th><th>削减 kW</th><th>净电量 kWh</th><th>达成率</th><th>状态</th></tr></thead>
            <tbody>
              <tr v-for="s in result.period" :key="s.index" :class="{ selected: index === s.index }" @click="select(s.index)">
                <th><button class="energy-link" :aria-pressed="index === s.index">{{ s.label }}</button></th>
                <td>{{ numberText(s.baseline) }}</td><td>{{ numberText(s.target) }}</td><td>{{ numberText(s.actual) }}</td>
                <td>{{ numberText(s.reduction) }}</td><td>{{ numberText(s.reduction === null ? null : s.reduction / 2) }}</td>
                <td>{{ s.reduction === null ? '—' : rate(s.reduction / active.target * 100) }}</td>
                <td :class="s.exceeded ? 'warn' : s.reduction !== null ? 'ok' : ''">{{ !s.complete ? '待结束' : s.actual === null ? '缺测' :
                  s.reduction === null ? '基线无效' : s.exceeded ? '未达标' : '已达标' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
      <p class="energy-note">试算规则 · 同期均值取响应日前第 2 至 6 天，至少两天完整。削减量按基线减实绩，反送按零用电。净响应电量达到目标后按目标电量 × 单价试算，未达标为零。仅供复盘。</p>
    </template>
    <OpsDialog v-if="naming" title="保存响应方案" :subtitle="circuit.name + ' · ' + settings.date + ' · ' + responsePeriod(settings)" @close="naming = false">
      <form @submit.prevent="save">
        <label class="energy-field">方案名称<input v-model="name" required maxlength="48"></label>
        <p>保留当次基线、实绩和试算参数，仅在本机当前账号可见。不会申报或下发。</p>
        <p v-if="storageError" class="warn" role="alert">{{ storageError }}</p>
        <footer><button class="energy-button" type="button" @click="naming = false">取消</button>
          <button class="energy-button energy-primary" :disabled="!name.trim()">保存快照</button></footer>
      </form>
    </OpsDialog>
  </main>
</template>

<style scoped>
.energy-heading { gap: 12px; }
.snapshot, .controls { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 14px; padding: 10px 12px; margin-bottom: var(--business-section-gap); }
.snapshot { color: var(--energy-soft); }
.snapshot strong { color: var(--energy-text); overflow-wrap: anywhere; }
.snapshot .energy-link { margin-left: auto; }
.controls select { min-width: 86px; }
.controls input[type=number] { width: 80px; }
.controls :is(select,input) { min-height: 32px; }
.feedback { padding: 4px 0 10px; font-size: 12px; color: var(--energy-accent); overflow-wrap: anywhere; }
.response .warn { color: var(--energy-warning); }
.response .ok { color: var(--energy-success); }
.energy-grid { grid-template-columns: minmax(0, 1fr) clamp(284px, 29%, 400px); align-items: stretch; }
.energy-metric { padding: 12px 14px; }
.energy-metric strong { font-size: clamp(22px, 2vw, 29px); }
.plot { min-width: 0; }
dl { margin: 0 12px; }
dl div { min-height: 35px; border-bottom: 1px solid var(--energy-rule); display: flex; align-items: center; justify-content: space-between; }
dl div:last-child { border-bottom: 0; }
dd { margin: 0; }
dt { color: var(--energy-soft); font-size: 12px; }
.detail-table { margin-top: var(--business-section-gap); overflow: hidden; }
.report-table-scroll { max-height: 330px; }
.report-table :is(td, th) { text-align: right; padding: 5px 11px; white-space: nowrap; height: 34px; }
.report-table th:first-child { text-align: left; }
.report-table thead th { position: sticky; top: 0; z-index: 1; background: var(--theme-surface-muted); }
.report-table tbody tr { cursor: pointer; }
.report-table .selected { background: var(--energy-hover); box-shadow: inset 3px 0 var(--energy-accent); }
.energy-link { background: none; border: 0; padding: 0; }
tbody .energy-link { display: block; max-width: 210px; overflow: hidden; text-overflow: ellipsis; }
.daily { max-height: 190px; overflow: auto; padding: 6px 14px; }
.daily > div { display: grid; grid-template-columns: 86px minmax(0, 1fr) max-content; align-items: center; gap: 12px; min-height: 32px; }
.daily strong { min-width: 115px; text-align: right; }
.track { height: 8px; background: var(--energy-row); position: relative; }
.track i { display: block; height: 100%; background: var(--energy-chart); }
.track .negative { background: var(--energy-warning); }
.track b { position: absolute; top: -3px; height: 14px; width: 2px; background: var(--energy-text); }
form { display: grid; gap: 16px; }
form input { flex: 1; max-width: none !important; }
form p { color: var(--energy-soft); }
footer { display: flex; justify-content: flex-end; gap: 8px; }
@media (max-width: 960px) {
  .energy-grid { grid-template-columns: minmax(0, 1fr); }
  .energy-heading { gap: 4px; }
}
</style>
