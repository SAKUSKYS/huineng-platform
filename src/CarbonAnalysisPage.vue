<script setup lang="ts">
import './business-page.css'
import './carbon-analysis.css'
import { computed, defineAsyncComponent, ref, shallowRef, watch } from 'vue'
import { ArrowUpRight, Download, Plus } from 'lucide-vue-next'
import CarbonPlanEditor from './CarbonPlanEditor.vue'
import CarbonReviewPanel from './CarbonReviewPanel.vue'
import CarbonProjectsPanel from './CarbonProjectsPanel.vue'
import { assessProjects, displayTonnes, inventory } from './carbonAccounting'
import { carbonPdf, exportCarbonReport } from './carbonReport'
import ReportPdfButton from './ReportPdfButton.vue'
import { activityCarbon, activityMethods, carbonMonthly, carbonNumber, carbonRate, carbonTonnes, carbonTotal, emissionKinds, emptyCarbonPlan,
  loadDemoCarbonPlan, storeDemoCarbonPlan, type CarbonEditorMode, type CarbonPlan, type EmissionKind } from './carbonAnalysis'
import { downloadReportCsv } from './energy'
import { siteDate } from './energyCalendar'
import { updateRouteQuery, useMonitorQuery } from './navigation'
import { session } from './session'
import { currentStation, parkSite } from './siteInventory'

const query = useMonitorQuery()
const EnergyCarbonBoard = defineAsyncComponent(() => import('./EnergyCarbonBoard.vue'))
const views = [{ id: 'overview', label: '碳排总览' }, { id: 'board', label: '能碳大屏' }, { id: 'details', label: '碳排详情' }, { id: 'review', label: '碳排核查' },
  { id: 'projects', label: '减碳考核' }, { id: 'budget', label: '碳预算' }, { id: 'reports', label: '碳排报表' },
  { id: 'sources', label: '排放源' }, { id: 'factors', label: '因子库' }] as const
const percent = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })
const demo = computed(() => session.value?.mode === 'demo')
const siteId = computed(() => demo.value ? parkSite : currentStation)
const siteName = computed(() => demo.value ? '园区示例站' : '当前采集站')
const available = computed(() => !query.value.get('site') || query.value.get('site') === siteId.value)
const currentYear = Number(siteDate(Date.now()).slice(0, 4))
const year = computed(() => {
  const requested = Number(query.value.get('year'))
  return Number.isInteger(requested) && requested >= 1900 && requested <= 2100 ? requested : currentYear
})
const tab = computed(() => views.find(view => view.id === query.value.get('tab'))?.id ?? 'overview')
const month = computed(() => {
  const choice = query.value.get('month')
  return choice && /^\d{4}-(0[1-9]|1[0-2])$/.test(choice) && choice.startsWith(String(year.value)) ? choice : ''
})
const kind = computed(() => {
  const choice = query.value.get('kind')
  return choice && Object.hasOwn(emissionKinds, choice) ? choice as EmissionKind : ''
})
const plan = shallowRef<CarbonPlan>(emptyCarbonPlan())
const ledger = computed(() => inventory(plan.value, year.value, siteDate(Date.now()).slice(0, 7)))
const assessment = computed(() => assessProjects(plan.value, ledger.value))
const pdfReport = computed(() => carbonPdf(siteName.value, demo.value, plan.value, ledger.value, assessment.value))
const reviewSource = computed(() => query.value.get('source') ?? '')
const editor = ref<{ mode: CarbonEditorMode; id?: string; sourceId?: string; period?: string }>()
const feedback = ref('')
const actionError = ref('')
const grain = ref<'month' | 'year'>('month')
const pickedBar = ref('')
const annualRows = computed(() => plan.value.activities.filter(row => row.month.startsWith(year.value + '-')))
const detailRows = computed(() => annualRows.value.filter(row => (!month.value || row.month === month.value) &&
  (!kind.value || row.kind === kind.value)).sort((a, b) => b.month.localeCompare(a.month) || a.sourceName.localeCompare(b.sourceName, 'zh-CN')))
const value = computed(() => carbonTonnes(carbonTotal(annualRows.value)))
const budget = computed(() => plan.value.budgets[year.value])
const budgetUse = computed(() => budget.value ? value.value / budget.value * 100 : 0)
const monthly = computed(() => carbonMonthly(annualRows.value, year.value))
const yearly = computed(() => {
  const count = Math.min(year.value - 1899, 5)
  return Array.from({ length: count }, (_, index) => {
    const period = String(year.value - count + index + 1)
    const rows = plan.value.activities.filter(row => row.month.startsWith(period + '-'))
    return { period, entries: rows.length, kg: rows.length ? carbonTotal(rows) : null }
  })
})
const chart = computed(() => grain.value === 'month' ? monthly.value : yearly.value)
const maxBar = computed(() => Math.max(1, ...chart.value.map(row => row.kg ?? 0)))
const activeBar = computed(() => chart.value.find(row => row.period === pickedBar.value) ?? [...chart.value].reverse().find(row => row.entries > 0))
const shares = computed(() => Object.entries(emissionKinds).map(([key, label]) => {
  const tonnes = carbonTonnes(carbonTotal(annualRows.value.filter(row => row.kind === key)))
  return { key, label, tonnes, percent: value.value > 0 ? tonnes / value.value * 100 : 0 }
}))

watch([demo, () => session.value?.user?.id, available], ([isDemo, , scoped]) => {
  plan.value = isDemo && scoped ? loadDemoCarbonPlan(siteId.value, currentYear) : emptyCarbonPlan()
  editor.value = undefined
  feedback.value = ''
  actionError.value = ''
}, { immediate: true })

watch([year, tab], () => {
  feedback.value = actionError.value = pickedBar.value = ''
  editor.value = undefined
})

function changeYear(event: Event) {
  const input = event.target as HTMLInputElement
  const value = input.valueAsNumber
  if (!input.validity.valid || !Number.isInteger(value)) { input.value = String(year.value); return }
  updateRouteQuery({ year: value === currentYear ? null : value, month: null })
}

function chooseView(view: typeof views[number]['id']) {
  updateRouteQuery({ tab: view === 'overview' ? null : view, source: null })
  feedback.value = ''
}

function openPeriod(period: string) {
  updateRouteQuery({ tab: 'details', year: Number(period.slice(0, 4)) === currentYear ? null : period.slice(0, 4),
    month: period.length === 7 ? period : null, kind: null }, { replace: false })
}

function review(source: string, periodYear = year.value) {
  updateRouteQuery({ tab: 'review', source, year: periodYear === currentYear ? null : periodYear, month: null }, { replace: false })
}

function editActivity(sourceId: string, period: string, id?: string) {
  feedback.value = actionError.value = ''
  editor.value = { mode: 'activity', sourceId, period, id }
}

function enterpriseReport() {
  exportCarbonReport(siteName.value, demo.value, plan.value, ledger.value, assessment.value)
}

function open(mode: CarbonEditorMode, id?: string) {
  actionError.value = ''
  feedback.value = ''
  editor.value = { mode, id }
}

function save(next: CarbonPlan, message: string) {
  if (!available.value) return
  try {
    if (demo.value) storeDemoCarbonPlan(siteId.value, next)
    plan.value = next
    actionError.value = ''
    editor.value = undefined
    feedback.value = message
  } catch { actionError.value = '浏览器无法保存演示测算，请检查存储设置。' }
}

function formatTonne(kg: number | null) {
  if (kg === null) return '—'
  return kg > 0 && kg < 1 ? '< 0.001' : carbonNumber(carbonTonnes(kg))
}

function exportDetails() {
  if (!detailRows.value.length) return
  downloadReportCsv([
    ['站点', '测算范围', '月份（北京时间）', '排放源', '类型', '活动量', '活动单位', '活动出处', '采集方式',
      '因子', '因子年份', '因子出处', '因子（kgCO₂e/单位）', '排放（tCO₂e）'],
    ...detailRows.value.map(row => [siteName.value, demo.value ? '演示测算' : '本站临时测算', row.month, row.sourceName,
      emissionKinds[row.kind], row.quantity, row.factor.unit, row.reference, activityMethods[row.method],
      row.factor.name, row.factor.year, row.factor.reference, row.factor.kgPerUnit, carbonTonnes(activityCarbon(row))]),
  ], `碳排详情-${year.value}.csv`)
}

function exportReport() {
  if (!annualRows.value.length) return
  downloadReportCsv([
    ['站点', '测算范围', '月份（北京时间）', '活动记录数', '碳排放（tCO₂e）', '年度预算（tCO₂e）'],
    ...monthly.value.map(row => [siteName.value, demo.value ? '演示测算' : '本站临时测算', row.period,
      row.entries, row.kg === null ? null : carbonTonnes(row.kg), null]),
    [siteName.value, demo.value ? '演示测算' : '本站临时测算', '年度合计 ' + year.value, annualRows.value.length, value.value, budget.value ?? null],
  ], `碳排报表-${year.value}.csv`)
}
</script>

<template>
  <main class="business-page carbon-page" aria-labelledby="carbon-title">
    <header class="carbon-heading">
      <h1 id="carbon-title">能碳分析</h1>
      <div v-if="available" class="carbon-context"><span>{{ siteName }}</span><span>{{ demo ? '演示测算' : '本站临时测算' }}</span></div>
    </header>

    <p v-if="!available" class="business-surface carbon-empty" role="status">所选站点暂无可显示的能碳工作区。</p>
    <template v-else>
      <div class="business-surface carbon-tabs" role="group" aria-label="能碳视图">
        <button v-for="view in views" :key="view.id" type="button" :aria-pressed="view.id === tab"
          @click="chooseView(view.id)">{{ view.label }}</button>
      </div>
      <div class="carbon-controls">
        <label>统计年度 <input type="number" aria-label="统计年度" :value="year" min="1900" max="2100" step="1" required @change="changeYear" /></label>
        <p v-if="demo" class="carbon-mode-note">本站排放源 · 北京时间 · 合成用量与示例因子 · 仅存本浏览器</p>
        <p v-else class="carbon-mode-note">核算边界为本站排放源 · 当前无实测用电接口 · 填报仅保留至离开页面</p>
      </div>
      <p v-if="feedback" class="carbon-feedback" role="status">{{ feedback }}</p>

      <EnergyCarbonBoard v-if="tab === 'board'" :plan="plan" :ledger="ledger" :assessment="assessment"
        :site-id="siteId" :site-name="siteName" :demo="demo" @review="review" @activity="editActivity" />
      <template v-else-if="tab === 'overview'">
        <section class="carbon-metrics" aria-label="年度碳排指标">
          <article class="business-surface carbon-metric"><span>{{ year }} 年已填报排放量</span>
            <strong>{{ annualRows.length ? displayTonnes(value) : '—' }}<small v-if="annualRows.length">tCO₂e</small></strong></article>
          <article class="business-surface carbon-metric"><span>排放源</span><strong>{{ plan.sources.length }}<small>项</small></strong></article>
          <article class="business-surface carbon-metric"><span>活动记录</span><strong>{{ annualRows.length }}<small>条</small></strong></article>
          <article class="business-surface carbon-metric"><span>预算使用率</span>
            <strong :class="{ 'carbon-over-budget': budgetUse > 100 }">{{ budget && annualRows.length ? percent.format(budgetUse) : '—' }}<small v-if="budget && annualRows.length">%</small></strong></article>
        </section>
        <div class="carbon-dashboard-grid">
          <section class="business-surface carbon-panel" aria-labelledby="carbon-trend-title">
            <header class="carbon-panel-head"><h2 id="carbon-trend-title">碳排趋势</h2>
              <div class="business-segments" role="group" aria-label="碳排趋势周期">
                <button type="button" :aria-pressed="grain === 'month'" @click="grain = 'month'">按月</button>
                <button type="button" :aria-pressed="grain === 'year'" @click="grain = 'year'">按年</button>
              </div>
            </header>
            <template v-if="activeBar">
              <div class="carbon-chart-meta"><span>tCO₂e</span><span>{{ activeBar.period }} · {{ activeBar.kg === null ? '无填报' : formatTonne(activeBar.kg) + ' tCO₂e' }}</span></div>
              <div class="carbon-chart" :style="{ '--carbon-buckets': chart.length }" role="group" aria-label="碳排趋势图">
                <button v-for="row in chart" :key="row.period" type="button" class="carbon-chart-column"
                  :aria-label="row.period + (row.kg === null ? ' 无填报' : ' ' + formatTonne(row.kg) + ' 吨二氧化碳当量')"
                  :aria-pressed="activeBar.period === row.period" @click="pickedBar = row.period">
                  <span class="carbon-chart-track"><i v-if="row.kg !== null" :style="{ height: Math.max(2, row.kg / maxBar * 100) + '%' }" /></span>
                  <span>{{ grain === 'month' ? Number(row.period.slice(5)) + '月' : row.period }}</span>
                </button>
              </div>
              <div v-if="activeBar.entries" class="carbon-chart-detail">
                <button type="button" class="carbon-link detail-link" @click="openPeriod(activeBar.period)">
                  查看该期明细 <ArrowUpRight :size="14" aria-hidden="true" />
                </button>
              </div>
            </template>
            <p v-else class="carbon-empty" role="status">当前统计范围暂无活动量。</p>
          </section>
          <section class="business-surface carbon-panel" aria-labelledby="carbon-share-title">
            <header class="carbon-panel-head"><h2 id="carbon-share-title">排放类型占比</h2></header>
            <div v-if="value > 0" class="carbon-shares">
              <div v-for="share in shares" :key="share.key" :data-kind="share.key">
                <span>{{ share.label }}</span><strong>{{ carbonNumber(share.tonnes) }} tCO₂e · {{ percent.format(share.percent) }}%</strong>
                <meter :aria-label="share.label + '占比'" min="0" max="100" :value="share.percent" />
              </div>
            </div>
            <p v-else class="carbon-empty">当前年度无可分摊的排放量。</p>
          </section>
        </div>
        <div v-if="!plan.sources.length" class="carbon-actions">
          <button type="button" class="button primary" @click="chooseView('factors')">设置第一个排放因子</button>
          <span class="carbon-mode-note">建立排放因子后，可登记排放源、填报活动量并设置年度预算。</span>
        </div>
        <section v-else class="business-surface carbon-panel">
          <header class="carbon-panel-head">
            <h2>排放分解 · tCO₂e</h2>
            <span class="carbon-mode-note">已结束月份缺报或仅有单日数据 {{ ledger.sources.reduce((n, row) => n + row.gaps.length, 0) }} 项</span>
            <button type="button" class="button outline" @click="open('activity')"><Plus :size="15" aria-hidden="true" />新增活动量</button>
          </header>
          <div class="carbon-table-scroll" role="region" aria-label="分源排放月历" tabindex="0">
            <table class="carbon-table carbon-matrix">
              <thead><tr><th>排放源</th><th v-for="(_, i) in monthly" :key="i">{{ i + 1 }}月</th><th>合计</th><th>核查状态</th></tr></thead>
              <tbody><tr v-for="s in ledger.sources" :key="s.source.id">
                <th>{{ s.source.name }}</th>
                <td v-for="cell in s.cells" :key="cell.period">
                  <button v-if="cell.row || cell.period <= ledger.currentMonth" class="carbon-link"
                    :class="{ 'carbon-issue': cell.state === '缺报' || cell.state === '单日' }"
                    :aria-label="s.source.name + ' ' + cell.period + ' ' + cell.state"
                    @click="editActivity(s.source.id, cell.period, cell.row?.id)">
                    {{ cell.state === '单日' ? '单日' : cell.row ? displayTonnes(cell.tonnes) : cell.state === '缺报' ? '补报' : '填报' }}
                  </button>
                  <span v-else>—</span>
                </td>
                <td>{{ displayTonnes(s.tonnes) }}</td>
                <td><button class="carbon-link" @click="review(s.source.id)">{{ s.state }} <ArrowUpRight :size="14" /></button></td>
              </tr></tbody>
            </table>
          </div>
        </section>
      </template>

      <CarbonReviewPanel v-else-if="tab === 'review'" :key="year + reviewSource" :ledger="ledger" :plan="plan" :source-id="reviewSource"
        :storage-error="actionError" @activity="editActivity" @save="save" @report="enterpriseReport">
        <ReportPdfButton :report="pdfReport" />
      </CarbonReviewPanel>
      <CarbonProjectsPanel v-else-if="tab === 'projects'" :key="year" :ledger="ledger" :plan="plan" :assessment="assessment"
        :storage-error="actionError" @save="save" @review="review" />

      <section v-else-if="tab === 'details'" class="business-surface carbon-panel" aria-labelledby="carbon-details-title">
        <header class="carbon-panel-head"><h2 id="carbon-details-title">碳排详情</h2>
          <div class="carbon-actions">
            <button type="button" class="button outline" :disabled="!detailRows.length" @click="exportDetails"><Download :size="15" aria-hidden="true" />导出明细 CSV</button>
            <button type="button" class="button primary" :disabled="!plan.sources.length" @click="open('activity')"><Plus :size="15" aria-hidden="true" />新增活动量</button>
          </div>
        </header>
        <div class="carbon-filters">
          <label>月份 <select :value="month" @change="updateRouteQuery({ month: ($event.target as HTMLSelectElement).value || null })">
            <option value="">全年</option><option v-for="entry in monthly" :key="entry.period" :value="entry.period">{{ entry.period }}</option>
          </select></label>
          <label>类型 <select :value="kind" @change="updateRouteQuery({ kind: ($event.target as HTMLSelectElement).value || null })">
            <option value="">全部类型</option><option v-for="(label, id) in emissionKinds" :key="id" :value="id">{{ label }}</option>
          </select></label>
          <span>{{ detailRows.length }} 条活动记录</span>
        </div>
        <div v-if="detailRows.length" class="carbon-table-scroll" role="region" aria-label="碳排详情列表" tabindex="0">
          <table class="carbon-table">
            <thead><tr><th scope="col">月份</th><th scope="col">排放源 / 类型</th><th scope="col">活动量 / 出处</th>
              <th scope="col">因子（kgCO₂e/单位）</th><th scope="col">碳排放（tCO₂e）</th><th scope="col">操作</th></tr></thead>
            <tbody><tr v-for="row in detailRows" :key="row.id" :data-activity-id="row.id">
              <th scope="row">{{ row.month }}</th><td>{{ row.sourceName }}<small>{{ emissionKinds[row.kind] }}</small></td>
              <td>{{ carbonNumber(row.quantity) }} {{ row.factor.unit }}<small>{{ activityMethods[row.method] }} · {{ row.reference }}</small></td>
              <td>{{ carbonRate(row.factor.kgPerUnit) }}<small>{{ row.factor.year }} · {{ row.factor.reference }}</small></td>
              <td>{{ formatTonne(activityCarbon(row)) }}</td>
              <td><div class="carbon-row-actions">
                <button class="carbon-link" type="button" @click="open('activity', row.id)">更正</button>
                <button class="carbon-link" type="button" @click="open('delete-activity', row.id)">移除</button>
              </div></td>
            </tr></tbody>
          </table>
        </div>
        <p v-else class="carbon-empty" role="status">{{ plan.sources.length ? '当前筛选范围暂无活动量。' : '请先在因子库与排放源中建立填报口径。' }}</p>
      </section>

      <section v-else-if="tab === 'reports'" class="business-surface carbon-panel" aria-labelledby="carbon-reports-title">
        <header class="carbon-panel-head"><h2 id="carbon-reports-title">碳排报表</h2>
          <div class="carbon-actions">
            <button type="button" class="button outline" :disabled="!annualRows.length" @click="exportReport"><Download :size="15" aria-hidden="true" />导出报表 CSV</button>
            <ReportPdfButton :report="pdfReport" />
            <button type="button" class="button primary" :disabled="!annualRows.length" @click="enterpriseReport"><Download :size="15" />导出企业报告</button>
          </div>
        </header>
        <p v-if="annualRows.length" class="carbon-remark">企业报告含核算边界、活动依据、内部核查和考核结果，可用浏览器打开并打印。年度合计含单日填报。</p>
        <p v-if="!annualRows.length" class="carbon-empty" role="status">当前年度暂无可导出的活动量。</p>
        <div v-else class="carbon-table-scroll" role="region" aria-label="年度碳排报表" tabindex="0">
          <table class="carbon-table">
            <thead><tr><th scope="col">月份（北京时间）</th><th scope="col">活动记录数</th><th scope="col">碳排放（tCO₂e）</th></tr></thead>
            <tbody><tr v-for="row in monthly" :key="row.period">
              <th scope="row">
                <button v-if="row.entries" type="button" class="carbon-link detail-link" :aria-label="'查看 ' + row.period + ' 碳排详情'"
                  @click="openPeriod(row.period)">{{ row.period }} <ArrowUpRight :size="13" aria-hidden="true" /></button>
                <span v-else>{{ row.period }}</span>
              </th>
              <td>{{ row.entries }}</td><td>{{ formatTonne(row.kg) }}</td></tr></tbody>
            <tfoot><tr><th scope="row">年度合计</th><td>{{ annualRows.length }}</td><td>{{ carbonNumber(value) }}</td></tr></tfoot>
          </table>
        </div>
      </section>

      <section v-else-if="tab === 'sources'" class="business-surface carbon-panel" aria-labelledby="carbon-sources-title">
        <header class="carbon-panel-head"><h2 id="carbon-sources-title">排放源</h2>
          <button type="button" class="button primary" :disabled="!plan.factors.length" @click="open('source')"><Plus :size="15" aria-hidden="true" />新增排放源</button>
        </header>
        <div v-if="plan.sources.length" class="carbon-table-scroll" role="region" aria-label="排放源列表" tabindex="0">
          <table class="carbon-table">
            <thead><tr><th scope="col">排放源</th><th scope="col">排放类型</th><th scope="col">当前因子</th><th scope="col">操作</th></tr></thead>
            <tbody><tr v-for="row in plan.sources" :key="row.id">
              <th scope="row">{{ row.name }}</th><td>{{ emissionKinds[row.kind] }}</td><td>{{ plan.factors.find(factor => factor.id === row.factorId)?.name ?? '待选' }}</td>
              <td><div class="carbon-row-actions">
                <button type="button" class="carbon-link" @click="open('source', row.id)">编辑</button>
                <button type="button" class="carbon-link" @click="open('delete-source', row.id)">移除</button>
              </div></td>
            </tr></tbody>
          </table>
        </div>
        <p v-else class="carbon-empty">{{ plan.factors.length ? '暂无排放源。' : '请先在因子库新增排放因子。' }}</p>
      </section>

      <section v-else-if="tab === 'factors'" class="business-surface carbon-panel" aria-labelledby="carbon-factors-title">
        <header class="carbon-panel-head"><h2 id="carbon-factors-title">因子库</h2>
          <button type="button" class="button primary" @click="open('factor')"><Plus :size="15" aria-hidden="true" />新增排放因子</button>
        </header>
        <div v-if="plan.factors.length" class="carbon-table-scroll" role="region" aria-label="排放因子列表" tabindex="0">
          <table class="carbon-table">
            <thead><tr><th scope="col">因子</th><th scope="col">系数与单位</th><th scope="col">年份</th><th scope="col">出处</th><th scope="col">操作</th></tr></thead>
            <tbody><tr v-for="row in plan.factors" :key="row.id">
              <th scope="row">{{ row.name }}</th><td>{{ carbonRate(row.kgPerUnit) }} kgCO₂e/{{ row.unit }}</td><td>{{ row.year }}</td><td>{{ row.reference }}</td>
              <td><div class="carbon-row-actions">
                <button type="button" class="carbon-link" @click="open('factor', row.id)">编辑</button>
                <button type="button" class="carbon-link" @click="open('delete-factor', row.id)">移除</button>
              </div></td>
            </tr></tbody>
          </table>
        </div>
        <p v-else class="carbon-empty">暂无排放因子，请按所采用口径记录数值、年份和出处。</p>
      </section>

      <section v-else class="business-surface carbon-panel" aria-labelledby="carbon-budget-title">
        <header class="carbon-panel-head"><h2 id="carbon-budget-title">{{ year }} 年碳预算</h2>
          <div class="carbon-actions">
            <button v-if="budget" type="button" class="button outline" @click="open('delete-budget')">移除预算</button>
            <button type="button" class="button primary" @click="open('budget')">设置预算</button>
          </div>
        </header>
        <template v-if="budget">
          <dl class="carbon-budget-totals">
            <div><dt>年度预算</dt><dd>{{ carbonNumber(budget) }} tCO₂e</dd></div>
            <div><dt>已填报碳排放</dt><dd>{{ annualRows.length ? displayTonnes(value) + ' tCO₂e' : '—' }}</dd></div>
            <div><dt>{{ value > budget ? '超出预算' : '剩余预算' }}</dt><dd>{{ annualRows.length ? displayTonnes(Math.abs(budget - value)) + ' tCO₂e' : '—' }}</dd></div>
          </dl>
          <div v-if="annualRows.length" class="carbon-budget-progress">
            <progress max="100" :value="Math.min(100, budgetUse)" aria-label="年度碳预算使用率" />
            <strong :class="{ 'carbon-over-budget': budgetUse > 100 }">{{ percent.format(budgetUse) }}%</strong>
          </div>
        </template>
        <p v-else class="carbon-empty">本年度尚未设置碳预算。</p>
      </section>
    </template>

    <CarbonPlanEditor v-if="available && editor" :key="editor.mode + (editor.id ?? '')" :mode="editor.mode" :id="editor.id"
      :source-id="editor.sourceId" :period="editor.period" :plan="plan" :year="year" :demo="demo" :storage-error="actionError" @close="editor = undefined" @save="save" />
  </main>
</template>
