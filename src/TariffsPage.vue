<script setup lang="ts">
import './business-page.css'
import { computed, ref, watch } from 'vue'
import { ChevronDown, ChevronRight, Download, RefreshCw, SlidersHorizontal } from 'lucide-vue-next'
import type { Point } from './model'
import { readPreferences } from './observingPreferences'
import { canOpen } from './permissions'
import { platformRouteRestriction } from './platformAuthorization'
import { updateRouteQuery } from './navigation'
import { useMonitorQuery } from './useMonitoringFeed'
import { useEnergyHistory } from './useEnergyHistory'
import { circuitList, coverageText, downloadReportCsv, filterHref, HOUR, numberText, readHours, type Span } from './energy'
import { defaultPlan, siteDate, siteDateTime, tariffKinds } from './energyCalendar'
import { compareTariffs, comparisonCsv, fromStation, levels, rulePeriod, summarize, timeGroups, type ComparisonBook, type Segment } from './tariffComparison'
import { useTariffRecord } from './useTariffRecord'
import OpsDialog from './OpsDialog.vue'
import TariffEditor from './TariffEditor.vue'
import ElectricityBill from './ElectricityBill.vue'
import ElectricityYear from './ElectricityYear.vue'
import TariffExchange from './TariffExchange.vue'
import TariffShift from './TariffShift.vue'

const props = defineProps<{ points: Point[]; timestamp?: number; telemetryError: boolean; screen?: boolean }>()
const preferredCircuit = readPreferences().circuit
const params = useMonitorQuery()
const views = { comparison:'分时对比', exchange:'购售电核算', shift:'移峰策略', bill:'月度账单', year:'年度台账' } as const
const view = computed(() => {
  const match = params.value.get('view')
  return match && Object.hasOwn(views,match) ? match as keyof typeof views : 'comparison'
})
const bill = ref<InstanceType<typeof ElectricityBill>>()
const historical = computed(() => view.value !== 'bill' && view.value !== 'year')
function change(updates:Record<string,string|null>) {
  const apply = () => updateRouteQuery(updates)
  if (bill.value) bill.value.requestChange(apply)
  else apply()
}
const hours = computed(() => readHours(params.value))
const circuits = computed(() => circuitList(props.points))
const selected = computed(() => circuits.value.find(c => c.id === (params.value.get('point') || preferredCircuit)) ?? circuits.value[0])
const requested = computed(() => historical.value && (props.timestamp || props.telemetryError || props.points.length) ? [selected.value] : [])
const resolution = computed(() => view.value === 'shift' ? '5m' as const : undefined)
const { snapshot, pending, failures, stale, refresh } = useEnergyHistory(requested, hours, resolution)
const feed = computed(() => snapshot.value?.reads.get(selected.value.id))
const source = computed(() => feed.value?.source === 'ingest' ? '上报历史' : feed.value?.source === 'simulation' ? '网关历史' : '有功历史')
const historyAllowed = computed(() => canOpen('history') && !platformRouteRestriction('history'))
const { remote, readOnly, current, candidates, canImport, readable, writable, revision, state, editing,
  feedback, warning, localNotice, error, saving, blocked, open, close, reload, save } = useTariffRecord()
const book = computed<ComparisonBook>(() => {
  const { plan, book: saved } = current.value
  const base = plan ?? defaultPlan
  const label = plan ? remote.value ? '本人基础价' : '本机基础价' : '默认分时价'
  return {
    current: [fromStation(base, label), ...(saved?.current ?? [])],
    alternative: saved?.alternative ?? [fromStation(base, '基础平价', true)],
  }
})
const recordLabel = computed(() => {
  if (!remote.value) return '本机试算'
  if (state.value === 'reading') return '正在读取电价…'
  if (!readable.value) return '电价未载入'
  return [readOnly.value ? '只读' : '本人账户', revision.value ? 'V' + revision.value : '默认价'].join(' · ')
})
const canOpenRules = computed(() => readable.value && state.value !== 'reading' && (readOnly.value || writable.value))
const importPlan = ref(false)
const importBook = ref(false)
function openImport() {
  importPlan.value = importBook.value = false
  open('import')
}
function confirmImport() {
  if (!canImport.value || editing.value !== 'import') return
  const { plan, book } = candidates.value
  if (!(importPlan.value && plan || importBook.value && book)) return
  void save({ ...(importPlan.value && plan && { plan }), ...(importBook.value && book && { book }) })
}
function refreshAll() {
  reload()
  void refresh()
}
const rows = computed(() => view.value === 'comparison' && readable.value && snapshot.value && feed.value?.samples.length
  ? compareTariffs(feed.value.samples, hours.value, snapshot.value.window, book.value) : [])
const total = computed(() => summarize(rows.value))
const buckets = computed(() => timeGroups(rows.value, hours.value))
const categories = computed(() => [...levels, '单一'].flatMap(kind => {
  const matching = rows.value.filter(r => r.current.kind === kind)
  return matching.length ? [{ kind, ...summarize(matching) }] : []
}))
const largest = computed(() => Math.max(...categories.value.map(c => Math.abs(c.cost ?? 0)), 0.000001))
const biggest = computed(() => rows.value.reduce<Segment | undefined>((found,r) =>
  Math.abs(r.delta ?? 0) > Math.abs(found?.delta ?? 0) ? r : found, undefined))
const currency = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const fee = (value: number | null) => value === null ? '—' : currency.format(Math.abs(value) < 0.005 ? 0 : value)
const signed = (value: number | null) => (value !== null && value >= .005 ? '+' : '') + fee(value)
const tone = (value: number | null) => !value || Math.abs(value) < .005 ? '' : value > 0 ? 'increase' : 'decrease'
const mean = (cost: number | null) => total.value.energy && cost !== null ? (cost / total.value.energy).toFixed(4) : '—'
const clock = (time: number) => siteDateTime(time, true).slice(11)
const period = (row: Span) => siteDateTime(row.start).slice(5) + ' – ' + (siteDate(row.start) === siteDate(row.end) ? clock(row.end).slice(0,5) : '24:00')
const message = computed(() => !readable.value ? (state.value === 'reading' ? '正在读取电价…' : '电价未载入，暂不试算')
  : !requested.value.length ? '正在读取测点目录'
  : pending.value ? '正在读取有功功率历史…' : failures.value.length && !snapshot.value ? '费用明细加载失败，请刷新重试' : '暂无费用明细')

const metric = ref<'cost'|'energy'|'delta'>('cost')
const axis = computed(() => {
  const values = buckets.value.flatMap(b => [b[metric.value] ?? 0, metric.value === 'cost' ? b.other ?? 0 : 0])
  const top = Math.max(0, ...values)
  const bottom = Math.min(0, ...values)
  const rough = (top - bottom || 1) / 4
  const unit = 10 ** Math.floor(Math.log10(rough))
  const step = [1, 2, 2.5, 5, 10].find(v => v * unit >= rough)! * unit
  const min = Math.floor(bottom / step), max = Math.ceil(top / step) || (min ? 0 : 1)
  const y = (v: number) => (v / step - min) / (max - min) * 100
  const ticks = Array.from({ length: max - min + 1 }, (_, i) => {
    const value = (i + min) * step
    return { label: Number(value.toPrecision(5)), bottom: y(value) }
  })
  return { ticks, y, zero: y(0) }
})
const hover = ref<number>()
const focusBucket = ref<Span>()
const kindFilter = ref('')
const mode = ref<'all'|'gain'|'loss'|'gaps'>('all')
const expanded = ref<number>()
const detailTable = ref<HTMLElement>()
const active = computed(() => buckets.value.find(b => b.start === (hover.value ?? focusBucket.value?.start)))
const filtered = computed(() => rows.value.filter(r => {
  if (focusBucket.value && (r.start < focusBucket.value.start || r.end > focusBucket.value.end)) return false
  if (kindFilter.value && r.current.kind !== kindFilter.value) return false
  if (mode.value === 'gaps') return r.coverage < 1
  if (mode.value === 'gain') return (r.delta ?? 0) < 0
  if (mode.value === 'loss') return (r.delta ?? 0) > 0
  return true
}))
const subtotal = computed(() => summarize(filtered.value))
function clear() {
  mode.value = 'all'
  focusBucket.value = hover.value = expanded.value = undefined
  kindFilter.value = ''
}
function choosePeriod(span: Span, expand = false) {
  const cancel = focusBucket.value?.start === span.start && !expand
  clear()
  if (!cancel) focusBucket.value = span
  if (expand) expanded.value = span.start
}
watch(rows, clear)
watch(filtered, () => { if (detailTable.value) detailTable.value.scrollTop = 0 })
function exportCsv() {
  if (!feed.value || !snapshot.value || !rows.value.length) return
  const label = [selected.value.name, selected.value.id, source.value, recordLabel.value, stale.value || warning.value ? '上次快照' : '快照', siteDateTime(snapshot.value.updatedAt, true)].join(' · ')
  downloadReportCsv(comparisonCsv(rows.value, book.value, feed.value.samples, label, hours.value),
    '分时电费试算-' + selected.value.id + '-' + siteDate(snapshot.value.window.end) + '-' + hours.value + 'h.csv')
}
</script>

<template>
  <main class="business-page energy-view tariffs-view" aria-labelledby="tariffs-title">
    <header class="energy-header">
      <div class="energy-heading"><h1 id="tariffs-title">分时电费</h1>
        <span v-if="historical" class="energy-source">{{ source }} · {{ recordLabel }}</span>
      </div>
      <div v-if="historical" class="energy-actions">
        <button class="energy-button" :disabled="pending || state === 'reading' || saving" @click="refreshAll"><RefreshCw :size="15" />刷新数据</button>
        <button v-if="view === 'comparison'" class="energy-button" :disabled="!rows.length || pending || state === 'reading'" @click="exportCsv"><Download :size="15" />导出全量 CSV</button>
        <button class="energy-button" :disabled="!canOpenRules" @click="open('plan')">{{ readOnly ? '查看基础规则' : '编辑基础规则' }}</button>
        <button class="energy-button energy-primary" :disabled="!canOpenRules" @click="open('book')"><SlidersHorizontal :size="15" />{{ readOnly ? '查看电价方案' : '电价方案' }}</button>
      </div>
    </header>
    <div class="energy-toolbar">
      <div class="energy-filters">
        <nav class="bill-nav" aria-label="电费分析">
          <button v-for="(title,key) in views" :key="key" :aria-current="view===key ? 'page' : undefined"
            @click="view!==key && change({ view:key==='comparison'?null:key })">{{ title }}</button>
        </nav>
        <div v-if="historical" class="business-segments energy-ranges" role="group" aria-label="电费统计范围">
          <button v-for="h in [24,168]" :key="h" :aria-pressed="hours === h" @click="updateRouteQuery({ hours:h, point:selected.id })">{{ h === 24 ? '近 24 小时' : '近 7 天' }}</button>
        </div>
        <label class="energy-field">回路<select :value="selected.id" aria-label="费用回路" @change="change({ point:($event.target as HTMLSelectElement).value })">
          <option v-for="c in circuits" :key="c.id" :value="c.id">{{ c.name }}</option></select>
        </label>
      </div>
      <span v-if="snapshot" class="energy-period">{{ siteDateTime(snapshot.window.start) }} 至 {{ siteDateTime(snapshot.window.end) }} · UTC+8</span>
    </div>
    <ElectricityBill v-if="view === 'bill'" ref="bill" :point="selected.id" :name="selected.name" />
    <ElectricityYear v-else-if="view === 'year'" :point="selected.id" :name="selected.name" />
    <template v-else>
    <p v-if="stale || localNotice" class="business-warning" role="status">{{ stale ? '刷新失败，显示上次快照。' : '' }}{{ localNotice }}</p>
    <p v-if="!editing && warning" class="business-warning" role="alert">
      {{ warning }}{{ readable ? ' · 保留上次电价' : '' }}
      <button v-if="state === 'stale'" class="tariff-text-button" @click="reload">重新读取</button>
    </p>
    <div v-if="canImport" class="tariff-migration">
      <span>本机可迁入 · {{ [candidates.plan && '共享基础价', candidates.book && '本人方案'].filter(Boolean).join('、') }}</span>
      <button class="tariff-text-button" @click="openImport">选择迁入</button>
    </div>
    <p v-if="feedback" class="business-success" role="status">{{ feedback }}</p>
    <OpsDialog v-if="editing === 'import'" title="迁入本机电价" subtitle="仅填入本人账户的空缺项，保留本机原件" :busy="saving" @close="close">
      <label v-if="candidates.plan" class="tariff-import-item">
        <input v-model="importPlan" type="checkbox" aria-label="迁入基础价" :disabled="blocked || saving" />
        <span><strong>本机共享基础价</strong> · {{ candidates.plan.bands.length }} 个时段
          <small>{{ tariffKinds.map(k => k + ' ' + candidates.plan!.rates[k]).join('　') }} 元/kWh</small>
        </span>
      </label>
      <label v-if="candidates.book" class="tariff-import-item">
        <input v-model="importBook" type="checkbox" aria-label="迁入电价方案" :disabled="blocked || saving" />
        <span><strong>本人电价方案</strong> · 当前 {{ candidates.book.current.length }} 条日期规则，备选 {{ candidates.book.alternative.length }} 条
          <span class="tariff-import-rules">
            <template v-for="side in (['current','alternative'] as const)" :key="side">
              <small v-for="r in candidates.book[side]" :key="r.name">{{ side === 'current' ? '当前' : '备选' }} · {{ r.name }} · {{ rulePeriod(r) }}</small>
            </template>
          </span>
        </span>
      </label>
      <p v-if="error || warning" class="business-warning" role="alert">{{ error || warning }}</p>
      <footer class="tariff-editor-actions">
        <button class="energy-button" :disabled="saving" @click="close">取消</button>
        <button v-if="blocked" class="energy-button energy-primary" @click="reload">重新读取</button>
        <button v-else class="energy-button energy-primary" :disabled="!canImport || !(importPlan || importBook)" @click="confirmImport">{{ saving ? '正在迁入…' : '确认迁入' }}</button>
      </footer>
    </OpsDialog>
    <TariffEditor v-else-if="editing" :station="editing === 'plan'" :book="book" :date="siteDate((snapshot?.window.end ?? Date.now()) - 1)"
      :failure="error || warning" :remote="remote" :busy="saving" :read-only="readOnly" :blocked="blocked"
      @close="close" @reload="reload" @station-save="save({ plan:$event })" @book-save="save({ book:$event })" />
    <template v-if="view !== 'comparison'">
      <component v-if="readable && feed?.samples.length && snapshot" :is="view === 'shift' ? TariffShift : TariffExchange"
        :samples="feed.samples" :span="snapshot.window" :hours="hours" :book="book" :point="selected.id"
        :source="[selected.name, source, recordLabel, siteDateTime(snapshot.updatedAt,true)].join(' · ')" :stale="stale || state==='stale'" />
      <p v-else class="energy-empty business-surface" role="status">{{ message }}</p>
    </template>
    <template v-else>
    <template v-if="rows.length">
      <section class="business-surface tariff-overview" aria-label="费用汇总">
        <div class="totals">
          <div><span>净电量 · kWh</span><strong>{{ numberText(total.energy) }}</strong><small :class="{ increase:total.coverage < 1 }">有效覆盖 {{ coverageText(total.coverage) }}</small></div>
          <div v-for="s in (['current','alternative'] as const)" :key="s">
            <span>{{ s === 'current' ? '当前' : '备选' }} · {{ book[s][0].name }}{{ book[s].length > 1 ? ' + 日期规则' : '' }}</span>
            <strong>{{ fee(s === 'current' ? total.cost : total.other) }} <small>元</small></strong>
            <small>均价 {{ mean(s === 'current' ? total.cost : total.other) }} 元/kWh</small>
          </div>
          <div><span>差额 · 备选减当前</span><strong :class="tone(total.delta)">{{ signed(total.delta) }} <small>元</small></strong>
            <small>{{ total.cost && total.delta !== null ? '相对当前 ' + signed(total.delta / Math.abs(total.cost) * 100) + '%' : '相对当前 —' }}</small></div>
        </div>
        <div class="analysis">
          <section class="trend">
            <header class="energy-panel-head">
              <h2>{{ hours === 24 ? '逐时' : '逐日' }}趋势 <small>{{ metric === 'energy' ? 'kWh' : '元' }}</small></h2>
              <div class="business-segments">
                <button v-for="(label, key) in {cost:'电费',energy:'电量',delta:'差额'}" :key="key" :aria-pressed="metric === key" @click="metric = key">{{ label }}</button>
              </div>
            </header>
            <div class="legend">
              <template v-if="metric === 'cost'"><span><i />当前</span><span><i class="tick" />备选</span></template>
              <span v-if="total.coverage < 1"><i class="partial" />部分覆盖</span>
              <span v-if="buckets.some(b => b.energy === null)">虚线缺测</span>
            </div>
            <div class="plot">
              <div v-for="t in axis.ticks" :key="t.label" class="plot-tick" :class="{baseline:!t.label}" :style="{bottom:t.bottom+'%'}"><span>{{ t.label }}</span></div>
              <div class="bars" @mouseleave="hover = undefined">
                <button v-for="(b, i) in buckets" :key="b.start" :aria-pressed="focusBucket?.start === b.start"
                  :aria-label="period(b) + ' 当前 ' + fee(b.cost) + ' 元 备选 ' + fee(b.other) + ' 元 电量 ' + numberText(b.energy) + ' kWh 覆盖 ' + coverageText(b.coverage)"
                  @mouseenter="hover=b.start" @focus="hover=b.start" @blur="hover=undefined" @click="choosePeriod(b)">
                  <i :class="[b.energy === null ? 'missing' : b.coverage < 1 ? 'partial' : '', metric === 'delta' ? tone(b.delta) : '']"
                    :style="{bottom:Math.min(axis.zero,axis.y(b[metric] ?? 0))+'%',height:Math.abs(axis.y(b[metric] ?? 0)-axis.zero)+'%'}" />
                  <i v-if="metric === 'cost' && b.other !== null" class="tick" :style="{bottom:axis.y(b.other)+'%'}" />
                  <span v-if="hours === 168 || !(i % 3)" class="bucket-label" :class="{minor:i%2}">{{ b.label }}</span>
                </button>
              </div>
            </div>
            <footer class="energy-chart-footer">
              <template v-if="active"><strong>{{ period(active) }}</strong>{{ numberText(active.energy) }} kWh　当前 {{ fee(active.cost) }}　备选 {{ fee(active.other) }} 元　覆盖 {{ coverageText(active.coverage) }}</template>
              <button v-else-if="biggest" class="tariff-text-button" @click="choosePeriod(biggest,true)">最大差额　{{ period(biggest) }}　{{ signed(biggest.delta) }} 元</button>
              <span v-else>{{ total.energy === null ? '没有有效积分区间' : '两方案各段电费一致' }}</span>
            </footer>
          </section>
          <section class="distribution">
            <header class="energy-panel-head"><h2>分档费用</h2></header>
            <div class="breakdown headings"><span>当前档</span><span>电量 kWh</span><span>电费 元</span><span>差额 元</span></div>
            <button v-for="c in categories" :key="c.kind" class="breakdown" :aria-pressed="kindFilter === c.kind" @click="kindFilter = kindFilter === c.kind ? '' : c.kind">
              <b>{{ c.kind }}</b><span>{{ numberText(c.energy) }}</span><span>{{ fee(c.cost) }}</span><span :class="tone(c.delta)">{{ signed(c.delta) }}</span>
              <i :style="{width:Math.abs(c.cost ?? 0)/largest*100+'%'}" />
            </button>
            <footer class="energy-chart-footer">有效 {{ numberText(total.covered / HOUR) }} / {{ hours }} h
              <button v-if="total.coverage < 1" class="tariff-text-button" @click="clear(); mode = 'gaps'">缺测时段</button>
            </footer>
          </section>
        </div>
      </section>
    </template>
    <section class="business-surface tariff-details" aria-labelledby="detail-title" :aria-busy="pending && !rows.length">
      <header class="energy-panel-head">
        <h2 id="detail-title">分段费用明细<small v-if="rows.length">{{ filtered.length }} 段</small></h2>
        <div v-if="rows.length" class="energy-actions">
          <button v-if="kindFilter || focusBucket || mode !== 'all'" class="tariff-text-button" @click="clear">{{ kindFilter }} {{ focusBucket ? period(focusBucket) : '' }} 清除筛选</button>
          <div class="business-segments">
            <button v-for="(label,key) in {all:'全部',gain:'降费',loss:'增费',gaps:'缺测'}" :key="key" :aria-pressed="mode === key" @click="mode = key">{{ label }}</button>
          </div>
        </div>
      </header>
      <div v-if="filtered.length" ref="detailTable" class="tariff-table-scroll" tabindex="0" role="region" aria-label="分段费用明细表">
        <table class="report-table tariff-data-table">
          <thead><tr><th>时段 · UTC+8</th><th>当前 元/kWh</th><th>备选 元/kWh</th><th>电量 kWh</th><th>当前 元</th><th>备选 元</th><th>差额 元</th><th>覆盖</th></tr></thead>
          <tbody>
            <template v-for="r in filtered" :key="r.start">
              <tr :class="{incomer:expanded === r.start}" @click="expanded = expanded === r.start ? undefined : r.start">
                <th scope="row"><button :aria-expanded="expanded === r.start"><component :is="expanded === r.start ? ChevronDown : ChevronRight" :size="14" />{{ period(r) }}</button></th>
                <td>{{ r.current.kind }}　{{ r.current.price }}</td><td>{{ r.alternative.kind }}　{{ r.alternative.price }}</td>
                <td>{{ numberText(r.energy) }}</td><td>{{ fee(r.cost) }}</td><td>{{ fee(r.other) }}</td><td :class="tone(r.delta)">{{ signed(r.delta) }}</td>
                <td :class="{increase:r.coverage < 1}">{{ coverageText(r.coverage) }}</td>
              </tr>
              <tr v-if="expanded === r.start" class="proof"><td colspan="8">
                <div>当前 {{ r.current.rule.name }}（{{ rulePeriod(r.current.rule) }}）　备选 {{ r.alternative.rule.name }}（{{ rulePeriod(r.alternative.rule) }}）</div>
                <div v-if="r.energy !== null">差额 {{ r.energy.toFixed(5) }} kWh × ({{ r.alternative.price }} − {{ r.current.price }}) ≈ {{ signed(r.delta) }} 元</div>
                <div>有效区间 {{ r.valid.map(v => clock(v.start) + ' – ' + clock(v.end)).join(' / ') || '无' }}
                  <a v-if="historyAllowed" class="energy-link" :href="filterHref('history', hours, selected.id, r.valid[0]?.start ?? r.start)">查看功率历史</a></div>
              </td></tr>
            </template>
          </tbody>
          <tfoot><tr><th colspan="3">所列合计</th><td>{{ numberText(subtotal.energy) }}</td><td>{{ fee(subtotal.cost) }}</td><td>{{ fee(subtotal.other) }}</td><td :class="tone(subtotal.delta)">{{ signed(subtotal.delta) }}</td><td>{{ coverageText(subtotal.coverage) }}</td></tr></tfoot>
        </table>
      </div>
      <p v-else class="energy-empty">{{ rows.length ? '筛选范围内没有匹配时段' : message }}</p>
    </section>
    <p class="energy-note">有功净值积分，断点或间隔超过 {{ hours === 24 ? 4 : 24 }} 分钟不计。汇总后舍入，不含基本电费及力调。</p>
    </template>
    </template>
  </main>
</template>
<style scoped src="./energy.css"></style>
<style scoped src="./energy-calendar.css"></style>
<style scoped src="./tariffComparison.css"></style>
<style scoped>
.bill-nav { display:flex; flex-wrap:wrap; border-bottom:1px solid var(--energy-rule); margin-right:8px }
.bill-nav button { padding:0 10px; min-height:36px; color:var(--energy-soft); border:0; background:none; border-bottom:2px solid transparent }
.bill-nav button:hover { color:var(--energy-text) }
.bill-nav button[aria-current] { color:var(--energy-accent); font-weight:650; border-color:currentColor }
@container(max-width:520px) {
  .bill-nav { width:100%; margin-right:0; flex-wrap:nowrap; overflow:auto }
  .bill-nav button { flex:auto; font-size:12px; padding:0 2px; white-space:nowrap }
}
</style>
