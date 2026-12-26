<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowUpRight, Download, Flame, Leaf, PencilLine, Zap } from 'lucide-vue-next'
import OpsDialog from './OpsDialog.vue'
import { activityCarbon, activityMethods, carbonNumber, carbonRate, carbonTonnes, emissionKinds,
  type CarbonPlan, type EmissionActivity, type EmissionKind } from './carbonAnalysis'
import { displayTonnes, type Inventory, type Assessment } from './carbonAccounting'
import { bases, basisKeys, boardData, carbonFlows, decodeBasis, intensity, type Basis, type BasisBook } from './energyCarbonBoard'
import { downloadReportCsv } from './energy'

const props = defineProps<{ plan: CarbonPlan; ledger: Inventory; assessment: Assessment; siteName: string; siteId: string; demo: boolean }>()
const emit = defineEmits<{ review: [sourceId: string]; activity: [sourceId: string, month: string, id?: string] }>()
const tones = { electricity: 'var(--theme-chart-primary)', fuel: 'var(--theme-chart-3)', other: 'var(--theme-chart-2)' }
const selected = ref('')
const source = ref('')
const kind = ref<EmissionKind | ''>('')
const trend = ref('carbon')
const basis = ref<Basis | ''>('')
const hover = ref('')
const showValue = ref(true)
const showShare = ref(true)
const board = computed(() => boardData(props.plan, props.ledger))
const budget = computed(() => props.plan.budgets[props.ledger.year])
const actual = computed(() => board.value.carbon.current)
const budgetRate = computed(() => budget.value && actual.value !== null ? actual.value / budget.value * 100 : null)
const complete = computed(() => board.value.carbon.series.filter(month => month.complete).length)
const workingRows = computed(() => board.value.rows.filter(row => !selected.value || row.month === selected.value))
const flows = computed(() => carbonFlows(workingRows.value))
const period = computed(() => selected.value || props.ledger.year + ' 年')
const ranking = computed(() => [...flows.value.links].sort((a, b) => b.tonnes - a.tonnes))
const filterTitle = computed(() => props.plan.sources.find(row => row.id === source.value)?.name ||
  (kind.value && emissionKinds[kind.value]) || '全部排放源')
const details = computed(() => props.ledger.sources.flatMap(item => item.cells
  .filter(cell => (!selected.value || selected.value === cell.period) && (!source.value || source.value === item.source.id)
    && (!kind.value || kind.value === (cell.row?.kind ?? item.source.kind)) && (selected.value || cell.row || cell.period < props.ledger.currentMonth))
  .map(cell => ({ ...cell, source: item.source, review: item.state })))
  .sort((a, b) => b.period.localeCompare(a.period) || (b.tonnes ?? -1) - (a.tonnes ?? -1)))
const basisBook = ref<BasisBook>({})
const editing = ref(false)
const draft = ref<Record<string, Partial<Record<Basis, number | ''>>>>({})
const issue = ref('')
const storageKey = computed(() => 'huineng.carbon.basis.v1.' + props.siteId)
const evidence = ref<EmissionActivity>()
const precision = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
const compact = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 2 })
const pct = (n: number | null) => n === null ? '—' : precision.format(n) + '%'
const growth = (n: number | null) => n === null ? '无可比同期' : '同期 ' + (n > 0 ? '+' : '') + pct(n)
const number = (n: number | null | undefined) => n == null ? '—' : carbonNumber(n)

watch([() => props.siteId, () => props.demo], () => {
  issue.value = ''
  basisBook.value = {}
  if (props.demo) {
    try { basisBook.value = decodeBasis(localStorage.getItem(storageKey.value)) }
    catch { issue.value = '无法读取月度依据，请检查浏览器存储。' }
  }
}, { immediate: true })
watch([() => props.ledger.year, () => props.siteId, () => props.demo], () => {
  selected.value = source.value = kind.value = hover.value = ''
  trend.value = 'carbon'
  editing.value = false
  evidence.value = undefined
})
watch(() => props.plan, () => {
  if (source.value && !props.plan.sources.some(row => row.id === source.value)) source.value = ''
  if (!board.value.resources.some(row => row.id === trend.value)) trend.value = 'carbon'
})

function chooseSource(id = '', type: EmissionKind | '' = '') {
  const reset = source.value === id && kind.value === type
  source.value = reset ? '' : id
  kind.value = reset ? '' : type
}
function chooseMonth(value: string) {
  selected.value = selected.value === value ? '' : value
}
function editBases() {
  draft.value = Object.fromEntries(props.ledger.periods.map(month => [month, { ...basisBook.value[month] }]))
  editing.value = true
}
function saveBases() {
  const book = { ...basisBook.value }
  for (const month of props.ledger.periods) {
    const row: Partial<Record<Basis, number>> = {}
    for (const key of basisKeys) {
      const value = draft.value[month][key]
      if (value === undefined || value === '') continue
      if (!Number.isFinite(value) || value < 0 || value > 1e12 || (key === 'people' && !Number.isInteger(value))) {
        issue.value = month + ' 的' + bases[key][0] + '数值无效。'
        return
      }
      row[key] = value
    }
    book[month] = row
  }
  try {
    if (props.demo) localStorage.setItem(storageKey.value, JSON.stringify(book))
    basisBook.value = book
    if (!basis.value) basis.value = basisKeys.find(key => props.ledger.periods.some(month => book[month]?.[key] !== undefined)) ?? ''
    editing.value = false
    issue.value = ''
  } catch { issue.value = '无法保存月度依据，请检查浏览器存储。' }
}
const resource = computed(() => board.value.resources.find(item => item.id === trend.value))
const unit = computed(() => resource.value?.unit ?? 'tCO₂e')
const lineUnit = computed(() => unit.value + (basis.value ? '/' + bases[basis.value][1] : ''))
const series = computed(() => (resource.value ?? board.value.carbon).series.map(row => {
  const denominator = basis.value ? basisBook.value[row.period]?.[basis.value] : undefined
  const line = basis.value ? intensity(row.value, denominator, row.complete)
    : { value: row.prior, hint: '同期无完整记录' }
  return { ...row, line, denominator }
}))
const focus = computed(() => series.value.find(row => row.period === (hover.value || selected.value))
  ?? series.value.filter(row => row.value !== null).at(-1) ?? series.value[0])
function axis(values: (number | null)[]) {
  const max = Math.max(...values.map(v => v ?? 0))
  if (!max) return 1
  const scale = Math.pow(10, Math.floor(Math.log10(max)) - 1)
  return Math.ceil(max / scale / 4) * 4 * scale
}
const ceiling = computed(() => axis(series.value.flatMap(row => basis.value ? [row.value] : [row.value, row.line.value])))
const right = computed(() => basis.value ? axis(series.value.map(row => row.line.value)) : ceiling.value)
const line = computed(() => series.value.map(({ line }, index, rows) => {
  if (line.value === null) return ''
  const y = 100 * (1 - line.value / right.value)
  const x = index * 100 + 50
  const last = rows[index - 1]?.line.value
  return last == null ? 'M' + x + ' ' + y : 'C' + (x - 50) + ' ' + 100 * (1 - last / right.value) + ' ' + (x - 50) + ' ' + y + ' ' + x + ' ' + y
}).join(' '))
const ring = computed(() => {
  if (!flows.value.total) return 'var(--theme-border)'
  let angle = 0
  return 'conic-gradient(' + flows.value.categories.map(row => {
    const start = angle
    angle += row.tonnes / flows.value.total * 360
    return tones[row.kind] + ' ' + start + 'deg ' + angle + 'deg'
  }).join(',') + ')'
})
function band(offset: number, fraction: number, index: number) {
  const y = 12 + offset * 76
  const height = fraction * 76
  const end = 100 * (index + .5) / flows.value.links.length
  const thickness = Math.min(height, 64 / flows.value.links.length)
  return 'M0 ' + y + ' C48 ' + y + ' 52 ' + (end - thickness / 2) + ' 100 ' + (end - thickness / 2)
    + ' V' + (end + thickness / 2) + ' C52 ' + (end + thickness / 2) + ' 48 ' + (y + height) + ' 0 ' + (y + height) + 'Z'
}
function exportRows() {
  downloadReportCsv([
    ['站点', '月份', '排放源', '填报状态', '活动量', '单位', '数据来源', '活动依据', '因子', '年份', 'kgCO₂e/单位', '因子出处', 'tCO₂e', '产值（万元）', '增加值（万元）', '人数', '面积（m²）'],
    ...details.value.map(cell => [props.siteName, cell.period, cell.row?.sourceName ?? cell.source.name, cell.state,
      cell.row?.quantity ?? null, cell.row?.factor.unit ?? null, cell.row ? activityMethods[cell.row.method] : null,
      cell.row?.reference ?? null, cell.row?.factor.name ?? null, cell.row?.factor.year ?? null, cell.row?.factor.kgPerUnit ?? null,
      cell.row?.factor.reference ?? null, cell.tonnes, ...basisKeys.map(key => basisBook.value[cell.period]?.[key] ?? null)]),
  ], '能碳明细-' + period.value + '.csv')
}
</script>

<template>
  <section class="ec-board" aria-label="能碳大屏">
    <div class="ec-atlas">
      <section class="business-surface ec-energy">
        <header><h2>能源实物量</h2><span>{{ ledger.year }} 年已填报</span></header>
        <div class="ec-scroll">
          <button v-for="item in board.resources" :key="item.id" type="button" class="ec-quantity"
            :aria-pressed="trend === item.id" @click="trend = item.id">
            <span><component :is="item.kind === 'electricity' ? Zap : item.kind === 'fuel' ? Flame : Leaf"
              :size="15" :stroke-width="1.6" :style="{ color: tones[item.kind] }" />{{ item.label }}</span>
            <small>{{ growth(item.rate) }}</small>
            <strong>{{ number(item.current) }} <small>{{ item.unit }}</small></strong>
            <span class="ec-mini" aria-hidden="true">
              <i v-for="month in item.series" :key="month.period" :style="{ background: month.value == null ? 'var(--theme-border)' : tones[item.kind],
                height: month.value == null ? '2px' : (month.value / Math.max(...item.series.map(row => row.value ?? 0), .00001)) * 100 + '%' }" />
            </span>
          </button>
          <p v-if="!board.resources.length">本年度尚未填报能源用量。</p>
        </div>
        <footer>已结月齐报 <b>{{ complete }} / {{ ledger.elapsed.length }} 月</b></footer>
      </section>

      <section class="business-surface ec-site">
        <img v-if="demo" src="/twin-preview/campus.webp" alt="园区示意图" />
        <div class="ec-caption">
          <h2>{{ siteName }}</h2>
          <span>{{ ledger.year }} 年累计排放</span>
          <strong>{{ displayTonnes(actual) }} <small>tCO₂e</small></strong>
          <span>{{ growth(board.carbon.rate) }}</span>
        </div>
        <div class="ec-budget">
          <span>年度预算 {{ number(budget) }} tCO₂e</span><b :class="{ 'ec-warn': (budgetRate ?? 0) > 100 }">已用 {{ pct(budgetRate) }}</b>
          <div class="ec-track"><i :style="{ width: Math.min(100, budgetRate ?? 0) + '%', background: (budgetRate ?? 0) > 100 ? 'var(--theme-warning)' : '' }" /></div>
        </div>
      </section>

      <section class="business-surface ec-shares">
        <header><h2>碳排放结构</h2><span>{{ period }} · tCO₂e</span></header>
        <div class="ec-share-body">
          <div class="ec-ring" :style="{ background: ring }"><div><strong>{{ flows.categories.length ? compact.format(flows.total) : '—' }}</strong>排放合计</div></div>
          <div class="ec-key">
            <button v-for="item in flows.categories" :key="item.kind" type="button" :aria-pressed="kind === item.kind"
              @click="chooseSource('', item.kind)"><i :style="{ background: tones[item.kind] }" />{{ item.name }}
              <b>{{ pct(flows.total ? item.tonnes / flows.total * 100 : null) }}</b>
              <small>{{ displayTonnes(item.tonnes) }} tCO₂e</small>
            </button>
            <span v-if="!flows.categories.length">本期无活动记录</span>
          </div>
        </div>
        <footer>核查通过 <b>{{ ledger.sources.filter(row => row.state === '已通过').length }} / {{ ledger.sources.length }} 个排放源</b></footer>
      </section>
    </div>

    <div class="ec-analysis">
      <section class="business-surface ec-trends">
        <header>
          <h2>每月趋势</h2>
          <select v-model="trend" aria-label="趋势指标">
            <option value="carbon">碳排放趋势</option>
            <option v-for="item in board.resources" :key="item.id" :value="item.id">{{ item.label }} · {{ item.unit }}</option>
          </select>
          <select v-model="basis" aria-label="强度分母">
            <option value="">上年同期</option>
            <option v-for="key in basisKeys" :key="key" :value="key">{{ key === 'people' ? '人均' : '单位' + bases[key][0] }}</option>
          </select>
          <button type="button" class="carbon-link" @click="editBases"><PencilLine :size="14" />月度依据</button>
        </header>
        <div class="ec-legend"><span><i />{{ resource?.label ?? '碳排放' }} · {{ unit }}</span>
          <span><i />{{ basis ? '强度' : '上年同期' }} · {{ lineUnit }}</span>
          <button v-if="selected" type="button" class="carbon-link" @click="selected = ''">查看全年</button>
        </div>
        <div class="ec-chart" :class="{ 'ec-dual': !!basis }" @mouseleave="hover = ''">
          <div v-for="i in 5" :key="i" class="ec-level" :style="{ top: (i-1) * 25 + '%' }">
            <span>{{ compact.format(ceiling * (5-i) / 4) }}</span>
            <span v-if="basis">{{ compact.format(right * (5-i) / 4) }}</span>
          </div>
          <button v-for="month in series" :key="month.period" type="button" class="ec-column"
            :aria-label="month.period + ' ' + number(month.value) + ' ' + unit" :aria-pressed="selected === month.period"
            @mouseenter="hover = month.period" @focus="hover = month.period" @blur="hover = ''" @click="chooseMonth(month.period)">
            <i v-if="month.value !== null" :class="{ 'ec-partial': !month.complete }" :style="{ height: month.value / ceiling * 100 + '%' }" />
            <small v-else>—</small>
            <b v-if="month.line.value !== null" :style="{ bottom: month.line.value / right * 100 + '%' }" />
            <span>{{ Number(month.period.slice(-2)) }}月</span>
          </button>
          <svg viewBox="0 0 1200 100" preserveAspectRatio="none" aria-hidden="true">
            <path :d="line" fill="none" stroke="var(--theme-chart-2)" stroke-width="2" vector-effect="non-scaling-stroke" />
          </svg>
        </div>
        <footer><span>{{ focus.period }}　<b>{{ number(focus.value) }} {{ unit }}</b> {{ focus.value !== null && !focus.complete ? '· 非完整月' : '' }}</span>
          <span v-if="basis">{{ bases[basis][0] }} {{ number(focus.denominator) }} {{ bases[basis][1] }}</span>
          <span>{{ basis ? '强度' : '上年同期' }}　<b>{{ focus.line.value === null ? focus.line.hint : carbonRate(focus.line.value) + ' ' + lineUnit }}</b></span>
        </footer>
      </section>

      <section class="business-surface ec-ranked">
        <header><h2>排放源排名</h2><span>{{ period }} · tCO₂e</span></header>
        <div class="ec-scroll">
          <button v-for="(item, index) in ranking" :key="item.sourceId + item.kind" type="button"
            :aria-pressed="source === item.sourceId" @click="chooseSource(item.sourceId)">
            <span>{{ String(index+1).padStart(2, '0') }}</span><b>{{ item.name }}</b>
            <span>{{ number(item.tonnes) }}</span>
            <span class="ec-track"><i :style="{ width: item.fraction * 100 + '%', background: tones[item.kind] }" /></span>
            <small>{{ pct(flows.total ? item.fraction * 100 : null) }}</small>
          </button>
          <p v-if="!ranking.length">本期无活动记录。</p>
        </div>
        <header><h2>减排项目</h2><span>已结月减排 / 年度目标 · tCO₂e</span></header>
        <div class="ec-projects">
          <button v-for="row in assessment.projects" :key="row.project.id" type="button"
            @click="chooseSource(row.project.sourceId)"><span>{{ row.project.name }}</span>
            <b>{{ row.reduction == null ? '待补报' : number(row.reduction) }} / {{ number(row.project.target) }}</b>
          </button>
          <p v-if="!assessment.projects.length">本年未设置减排目标。</p>
        </div>
      </section>
    </div>

    <section class="business-surface ec-flows">
      <header><h2>碳流图</h2><span>{{ period }} · 按全站排放量分摊</span>
        <label><input v-model="showValue" type="checkbox" />数值</label>
        <label><input v-model="showShare" type="checkbox" />占比</label>
        <select v-model="selected" aria-label="碳流月份"><option value="">全年</option>
          <option v-for="month in ledger.periods" :key="month" :value="month">{{ month }}</option>
        </select>
      </header>
      <div v-if="flows.total" class="ec-flow-body">
        <div class="ec-station"><b>{{ siteName }}</b><span v-if="showValue">{{ number(flows.total) }} tCO₂e</span></div>
        <div class="ec-bands"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <path v-for="(row, i) in flows.links" :key="row.sourceId + row.kind" :d="band(row.offset, row.fraction, i)"
            :fill="tones[row.kind]" :opacity="(!source || row.sourceId === source) && (!kind || row.kind === kind) ? .6 : .12" />
        </svg></div>
        <div>
          <button v-for="row in flows.links" :key="row.sourceId + row.kind" type="button" class="ec-band"
            :style="{ borderColor: tones[row.kind] }" :aria-pressed="row.sourceId === source && (!kind || kind === row.kind)"
            @click="chooseSource(row.sourceId, row.kind)">
            <b>{{ row.name }}</b><span>{{ emissionKinds[row.kind] }}</span>
            <span v-if="showValue">{{ number(row.tonnes) }} tCO₂e</span>
            <span v-if="showShare">全站 {{ pct(row.fraction * 100) }}　类内 {{ pct(row.inCategory == null ? null : row.inCategory * 100) }}</span>
          </button>
        </div>
      </div>
      <p v-else>{{ flows.categories.length ? '排放合计为零，无法计算占比。' : '本期无活动记录。' }}</p>
    </section>

    <section class="business-surface ec-details">
      <header><h2>核算明细</h2><span>{{ period }} · {{ filterTitle }} · {{ details.length }} 项</span>
        <button v-if="selected || source || kind" type="button" class="carbon-link" @click="selected = ''; chooseSource()">清除筛选</button>
        <button type="button" class="carbon-link" :disabled="!details.length" @click="exportRows"><Download :size="14" />导出明细</button>
      </header>
      <div v-if="details.length" class="carbon-table-scroll">
        <table class="carbon-table">
          <thead><tr><th>月份</th><th>排放源</th><th>活动量</th><th>因子 · kgCO₂e / 单位</th><th>排放 · tCO₂e</th><th>填报</th><th>核查</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="cell in details" :key="cell.period + cell.source.id">
              <td>{{ cell.period }}</td><th>{{ cell.row?.sourceName ?? cell.source.name }}</th>
              <td>{{ number(cell.row?.quantity) }} {{ cell.row?.factor.unit }}</td>
              <td>{{ cell.row ? carbonRate(cell.row.factor.kgPerUnit) : '—' }}</td>
              <td>{{ displayTonnes(cell.tonnes) }}</td>
              <td :class="{ 'ec-warn': cell.state === '缺报' }">{{ cell.row ? activityMethods[cell.row.method] : cell.state }}</td>
              <td><button type="button" class="carbon-link" @click="emit('review', cell.source.id)">{{ cell.review }}<ArrowUpRight :size="13" /></button></td>
              <td><div class="carbon-row-actions">
                <button v-if="cell.row" type="button" class="carbon-link" @click="evidence = cell.row">查依据</button>
                <button type="button" class="carbon-link" @click="emit('activity', cell.source.id, cell.period, cell.row?.id)">{{ cell.row ? '更正' : '填报' }}</button>
              </div></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else>{{ ledger.sources.length ? '此范围无匹配记录。' : '请在因子库和排放源中建立本站核算边界。' }}</p>
    </section>

    <OpsDialog v-if="editing" title="月度强度依据" :subtitle="siteName + ' · ' + ledger.year + ' 年。留空表示未填报，零值不计算强度。'" @close="editing = false">
      <form class="ec-form" @submit.prevent="saveBases">
        <div class="carbon-table-scroll"><table class="carbon-table">
          <thead><tr><th>月份</th><th v-for="key in basisKeys" :key="key">{{ bases[key][0] }}（{{ bases[key][1] }}）</th></tr></thead>
          <tbody><tr v-for="month in ledger.periods" :key="month">
            <th>{{ Number(month.slice(5)) }}月</th>
            <td v-for="key in basisKeys" :key="key">
              <input v-model.number="draft[month][key]" type="number" min="0" max="1000000000000"
                :step="key === 'people' ? '1' : '0.000001'" :aria-label="month + ' ' + bases[key][0]" />
            </td>
          </tr></tbody>
        </table></div>
        <p v-if="issue" role="alert" class="ec-warn">{{ issue }}</p>
        <footer><span>{{ demo ? '保存在本浏览器的本站演示台账。' : '临时测算，离开大屏即清除。' }}</span>
          <button class="ops-button ops-primary" type="submit">保存依据</button></footer>
      </form>
    </OpsDialog>
    <OpsDialog v-if="evidence" title="核算依据" :subtitle="evidence.month + ' · ' + evidence.sourceName" @close="evidence = undefined">
      <dl class="ops-grid">
        <div><dt>活动量 · {{ activityMethods[evidence.method] }}</dt><dd>{{ carbonRate(evidence.quantity) }} {{ evidence.factor.unit }}</dd></div>
        <div><dt>活动数据出处</dt><dd>{{ evidence.reference }}</dd></div>
        <div><dt>{{ evidence.factor.name }} · {{ evidence.factor.year }}</dt><dd>{{ carbonRate(evidence.factor.kgPerUnit) }} kgCO₂e / {{ evidence.factor.unit }}</dd></div>
        <div><dt>因子出处</dt><dd>{{ evidence.factor.reference }}</dd></div>
        <div><dt>计入排放</dt><dd>{{ carbonRate(carbonTonnes(activityCarbon(evidence))) }} tCO₂e</dd></div>
        <div><dt>排放类别</dt><dd>{{ emissionKinds[evidence.kind] }}</dd></div>
      </dl>
    </OpsDialog>
  </section>
</template>

<style scoped src="./energy-carbon-board.css"></style>
