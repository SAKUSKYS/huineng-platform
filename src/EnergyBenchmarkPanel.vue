<script setup lang="ts">
import { vRowSelection } from './rowSelection'
import './energy-benchmark.css'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { ChartColumnIncreasing, Download, Plus, RefreshCw } from 'lucide-vue-next'
import CompareChart from './CompareChart.vue'
import EnergyTabs from './EnergyTabs.vue'
import OpsDialog from './OpsDialog.vue'
import { buildCustomRows, historicRequest, type CustomFeed } from './customReport'
import { normalizeQuerySamples } from './dataQuery'
import { circuitList, downloadReportCsv, HOUR, type PowerCircuit } from './energy'
import { DAY, siteDate, siteDayStart } from './energyCalendar'
import { benchmarkDays, benchmarkIntensity, decodeBenchmarkBook, processError, productError, productionCents, productionError,
  productionUnits, seedBenchmarkBook, type BenchmarkBook, type Process, type Product, type ProductionRecord, type ProductionUnit } from './energyBenchmark'
import { fixedText, parseFixed } from './metering'
import { updateRouteQuery, useMonitorQuery } from './navigation'
import { allows } from './permissions'
import { apiFetch, session } from './session'
import { currentInventory, parkSite } from './siteInventory'
import { hasCurrentStationAccess } from './siteScope'
import { currentStation } from './projectProfile'
import { useAnalysisSetting } from './useAnalysisSetting'
import { inventoryBridgeUrl, useInventoryBridge } from './useInventoryBridge'
import type { Point } from './model'

const props = defineProps<{ points: Point[] }>()
const tabs = [{ id: 'analysis', label: '指标对标' }, { id: 'production', label: '产量产值' }, { id: 'config', label: '产品与工序' }] as const
const dateOpened = Date.now()
const maxDay = siteDate(dateOpened - DAY)
const today = siteDate(dateOpened)
const date = ref(maxDay)
const spanDays = ref<3 | 5>(5)
const query = useMonitorQuery('energy')
const tab = computed(() => tabs.find(item => item.id === query.value.get('benchmark'))?.id ?? 'analysis')
const demo = computed(() => session.value?.mode === 'demo')
const { frame, bridgeKey, snapshot, enabled, request } = useInventoryBridge()
const inventory = computed(() => currentInventory(demo.value, snapshot.value, []))
const projects = computed(() => hasCurrentStationAccess() ? inventory.value.projects : [])
const project = computed(() => projects.value.find(item => item.id === query.value.get('project')) ??
  projects.value.find(item => inventory.value.sites.some(site => site.id === query.value.get('site') && site.projectId === item.id)) ?? projects.value[0])
const sites = computed(() => inventory.value.sites.filter(item => item.projectId === project.value?.id))
const site = computed(() => sites.value.find(item => item.id === (query.value.get('site') ?? sites.value[0]?.id)))
const storageKey = computed(() => demo.value && site.value && allows('analysis.view') ? 'huineng.benchmark.demo.v1.' + encodeURIComponent(site.value.id) : '')
const storageError = ref('')
const localBook = shallowRef<BenchmarkBook>()
const remoteBook = useAnalysisSetting<BenchmarkBook>('benchmark', computed(() => !demo.value && site.value?.id === currentStation ? {} : undefined), raw => {
  const book = decodeBenchmarkBook(raw)
  if (!book || book.production.some(r => r.source !== 'manual')) throw new Error('能效档案格式无效')
  return book
})
const book = computed<BenchmarkBook|undefined>(() => demo.value ? localBook.value : remoteBook.value.value ??
  (['ready', 'saving'].includes(remoteBook.state.value) ? { version: 1, processes: [], products: [], production: [] } : undefined))
const editable = computed(() => demo.value ? !!storageKey.value : remoteBook.writable.value)
const stale = computed(() => !demo.value && remoteBook.state.value === 'stale')
const selectedId = ref('')
const selected = computed(() => {
  const process = book.value?.processes.find(item => item.point === query.value.get('point'))
  return book.value?.products.find(item => item.id === selectedId.value)
    ?? book.value?.products.find(item => item.processId === process?.id) ?? book.value?.products[0]
})
const activeProcess = computed(() => book.value?.processes.find(item => item.id === selected.value?.processId))
const localSite = computed(() => site.value?.id === (demo.value ? parkSite : currentStation))
const circuits = computed(() => localSite.value && props.points.length
  ? circuitList(props.points).filter(circuit => props.points.some(item => item.id === circuit.id && item.unit === 'kW')) : [])
const pointsById = computed(() => new Map(circuits.value.map(item => [item.id, item.name])))
const days = computed(() => benchmarkDays(date.value, spanDays.value))
const range = computed(() => days.value.length ? { start: days.value[0].start, end: days.value.at(-1)!.end } : undefined)
const dayLabels = computed(() => days.value.map(day => day.start + 12 * HOUR))
const inputs = shallowRef(new Map<string, CustomFeed>())
const pending = ref(false)
const refreshIndex = ref(0)
let loadedKey = ''

const products = computed(() => book.value?.products ?? [])
const processes = computed(() => book.value?.processes ?? [])
const freeCircuits = computed(() => circuits.value.filter(circuit => !processes.value.some(item => item.point === circuit.id)))
const freeProcesses = computed(() => processes.value.filter(process => !products.value.some(item => item.processId === process.id)))
const requestedPoints = computed(() => processes.value
  .filter(process => pointsById.value.has(process.point) && products.value.some(product => product.processId === process.id))
  .map(process => process.point).sort().join(','))
const production = computed(() => [...(book.value?.production ?? [])].sort((a, b) => b.day.localeCompare(a.day) || a.productId.localeCompare(b.productId)))
const daily = computed(() => {
  const window = range.value
  if (!window) return []
  const selectedCircuits: PowerCircuit[] = requestedPoints.value.split(',').filter(Boolean).map(id => ({ id, name: pointsById.value.get(id) ?? id }))
  const rows = buildCustomRows(selectedCircuits, inputs.value, window, 'day')
  return products.value.flatMap(product => {
    const point = processes.value.find(item => item.id === product.processId)?.point
    return days.value.map(day => {
      const reading = rows.find(row => row.circuit.id === point && row.start === day.start)
      const output = production.value.find(row => row.productId === product.id && row.day === day.day)
      return { product, day, reading, output, ...benchmarkIntensity(product, output, reading) }
    })
  })
})
const latest = computed(() => daily.value.filter(item => item.day.day === date.value))
const selectedLatest = computed(() => latest.value.find(item => item.product.id === selected.value?.id))
const breakdown = computed(() => daily.value.filter(item => item.product.id === selected.value?.id))
const hasTrend = computed(() => !pending.value && breakdown.value.some(row => row.byUnit !== null))
const trendMessage = computed(() => {
  if (pending.value) return '正在读取用电历史…'
  const point = activeProcess.value?.point
  if (!point || !pointsById.value.has(point)) return '计量回路未接入，无法核算电耗。'
  if (!inputs.value.has(point)) return '用电历史读取失败，请刷新重试。'
  if (!breakdown.value.some(row => row.output)) return '此时段尚未录入产量产值。'
  return '此时段暂无可核算的单位产品电耗。'
})
const tracks = computed(() => [{ id: 'estimate', name: '单位产品电耗', dash: '', color: 'var(--theme-chart-primary)',
  samples: breakdown.value.map(row => ({ time: row.day.start + 12 * HOUR, value: row.byUnit })) },
{ id: 'target', name: '当前目标', dash: '5 4', color: 'var(--theme-chart-3)',
  samples: breakdown.value.map(row => ({ time: row.day.start + 12 * HOUR, value: row.product.unitTarget / 1000 })) }])
const byId = (id: string) => products.value.find(item => item.id === id)
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 })
const display = (value: number | null | undefined) => value == null ? '—' : number.format(value)
const difference = (value: number | null | undefined) => value == null ? '—' : (value > 0 ? '+' : '') + number.format(value)

const modal = ref<'output' | 'process' | 'product'>()
const editing = ref('')
const formError = ref('')
const saved = ref('')
const busy = ref(false)
const formName = ref('')
const formPoint = ref('')
const formUnit = ref<ProductionUnit>('件')
const formProcess = ref('')
const formUnitTarget = ref('')
const formValueTarget = ref('')
const recordProduct = ref('')
const recordDay = ref(maxDay)
const quantity = ref('')
const amount = ref('')

function setProject(id: string) { updateRouteQuery({ project: id, site: inventory.value.sites.find(item => item.projectId === id)?.id ?? null }, { replace: false }) }
function setSite(id: string) { updateRouteQuery({ site: id }, { replace: false }) }
function setDate(input: HTMLInputElement) {
  const time = siteDayStart(input.value)
  if (time !== null && input.value <= maxDay && time >= (siteDayStart(maxDay) ?? time) - DAY) date.value = input.value
  else input.value = date.value
}

function load(owner: string, id: string) {
  const raw = localStorage.getItem(owner)
  const current = raw === null ? seedBenchmarkBook(id, dateOpened) : decodeBenchmarkBook(JSON.parse(raw))
  if (!current) throw new Error('无法读取本站能效档案。')
  return current
}

function syncBook(scopeChange: boolean) {
  storageError.value = ''
  if (scopeChange) { localBook.value = undefined; modal.value = undefined; selectedId.value = ''; saved.value = '' }
  const key = storageKey.value
  if (!key || !site.value) return
  try { localBook.value = load(key, site.value.id) }
  catch { storageError.value = '无法读取本站能效档案。' }
}

function storageChanged(event: StorageEvent) { if (event.key === storageKey.value || event.key === null) syncBook(false) }

async function write(change: (latest: BenchmarkBook) => BenchmarkBook | undefined, message: string) {
  if (!editable.value || !book.value || busy.value) return
  if (!demo.value) {
    const next = change(book.value)
    if (!next) return
    const owner = session.value?.user?.id
    busy.value = true
    try {
      const ok = await remoteBook.save(next, remoteBook.revision.value)
      if (owner !== session.value?.user?.id) return
      if (!ok) { formError.value = remoteBook.warning.value || '保存失败'; return }
      saved.value = message
      modal.value = undefined
      formError.value = ''
    } finally { busy.value = false }
    return
  }
  const key = storageKey.value
  const id = site.value?.id
  if (!key || !id || busy.value) return
  const commit = () => {
    if (key !== storageKey.value) return
    const next = change(load(key, id))
    if (!next) return
    localStorage.setItem(key, JSON.stringify(next))
    localBook.value = next
    formError.value = ''
    saved.value = message
    modal.value = undefined
  }
  busy.value = true
  try { if (navigator.locks) await navigator.locks.request(key, commit); else commit() }
  catch { formError.value = '浏览器暂时无法保存此站点记录。' }
  finally { busy.value = false }
}

function startOutput(row?: ProductionRecord) {
  recordProduct.value = row?.productId ?? selected.value?.id ?? ''
  recordDay.value = row?.day ?? date.value
  loadOutputFields()
  saved.value = ''
  modal.value = 'output'
}

function loadOutputFields() {
  const entry = production.value.find(item => item.productId === recordProduct.value && item.day === recordDay.value)
  quantity.value = entry ? fixedText(entry.quantity, 3, false) : ''
  amount.value = entry ? fixedText(entry.cents, 2, false) : ''
  formError.value = ''
}

function saveOutput() {
  const units = parseFixed(quantity.value, 3)
  const cents = productionCents(amount.value)
  if (units === null || cents === null) { formError.value = '产量最多三位小数，产值最多两位小数。'; return }
  const row: ProductionRecord = { productId: recordProduct.value, day: recordDay.value, quantity: units, cents, source: 'manual' }
  void write(latest => {
    formError.value = productionError(latest, row, Date.now())
    if (formError.value) return
    return { ...latest, production: [...latest.production.filter(item => item.productId !== row.productId || item.day !== row.day), row] }
  }, '产量产值已保存。')
}

function startProcess(process?: Process) {
  editing.value = process?.id ?? ''
  formName.value = process?.name ?? ''
  formPoint.value = process?.point ?? freeCircuits.value.find(item => item.id === query.value.get('point'))?.id ?? ''
  formError.value = ''
  saved.value = ''
  modal.value = 'process'
}

function saveProcess() {
  const row = { id: editing.value || crypto.randomUUID(), name: formName.value.trim(), point: formPoint.value }
  void write(latest => {
    formError.value = processError(latest, row, circuits.value.map(item => item.id))
    if (formError.value || (!editing.value && latest.processes.length >= 12)) return
    return { ...latest, processes: editing.value ? latest.processes.map(item => item.id === row.id ? row : item) : [...latest.processes, row] }
  }, '工序已保存。')
}

function startProduct(product?: Product) {
  editing.value = product?.id ?? ''
  formName.value = product?.name ?? ''
  formUnit.value = product?.unit ?? '件'
  formProcess.value = product?.processId ?? (freeProcesses.value.length === 1 ? freeProcesses.value[0].id : '')
  formUnitTarget.value = product ? fixedText(product.unitTarget, 3, false) : ''
  formValueTarget.value = product ? fixedText(product.valueTarget, 3, false) : ''
  formError.value = ''
  saved.value = ''
  modal.value = 'product'
}

function saveProduct() {
  const unitTarget = parseFixed(formUnitTarget.value, 3)
  const valueTarget = parseFixed(formValueTarget.value, 3)
  if (unitTarget === null || valueTarget === null) { formError.value = '目标须为非负数，最多三位小数。'; return }
  const row = { id: editing.value || crypto.randomUUID(), name: formName.value.trim(), unit: formUnit.value, processId: formProcess.value, unitTarget, valueTarget }
  void write(latest => {
    formError.value = productError(latest, row)
    if (formError.value || (!editing.value && latest.products.length >= 12)) return
    return { ...latest, products: editing.value ? latest.products.map(item => item.id === row.id ? row : item) : [...latest.products, row] }
  }, '产品与目标已保存。')
}

function exportBenchmark() {
  if (!site.value) return
  const exportRows = daily.value.map(row => [site.value!.name, row.day.day, row.product.name, row.product.unit, row.reading?.source || null,
    row.output?.source === 'sample' ? '预设产量' : row.output ? '手工录入' : null, row.energy, row.output ? row.output.quantity / 1000 : null,
    row.output ? row.output.cents / 100 : null, row.byUnit, row.product.unitTarget / 1000, row.unitGap, row.byValue,
    row.product.valueTarget / 1000, row.valueGap, row.status])
  downloadReportCsv([['站点', '日期（北京时间）', '产品', '单位', '电耗来源', '产量产值来源', '用电量(kWh)', '产量', '产值(元)', '单位产品电耗',
    '当前单耗目标', '单耗差值', '万元产值电耗', '当前万元目标', '万元差值', '核算状态'], ...exportRows], `能效对标-${site.value.id}-${date.value}.csv`)
}

watch([storageKey, () => session.value?.user?.id, () => site.value?.id], () => syncBook(true), { immediate: true })
watch([tab, requestedPoints, () => site.value?.id, date, spanDays, refreshIndex], async ([view, ids, id], _, cleanup) => {
  if (view !== 'analysis') return
  const window = range.value
  const requestSpec = window && historicRequest(window, Date.now())
  const key = `${id}|${ids}|${date.value}|${spanDays.value}|${refreshIndex.value}`
  if (loadedKey === key) return
  loadedKey = ''
  inputs.value = new Map()
  pending.value = false
  if (!ids || !requestSpec || !allows('analysis.view')) return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  pending.value = true
  const results = await Promise.allSettled(ids.split(',').map(async point => {
    const query = new URLSearchParams({ point, hours: String(requestSpec.hours) })
    if (requestSpec.end !== undefined) query.set('end', String(requestSpec.end))
    const response = await apiFetch('/api/history?' + query, { cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8500)]) })
    if (!response.ok) throw new Error()
    const history = await response.json() as { point: string; unit: string; source?: string; stepMs?: number; samples?: unknown }
    if (history.point !== point || history.unit !== 'kW' || !Array.isArray(history.samples)) throw new Error()
    return [point, { source: history.source ?? '', hours: requestSpec.hours, step: history.stepMs ?? 0, samples: normalizeQuerySamples(history.samples) }] as const
  }))
  if (controller.signal.aborted) return
  inputs.value = new Map(results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []))
  loadedKey = key
  pending.value = false
}, { immediate: true })
onMounted(() => window.addEventListener('storage', storageChanged))
onBeforeUnmount(() => window.removeEventListener('storage', storageChanged))
</script>

<template>
  <main class="business-page energy-benchmark" aria-labelledby="benchmark-title">
    <iframe v-if="enabled" :key="bridgeKey" ref="frame" :src="inventoryBridgeUrl" title="站点档案同步"
      sandbox="allow-scripts allow-same-origin" referrerpolicy="no-referrer" tabindex="-1" aria-hidden="true" hidden @load="request" />
    <header class="benchmark-bar"><h1 id="benchmark-title">用能分析</h1>
      <div class="benchmark-actions">
        <label v-if="projects.length > 1">项目<select :value="project?.id" @change="setProject(($event.target as HTMLSelectElement).value)"><option v-for="item in projects" :key="item.id" :value="item.id">{{ item.name }}</option></select></label>
        <label>站点<select :value="site?.id ?? ''" :disabled="!sites.length" @change="setSite(($event.target as HTMLSelectElement).value)">
          <option v-if="!site" value="" disabled>请选择站点</option><option v-for="item in sites" :key="item.id" :value="item.id">{{ item.name }}</option>
        </select></label>
      </div>
    </header>
    <EnergyTabs />

    <p v-if="!site" class="business-surface benchmark-message" role="status">当前范围没有该站点。</p>
    <p v-else-if="!allows('analysis.view')" class="business-surface benchmark-message" role="status">当前账号无分析权限。</p>
    <div v-else-if="!demo && !book" class="business-surface benchmark-bar benchmark-message" role="status">
      {{ remoteBook.warning.value || '正在读取能效档案…' }}
      <button v-if="remoteBook.warning.value" type="button" class="button outline" @click="remoteBook.reload">重新读取</button>
    </div>
    <div v-else-if="storageError" class="business-surface benchmark-bar benchmark-message benchmark-warn" role="alert">
      {{ storageError }}<button class="button outline" type="button" @click="syncBook(false)">重新读取</button>
    </div>
    <template v-else-if="book">
      <section class="benchmark-bar benchmark-tools" aria-label="能效档案">
        <nav class="business-segments" aria-label="能效对标子视图">
          <button v-for="item in tabs" :key="item.id" type="button" :aria-pressed="tab === item.id" @click="updateRouteQuery({ benchmark: item.id }, { replace: false })">{{ item.label }}</button>
        </nav>
        <p v-if="saved" class="benchmark-saved" role="status">{{ saved }}</p>
        <div v-if="!demo" class="benchmark-actions benchmark-record">
          <span>个人能效档案 · 修订 {{ remoteBook.revision.value }}{{ remoteBook.readOnly.value ? ' · 只读' : '' }}</span>
          <span v-if="remoteBook.warning.value" class="benchmark-warn" role="alert">{{ remoteBook.warning.value }}</span>
          <button class="button" type="button" :disabled="busy || remoteBook.state.value==='reading'" @click="saved='';remoteBook.reload()">
            <RefreshCw :size="14" aria-hidden="true" />重新读取
          </button>
        </div>
      </section>
      <section v-if="!selected && tab !== 'config'" class="business-surface benchmark-empty" aria-labelledby="benchmark-empty-title">
        <ChartColumnIncreasing :size="40" :stroke-width="1.5" aria-hidden="true" />
        <h2 id="benchmark-empty-title">{{ editable && !processes.length && !circuits.length ? '本站暂无可关联的有功回路' : '尚未配置对标产品' }}</h2>
        <p v-if="remoteBook.readOnly.value">当前档案只读，暂无产品可供对标。</p>
        <p v-else-if="stale">重新读取档案后可继续配置。</p>
        <p v-else-if="processes.length">为现有工序添加产品，设置单耗和万元产值电耗目标。</p>
        <p v-else>先在产品与工序中登记产品和计量回路。</p>
        <template v-if="editable">
          <button v-if="processes.length" type="button" class="button primary" @click="startProduct()"><Plus :size="16" aria-hidden="true" />新增产品</button>
          <button v-else-if="freeCircuits.length" type="button" class="button primary" @click="startProcess()"><Plus :size="16" aria-hidden="true" />新增工序</button>
          <button v-else type="button" class="button outline" @click="updateRouteQuery({ benchmark: 'config' }, { replace: false })">查看产品与工序</button>
        </template>
      </section>
      <template v-else-if="tab === 'analysis' && selected">
        <section class="business-surface benchmark-actions benchmark-filter" aria-label="能效对标条件">
          <label>产品<select :value="selected.id" @change="selectedId = ($event.target as HTMLSelectElement).value">
            <option v-for="item in products" :key="item.id" :value="item.id">{{ item.name }}</option></select></label>
          <label>统计至<input :key="date" type="date" :value="date" :min="siteDate((siteDayStart(maxDay) ?? dateOpened) - DAY)" :max="maxDay" @change="setDate($event.target as HTMLInputElement)" /></label>
          <label>时段<select v-model.number="spanDays"><option :value="3">近 3 个完成日</option><option :value="5">近 5 个完成日</option></select></label>
          <button type="button" class="button outline" :disabled="pending || !requestedPoints" @click="refreshIndex++"><RefreshCw :size="14" aria-hidden="true" />刷新</button>
        </section>
        <dl class="benchmark-metrics" aria-label="所选产品能效指标">
          <div><dt>{{ selected.name }} · 用电量</dt><dd>{{ pending ? '—' : display(selectedLatest?.energy) }} <small>kWh</small></dd></div>
          <div><dt>单位产品电耗</dt><dd>{{ pending ? '—' : display(selectedLatest?.byUnit) }} <small>kWh/{{ selected.unit }}</small></dd></div>
          <div><dt>万元产值电耗</dt><dd>{{ pending ? '—' : display(selectedLatest?.byValue) }} <small>kWh/万元</small></dd></div>
          <div><dt>单耗与当前目标差</dt><dd>{{ pending ? '—' : difference(selectedLatest?.unitGap) }} <small>kWh/{{ selected.unit }}</small></dd></div>
        </dl>
        <section class="business-surface benchmark-surface" aria-labelledby="benchmark-trend-title">
          <header class="benchmark-bar benchmark-panel-head"><div><h2 id="benchmark-trend-title">单位产品电耗趋势</h2><small>{{ selected.name }} · {{ activeProcess?.name || '—' }} · {{ pointsById.get(activeProcess?.point ?? '') || '计量回路未接入' }}</small></div>
            <div v-if="hasTrend" class="benchmark-legend"><span><i></i>单位产品电耗</span><span><i></i>当前目标</span></div></header>
          <CompareChart v-if="hasTrend" :series="tracks" :hours="spanDays * 24" :window="range"
            :sample-interval="DAY" :label-times="dayLabels" time-zone="Asia/Shanghai" :unit="`kWh/${selected.unit}`" label="单位产品电耗趋势" zero-floor empty="暂无完整的电耗与产量" />
          <div v-else class="benchmark-empty benchmark-trend-empty">
            <p role="status">{{ trendMessage }}</p>
            <button v-if="!pending && editable && !selectedLatest?.output" type="button" class="button primary" @click="startOutput()">
              <Plus :size="16" aria-hidden="true" />录入产量产值
            </button>
          </div>
        </section>
        <section class="business-surface benchmark-surface" aria-labelledby="benchmark-compare-title">
          <header class="benchmark-bar benchmark-panel-head"><div><h2 id="benchmark-compare-title">同日产品对标</h2><small>{{ date }} · 北京时间</small></div>
            <button type="button" class="button outline" :disabled="pending || !daily.length" @click="exportBenchmark"><Download :size="15" aria-hidden="true" />导出 CSV</button></header>
          <div class="benchmark-scroll" role="region" aria-label="同日产品对标表" tabindex="0"><table class="benchmark-table">
            <thead><tr><th scope="col">产品</th><th scope="col">产量 / 产值（元）</th><th scope="col">用电量（kWh）</th><th scope="col">单位产品电耗 / 目标差</th><th scope="col">万元产值电耗 / 目标差</th><th scope="col">来源与状态</th></tr></thead>
            <tbody><tr v-row-selection v-for="row in latest" :key="row.product.id" :class="{ 'benchmark-selected': row.product.id === selected.id }"><th scope="row"><button data-row-select type="button" class="detail-link" :aria-pressed="row.product.id === selected.id" @click="selectedId = row.product.id">{{ row.product.name }}</button><small>单位：{{ row.product.unit }}</small></th>
              <td>{{ row.output ? fixedText(row.output.quantity, 3) : '—' }} / {{ row.output ? fixedText(row.output.cents, 2) : '—' }}</td>
              <td>{{ display(row.energy) }}</td><td>{{ display(row.byUnit) }} / {{ difference(row.unitGap) }} kWh/{{ row.product.unit }}</td>
              <td>{{ display(row.byValue) }} / {{ difference(row.valueGap) }} kWh/万元</td>
              <td><span>{{ pending ? '读取中' : row.status }}</span><small>电耗 · {{ row.reading?.source || '无历史' }}</small><small>产值 · {{ row.output?.source === 'sample' ? '预设产量' : row.output ? '手工录入' : '无记录' }}</small></td></tr></tbody>
          </table></div>
        </section>
      </template>

      <section v-else-if="tab === 'production'" class="business-surface benchmark-surface" aria-labelledby="benchmark-production-title">
        <header class="benchmark-bar benchmark-panel-head"><h2 id="benchmark-production-title">日产量与产值</h2>
          <button v-if="editable" type="button" class="button primary" @click="startOutput()"><Plus :size="15" aria-hidden="true" />录入产量产值</button></header>
        <div v-if="production.length" class="benchmark-scroll" role="region" aria-label="产量产值记录表" tabindex="0"><table class="benchmark-table">
          <thead><tr><th scope="col">日期</th><th scope="col">产品</th><th scope="col">产量</th><th scope="col">产值（元）</th><th scope="col">来源</th><th scope="col">操作</th></tr></thead>
          <tbody><tr v-for="row in production" :key="row.day + row.productId"><th scope="row">{{ row.day }}</th><td>{{ byId(row.productId)?.name }}</td>
            <td>{{ fixedText(row.quantity, 3) }} {{ byId(row.productId)?.unit }}</td><td>{{ fixedText(row.cents, 2) }}</td><td>{{ row.source === 'sample' ? '预设产量' : '手工录入' }}</td>
            <td><button v-if="editable" type="button" class="detail-link" :aria-label="`编辑 ${row.day} ${byId(row.productId)?.name}`" @click="startOutput(row)">编辑</button><span v-else>—</span></td></tr></tbody>
        </table></div>
        <p v-else class="benchmark-message benchmark-placeholder">暂无产量产值记录。</p>
      </section>

      <div v-else class="benchmark-config-grid">
        <section class="business-surface benchmark-surface" aria-labelledby="benchmark-process-head">
          <header class="benchmark-bar benchmark-panel-head"><h2 id="benchmark-process-head">工序与计量</h2><button v-if="editable" type="button" class="button" :class="freeProcesses.length ? 'outline' : 'primary'" :disabled="processes.length >= 12 || !freeCircuits.length"
            @click="startProcess()"><Plus :size="15" aria-hidden="true" />新增工序</button></header>
          <p v-if="!processes.length" class="benchmark-message benchmark-placeholder">{{ circuits.length ? '暂无工序。' : '本站暂无可关联的有功回路。' }}</p>
          <div v-else class="benchmark-scroll"><table class="benchmark-table"><thead><tr><th scope="col">工序</th><th scope="col">用电回路</th><th scope="col">操作</th></tr></thead>
            <tbody><tr v-for="process in processes" :key="process.id"><th scope="row">{{ process.name }}</th><td>{{ pointsById.get(process.point) || '回路未接入' }} · {{ process.point }}</td>
              <td><button v-if="editable" type="button" class="detail-link" :aria-label="`编辑工序 ${process.name}`" @click="startProcess(process)">编辑</button><span v-else>—</span></td></tr></tbody>
          </table></div>
        </section>
        <section class="business-surface benchmark-surface" aria-labelledby="benchmark-products-head">
          <header class="benchmark-bar benchmark-panel-head"><h2 id="benchmark-products-head">产品与目标</h2><button v-if="editable" type="button" class="button" :class="freeProcesses.length ? 'primary' : 'outline'" :disabled="!freeProcesses.length || products.length >= 12"
            @click="startProduct()"><Plus :size="15" aria-hidden="true" />新增产品</button></header>
          <p v-if="!products.length" class="benchmark-message benchmark-placeholder">{{ processes.length || !editable ? '暂无产品。' : '添加工序后可配置产品目标。' }}</p>
          <div v-else class="benchmark-scroll"><table class="benchmark-table"><thead><tr><th scope="col">产品</th><th scope="col">工序</th><th scope="col">单耗目标</th><th scope="col">万元目标</th><th scope="col">操作</th></tr></thead>
            <tbody><tr v-for="product in products" :key="product.id"><th scope="row">{{ product.name }}</th><td>{{ processes.find(item => item.id === product.processId)?.name }}</td>
              <td>{{ fixedText(product.unitTarget, 3) }} kWh/{{ product.unit }}</td><td>{{ fixedText(product.valueTarget, 3) }} kWh/万元</td>
              <td><button v-if="editable" type="button" class="detail-link" :aria-label="`编辑产品 ${product.name}`" @click="startProduct(product)">编辑</button><span v-else>—</span></td></tr></tbody>
          </table></div>
        </section>
      </div>
    </template>

    <OpsDialog v-if="modal" :title="modal === 'output' ? '录入产量产值' : modal === 'process' ? (editing ? '编辑工序' : '新增工序') : (editing ? '编辑产品' : '新增产品')" v-slot="{ close: dismissDialog }" @close="modal = undefined">
      <form class="ops-form" @submit.prevent="modal === 'output' ? saveOutput() : modal === 'process' ? saveProcess() : saveProduct()">
        <template v-if="modal === 'output'">
          <label class="ops-field"><span>产品</span><select v-model="recordProduct" required @change="loadOutputFields"><option v-for="product in products" :key="product.id" :value="product.id">{{ product.name }}</option></select></label>
          <label class="ops-field"><span>日期</span><input v-model="recordDay" type="date" :max="today" required @change="loadOutputFields" /></label>
          <label class="ops-field"><span>产量（{{ byId(recordProduct)?.unit }}）</span><input v-model="quantity" type="text" inputmode="decimal" required maxlength="15" /></label>
          <label class="ops-field"><span>产值（元）</span><input v-model="amount" type="text" inputmode="decimal" required maxlength="15" /></label>
        </template>
        <template v-else-if="modal === 'process'">
          <label class="ops-field"><span>工序名称</span><input v-model="formName" maxlength="40" required /></label>
          <label class="ops-field"><span>关联用电回路</span><select v-model="formPoint" required><option value="">选择回路</option>
            <option v-for="circuit in circuits" :key="circuit.id" :value="circuit.id">{{ circuit.name }} · {{ circuit.id }}</option></select></label>
        </template>
        <template v-else>
          <label class="ops-field"><span>产品名称</span><input v-model="formName" maxlength="40" required /></label>
          <label class="ops-field"><span>产量单位</span><select v-model="formUnit" required><option v-for="item in productionUnits" :key="item" :value="item">{{ item }}</option></select></label>
          <label class="ops-field ops-full"><span>关联工序</span><select v-model="formProcess" required><option value="">选择工序</option>
            <option v-for="item in processes" :key="item.id" :value="item.id">{{ item.name }}</option></select></label>
          <label class="ops-field"><span>单耗目标（kWh/{{ formUnit }}）</span><input v-model="formUnitTarget" type="text" inputmode="decimal" maxlength="15" required /></label>
          <label class="ops-field"><span>万元目标（kWh/万元）</span><input v-model="formValueTarget" type="text" inputmode="decimal" maxlength="15" required /></label>
        </template>
        <p v-if="formError" class="ops-error ops-full" role="alert">{{ formError }}</p>
        <div class="ops-form-actions ops-full"><button type="button" class="ops-button" @click="dismissDialog">取消</button>
          <button type="submit" class="ops-button ops-primary" :disabled="busy || !editable">保存</button></div>
      </form>
    </OpsDialog>
  </main>
</template>
