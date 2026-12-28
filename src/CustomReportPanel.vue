<script setup lang="ts">
import './custom-report.css'
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useReportTemplates } from './useReportTemplates'
import { Cloud, RefreshCw, CopyPlus, Download, Pencil, Play, Power, Printer, RotateCw, Trash2 } from 'lucide-vue-next'
import OpsDialog from './OpsDialog.vue'
import ReportPdfButton from './ReportPdfButton.vue'
import ReportViewTabs from './ReportViewTabs.vue'
import { apiFetch, session } from './session'
import { allows } from './permissions'
import { currentStation, hasCurrentStationAccess } from './siteScope'
import { updateRouteQuery, useMonitorQuery } from './navigation'
import { circuitList, downloadReportCsv, type Span } from './energy'
import { normalizeQuerySamples, queryTime } from './dataQuery'
import { buildCustomRows, customReportSpan, defaultCustomConfig, historicRequest, maxReportCircuits,
  reportFields, reportGranularities, restoreReportConfig, type CustomFeed, type CustomField, type CustomReportConfig,
  type CustomRow, type ReportGranularity } from './customReport'
import type { Point } from './model'

const props = defineProps<{ points: Point[]; timestamp?: number; telemetryError?: boolean }>()
const query = useMonitorQuery('reports')
const circuits = computed(() => props.points.length ? circuitList(props.points).filter(circuit => props.points.some(point => point.id === circuit.id && point.unit === 'kW')) : [])
const config = ref<CustomReportConfig>(defaultCustomConfig('', Date.now()))
const selectedId = ref(query.value.get('template') ?? '')
const selectedCount = computed(() => config.value.circuits.filter(id => circuits.value.some(item => item.id === id)).length)
const selectedFields = computed(() => reportFields.filter(item => config.value.fields.includes(item.id)))
const scopeKey = computed(() => {
  const auth = session.value
  const actor = auth?.mode === 'demo' ? 'demo' : auth?.user?.id
  return actor && allows('analysis.view') && hasCurrentStationAccess() ? 'huineng.reports.templates.v1.' + encodeURIComponent(JSON.stringify([actor, currentStation])) : ''
})
const { templates, remote, state, warning, readOnly, writable, reload, persist, canImport, importLocal, legacy } =
  useReportTemplates(scopeKey, computed(() => circuits.value.map(item => item.id)))
const selected = computed(() => templates.value.find(item => item.id === selectedId.value))
const rows = shallowRef<CustomRow[]>([])
const reportSpan = shallowRef<Span>()
const issue = ref('')
const changeNotice = ref('')
const pending = ref(false)
const dirty = ref(false)
const dialog = ref<'save' | 'rename' | 'delete'>()
const name = ref('')
const editError = ref('')
const loadingDirectory = computed(() => !circuits.value.length && props.timestamp === undefined && !props.telemetryError)
const failureCount = computed(() => new Set(rows.value.filter(row => row.state === '读取失败').map(row => row.circuit.id)).size)
const canExport = computed(() => rows.value.length > 0 && rows.value.some(row => row.state !== '读取失败'))
const formattedNumber = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 })
let active: AbortController | undefined
let initialized = false

function clear() {
  active?.abort()
  active = undefined
  pending.value = false
  rows.value = []
  reportSpan.value = undefined
  issue.value = ''
}

const appliedName = ref('')
async function generate(templateName = '') {
  clear()
  dirty.value = false
  const selectedCircuits = circuits.value.filter(item => config.value.circuits.includes(item.id)).slice(0, maxReportCircuits)
  if (!allows('analysis.view') || !selectedCircuits.length || !selectedFields.value.length) return
  const window = customReportSpan(config.value)
  const request = window && historicRequest(window, Date.now())
  if (!window || !request) { issue.value = '请选择最近 7 天内的有效起止时间。'; return }
  const granularity = config.value.granularity
  const controller = new AbortController()
  active = controller
  pending.value = true
  try {
    const responses = await Promise.allSettled(selectedCircuits.map(async ({ id }) => {
      const search = new URLSearchParams({ point: id, hours: String(request.hours) })
      if (request.end !== undefined) search.set('end', String(request.end))
      const response = await apiFetch('/api/history?' + search,
        { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8500)]), cache: 'no-store' })
      if (!response.ok) throw new Error('History request failed')
      const feed = await response.json() as { point: string; unit: string; source?: string; samples?: unknown; stepMs?: number }
      if (feed.point !== id || feed.unit !== 'kW' || !Array.isArray(feed.samples)) throw new Error('Unexpected history feed')
      return [id, { samples: normalizeQuerySamples(feed.samples), hours: request.hours, step: feed.stepMs ?? 0, source: feed.source ?? '' }] as const
    }))
    if (controller.signal.aborted) return
    const feeds = new Map<string, CustomFeed>(responses.flatMap(result => result.status === 'fulfilled' ? [result.value] : []))
    rows.value = buildCustomRows(selectedCircuits, feeds, window, granularity)
    appliedName.value = templateName
    reportSpan.value = window
  } finally {
    if (active === controller) { active = undefined; pending.value = false }
  }
}

function setField(id: CustomField, checked: boolean) {
  config.value.fields = checked ? [...config.value.fields, id] : config.value.fields.filter(item => item !== id)
}

function setCircuit(id: string, checked: boolean) {
  if (checked && selectedCount.value >= maxReportCircuits) return
  config.value.circuits = checked ? [...config.value.circuits, id] : config.value.circuits.filter(item => item !== id)
}

async function restoreDefault() {
  config.value = defaultCustomConfig(circuits.value[0]?.id ?? '', Date.now())
  selectedId.value = ''
  updateRouteQuery({ template: null })
  changeNotice.value = ''
  await nextTick()
  void generate()
}

async function applyTemplate(template = selected.value) {
  if (!template?.enabled) return
  const restored = restoreReportConfig(template, circuits.value.map(item => item.id), Date.now())
  config.value = restored.config
  selectedId.value = template.id
  updateRouteQuery({ template: template.id })
  changeNotice.value = restored.moved ? '模板原时段超出历史范围，已采用最近同长度时段。' : ''
  if (!config.value.circuits.length) changeNotice.value = '模板所选回路当前不可用，请重新勾选。'
  await nextTick()
  void generate(template.name)
}

function editTemplate(operation: 'save' | 'rename' | 'delete') {
  editError.value = ''
  name.value = operation === 'rename' ? selected.value?.name ?? '' : ''
  dialog.value = operation
}

async function saveTemplate() {
  const label = name.value.normalize('NFKC').trim()
  const operation = dialog.value
  const target = selected.value
  const key = scopeKey.value
  if (!operation || !writable.value || !key || (operation !== 'save' && !target) || (operation !== 'delete' && !label)) return
  const savedConfig = { ...config.value, circuits: [...config.value.circuits], fields: [...config.value.fields] }
  const span = customReportSpan(savedConfig)
  if (operation === 'save' && (!span || !historicRequest(span, Date.now()) || !selectedCount.value || !selectedFields.value.length)) {
    editError.value = '请先设置可用的回路、字段与时段。'
    return
  }
  const id = operation === 'save' ? globalThis.crypto.randomUUID() : target!.id
  try {
    const saved = await persist(key, current => {
      if (operation === 'delete') return current.filter(item => item.id !== id)
      if (current.some(item => item.id !== id && item.name.toLocaleLowerCase() === label.toLocaleLowerCase())) throw new Error('已存在同名模板。')
      if (operation === 'rename') return current.map(item => item.id === id ? { ...item, name: label } : item)
      if (current.length >= 30) throw new Error('模板数量已达 30 个。')
      return [...current, { id, name: label, enabled: true, config: savedConfig }]
    })
    if (scopeKey.value !== key || !saved) { dialog.value = undefined; return }
    selectedId.value = operation === 'delete' ? '' : id
    if (operation === 'delete' && query.value.get('template') === id) updateRouteQuery({ template: null })
    dialog.value = undefined
  } catch (cause) { editError.value = cause instanceof Error && cause.name === 'Error' ? cause.message : '模板暂时无法保存。' }
}

async function toggleTemplate() {
  const target = selected.value
  if (!target) return
  try {
    if (!await persist(scopeKey.value, current => current.map(item => item.id === target.id ? { ...item, enabled: !item.enabled } : item))) return
    if (selected.value?.enabled === false && query.value.get('template') === target.id) updateRouteQuery({ template: null })
    editError.value = ''
  } catch { editError.value = '模板状态暂时无法保存。' }
}

function exportCsv() {
  if (!canExport.value) return
  const headers = ['数据来源', '回路', '测点', '开始时间（北京时间）', '结束时间（北京时间）', ...selectedFields.value.map(item => item.name), '数据状态']
  downloadReportCsv([headers, ...rows.value.map(row => [row.source || null, row.circuit.name, row.circuit.id, queryTime(row.start), queryTime(row.end),
    ...selectedFields.value.map(field => {
      const value = row.cells[field.id]
      return typeof value === 'number' ? Number(value.toFixed(3)) : value
    }), row.state])], `汇能智能-自定义报表-${config.value.from.slice(0, 10)}.csv`)
}

const cell = (value: string | number | null) => value == null ? '—' : typeof value === 'number' ? formattedNumber.format(value) : value
const pdfHeaders: Record<CustomField, string> = {
  energy: '估算用电量\n(kWh)', peak: '采样峰值\n(kW)', peakTime: '峰值时刻',
  minimum: '采样最低值\n(kW)', minimumTime: '最低值时刻', average: '平均负荷\n(kW)',
  coverage: '有效覆盖', count: '有效样本', missing: '缺测样本',
}
function intervalTime(row: CustomRow) {
  const start = queryTime(row.start), end = queryTime(row.end)
  return start.slice(0, 10) === end.slice(0, 10)
    ? start.slice(0, 10) + '\n' + start.slice(11, 16) + '-' + end.slice(11, 16)
    : start.slice(5, 16) + '\n至 ' + end.slice(5, 16)
}
const pdfReport = computed(() => ({
  title: '自定义运行报表' + (appliedName.value ? ' · ' + appliedName.value : ''),
  subtitle: [reportGranularities.find(entry => entry.id === config.value.granularity)?.name,
    config.value.from.replace('T', ' ') + ' 至 ' + config.value.to.replace('T', ' '), '北京时间',
    ...new Set(rows.value.map(row => row.source))].filter(Boolean).join('   /   '),
  filename: '汇能智能-自定义报表-' + config.value.from.slice(0, 10),
  columns: ['回路\n测点', '统计时段', ...selectedFields.value.map(field => pdfHeaders[field.id]), '数据状态'],
  rows: rows.value.map(row => [row.circuit.name + '\n' + row.circuit.id, intervalTime(row),
    ...selectedFields.value.map(field => cell(row.cells[field.id])), row.state]),
  note: '时段均按起止时间列示。电量与平均负荷仅统计连续有效采样，缺测以 — 标记。部分覆盖时不推算未采集时段。',
}))
const print = () => globalThis.print()

watch(scopeKey, () => {
  active?.abort()
  clear()
  initialized = false
  selectedId.value = ''
  dialog.value = undefined
  editError.value = ''
  changeNotice.value = ''
  name.value = ''
  config.value = defaultCustomConfig('', Date.now())
})
watch(config, () => { clear(); dirty.value = initialized }, { deep: true })
watch([circuits, state], async ([list, status]) => {
  if (!list.length || initialized || (status === 'reading' && selectedId.value)) return
  initialized = true
  if (selected.value?.enabled) { await applyTemplate(); return }
  config.value = defaultCustomConfig(list[0].id, Date.now())
  await nextTick()
  void generate()
}, { immediate: true })
onBeforeUnmount(() => active?.abort())
</script>

<template>
  <main class="business-page custom-report" aria-labelledby="custom-report-title">
    <header class="custom-report-head"><h1 id="custom-report-title">运行报表</h1><span>历史数据 · 北京时间</span></header>
    <ReportViewTabs />

    <section class="business-surface custom-report-config" aria-label="自定义报表条件">
      <div class="custom-report-toolbar report-template-bar">
        <div class="custom-report-actions">
          <label>模板<select v-model="selectedId" :disabled="state === 'saving'"><option value="">选择模板</option><option v-for="item in templates" :key="item.id" :value="item.id">{{ item.name }}{{ item.enabled ? '' : '（停用）' }}</option></select></label>
          <button type="button" class="button outline" :disabled="!selected?.enabled" @click="applyTemplate()"><Play :size="14" aria-hidden="true" />应用模板</button>
          <button type="button" class="button outline" v-if="!readOnly" :disabled="!writable || !selectedCount || !selectedFields.length" @click="editTemplate('save')"><CopyPlus :size="14" aria-hidden="true" />另存模板</button>
        </div>
        <div class="custom-report-actions">
          <button v-if="selected && !readOnly" :disabled="!writable" type="button" class="button outline" @click="editTemplate('rename')"><Pencil :size="14" aria-hidden="true" />改名</button>
          <button v-if="selected && !readOnly" :disabled="!writable" type="button" class="button outline" @click="toggleTemplate"><Power :size="14" aria-hidden="true" />{{ selected.enabled ? '停用' : '启用' }}</button>
          <button v-if="selected && !readOnly" :disabled="!writable" type="button" class="button outline" @click="editTemplate('delete')"><Trash2 :size="14" aria-hidden="true" />删除</button>
          <button type="button" class="button outline" @click="restoreDefault"><RotateCw :size="14" aria-hidden="true" />恢复默认</button>
        </div>
        <div v-if="remote || warning" class="report-template-status">
          <span role="status"><Cloud v-if="remote" :size="15" aria-hidden="true" />{{ state === 'reading' ? '读取模板中' : state === 'saving' ? '正在保存' : readOnly ? '个人模板 · 只读' : '个人模板' }} · {{ templates.length }}/30</span>
          <button v-if="canImport" type="button" class="button outline" @click="importLocal">导入本机模板（{{ legacy.length }}）</button>
          <span v-if="warning" role="alert">{{ warning }}</span>
          <button type="button" class="button outline" :disabled="state === 'reading' || state === 'saving'" @click="reload">
            <RefreshCw :size="14" aria-hidden="true" />{{ warning ? '重新加载' : '刷新模板' }}
          </button>
        </div>
        <p v-if="editError && !dialog" class="custom-report-error" role="alert">{{ editError }}</p>
      </div>
      <form class="custom-report-toolbar" @submit.prevent="generate()">
        <div class="custom-report-actions">
          <label>起始时间<input v-model="config.from" type="datetime-local" required /></label>
          <label>结束时间<input v-model="config.to" type="datetime-local" required /></label>
          <label>聚合粒度 <select v-model="config.granularity"><option v-for="item in reportGranularities" :key="item.id" :value="item.id">{{ item.name }}</option></select></label>
        </div>
        <button type="submit" class="button primary" :disabled="pending || !selectedCount || !selectedFields.length">{{ pending ? '生成中' : '生成报表' }}</button>
      </form>
      <div class="custom-report-choices">
        <fieldset><legend>回路 <small>{{ selectedCount }}/{{ maxReportCircuits }}</small></legend>
          <label v-for="circuit in circuits" :key="circuit.id"><input type="checkbox" :checked="config.circuits.includes(circuit.id)"
            :disabled="!config.circuits.includes(circuit.id) && selectedCount === maxReportCircuits" @change="setCircuit(circuit.id, ($event.target as HTMLInputElement).checked)" />{{ circuit.name }}</label>
          <small v-if="!circuits.length">{{ loadingDirectory ? '正在读取回路' : '暂无可用的有功功率回路' }}</small>
        </fieldset>
        <fieldset><legend>字段</legend><label v-for="field in reportFields" :key="field.id"><input type="checkbox" :checked="config.fields.includes(field.id)"
          @change="setField(field.id, ($event.target as HTMLInputElement).checked)" />{{ field.name }}</label></fieldset>
      </div>
    </section>

    <p v-if="issue" class="business-surface custom-report-message custom-report-error" role="alert">{{ issue }}</p>
    <p v-if="changeNotice" class="custom-report-message" role="status">{{ changeNotice }}</p>
    <p v-if="pending || dirty" class="business-surface custom-report-message" role="status">{{ pending ? '正在读取所选回路的历史数据…' : '报表条件已修改。' }}</p>
    <section v-else-if="reportSpan" class="business-surface custom-report-result" aria-labelledby="custom-result-head">
      <header class="custom-report-toolbar"><div><h2 id="custom-result-head">自定义报表<span v-if="appliedName"> · {{ appliedName }}</span></h2>
        <p>{{ queryTime(reportSpan.start) }} 至 {{ queryTime(reportSpan.end) }} · 北京时间<span v-if="failureCount"> · {{ failureCount }} 条回路读取失败</span></p></div>
        <div class="custom-report-actions"><button type="button" class="button outline" :disabled="!canExport" @click="print"><Printer :size="15" aria-hidden="true" />打印</button>
          <ReportPdfButton :report="pdfReport" :disabled="!canExport || pending" />
          <button type="button" class="button outline" :disabled="!canExport" @click="exportCsv"><Download :size="15" aria-hidden="true" />导出 CSV</button></div>
      </header>
      <div class="custom-report-scroll" role="region" aria-label="自定义报表结果" tabindex="0"><table class="custom-report-table">
        <thead><tr><th scope="col">回路</th><th scope="col">统计时段</th><th v-for="field in selectedFields" :key="field.id" scope="col">{{ field.name }}</th><th scope="col">数据状态</th></tr></thead>
        <tbody><tr v-for="row in rows" :key="`${row.circuit.id}-${row.start}`"><th scope="row">{{ row.circuit.name }}<small>{{ row.circuit.id }}</small></th>
          <td>{{ queryTime(row.start) }}<small>至 {{ queryTime(row.end) }}</small></td><td v-for="field in selectedFields" :key="field.id">{{ cell(row.cells[field.id]) }}</td>
          <td><span :class="{ 'custom-report-warning': row.state !== '可用' }">{{ row.state }}</span><small v-if="row.source">{{ row.source }}</small></td></tr></tbody>
      </table></div>
    </section>
    <OpsDialog v-if="dialog" :title="dialog === 'save' ? '另存报表模板' : dialog === 'rename' ? '重命名模板' : '删除报表模板'" :busy="state === 'saving'" v-slot="{ close: dismissDialog }" @close="state !== 'saving' && (dialog = undefined)">
      <form class="ops-form" @submit.prevent="saveTemplate">
        <p v-if="dialog === 'delete'" class="ops-full">删除「{{ selected?.name }}」？</p>
        <label v-else class="ops-field ops-full"><span>模板名称</span><input v-model="name" required maxlength="40" /></label>
        <p v-if="editError" class="ops-error ops-full" role="alert">{{ editError }}</p>
        <div class="ops-form-actions ops-full"><button type="button" class="ops-button" :disabled="state === 'saving'" @click="dismissDialog">取消</button>
          <button type="submit" class="ops-button ops-primary" :disabled="!writable">{{ dialog === 'delete' ? '删除模板' : '保存模板' }}</button></div>
      </form>
    </OpsDialog>
  </main>
</template>
