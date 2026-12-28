<script setup lang="ts">
import './metering.css'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { Archive, ChevronLeft, ChevronRight, Download, Gauge, Plus, RefreshCw, Repeat2 } from 'lucide-vue-next'
import OpsDialog from './OpsDialog.vue'
import MeterAllocation from './MeterAllocation.vue'
import { session } from './session'
import { appendEntry, LedgerError, readStationBook, type StationBook } from './meteringApi'
import { hasCurrentStationAccess } from './siteScope'
import { currentInventory } from './siteInventory'
import { isDistributionProject } from './projectProfile'
import { inventoryBridgeUrl, useInventoryBridge } from './useInventoryBridge'
import { updateRouteQuery, useMonitorQuery } from './navigation'
import { downloadReportCsv } from './energy'
import { siteDate, siteDateTime } from './energyCalendar'
import { parseQueryTime, queryLocalTime } from './dataQuery'
import { activeMeter, appendMeterReading, billAmount, calculateWindow, createMeterBill, decodeMeterBook, fixedText, forMeter, meterBalance,
  meterMedia, metersFor, monthWindow, moveMonth, parseFixed, recentClosedMonth, seedMeterBook, type Medium, type MeterBook, type Reading } from './metering'

const tabs = [{ id: 'readings', name: '抄表记录' }, { id: 'totals', name: '账期汇总' }, { id: 'bills', name: '账单归档' },
  { id: 'loss', name: '损耗分析' }, { id: 'allocation', name: '分户对账' }] as const
type Tab = typeof tabs[number]['id']
const choices = (Object.keys(meterMedia) as Medium[]).filter(id => !isDistributionProject || id === 'electricity')
  .map(id => ({ id, ...meterMedia[id] }))
const query = useMonitorQuery()
const isDemo = computed(() => session.value?.mode === 'demo')
const { frame, bridgeKey, snapshot, enabled, request } = useInventoryBridge()
const inventory = computed(() => currentInventory(isDemo.value, snapshot.value, []))
const projects = computed(() => hasCurrentStationAccess() ? inventory.value.projects : [])
const project = computed(() => projects.value.find(item => item.id === query.value.get('project')) ??
  projects.value.find(item => inventory.value.sites.some(site => site.id === query.value.get('site') && site.projectId === item.id)) ?? projects.value[0])
const sites = computed(() => inventory.value.sites.filter(item => item.projectId === project.value?.id))
const station = computed(() => sites.value.find(item => item.id === (query.value.get('site') ?? sites.value[0]?.id)))
const medium = computed<Medium>(() => choices.find(item => item.id === query.value.get('medium'))?.id ?? 'electricity')
const tab = computed<Tab>(() => tabs.find(item => item.id === query.value.get('tab'))?.id ?? 'readings')
const directory = shallowRef<StationBook>()
const media = choices.map(choice => choice.id)
const allMeters = computed(() => isDemo.value ? media.flatMap(metersFor) : directory.value?.meters ?? [])
const meters = computed(() => isDemo.value ? metersFor(medium.value) :
  directory.value?.meters.filter(row => row.medium === medium.value) ?? [])
const loading = ref(false)
const owner = computed(() => {
  const user = session.value?.user
  return station.value && session.value?.mode === 'authenticated' && user && user.permissions.includes('analysis.view')
    ? JSON.stringify([station.value.id, user.id, user.permissions, user.administrator, user.sso]) : ''
})
const canRegister = computed(() => !isDemo.value && session.value?.user?.administrator && !session.value.user.sso)
const canRecord = computed(() => isDemo.value || (!session.value?.user?.sso && session.value?.user?.permissions.includes('analysis.readings')))
const canBill = computed(() => isDemo.value || (!session.value?.user?.sso && session.value?.user?.permissions.includes('analysis.billing')))
const meter = computed(() => meters.value.find(item => item.id === query.value.get('meter')) ?? meters.value[0])
const storageKey = computed(() => isDemo.value && station.value ? 'huineng.metering.demo.v1.' + encodeURIComponent(station.value.id) : '')
const book = shallowRef<MeterBook>()
const workspaceError = ref('')
const saving = ref(false)
const feedback = ref('')
const month = ref(recentClosedMonth(Date.now()))
const limitMonth = siteDate(Date.now()).slice(0, 7)
const form = ref<'reading' | 'replacement' | 'bill' | 'meter'>()
const meterName = ref('')
const limit = ref('')
const formError = ref('')
const warning = ref(false)
const confirmed = ref(false)
const timestamp = ref('')
const bottom = ref('')
const closing = ref('')
const serial = ref('')
const multiplier = ref('')
const note = ref('')
const price = ref('')

const readings = computed(() => book.value && meter.value ? forMeter(book.value, meter.value.id) : [])
const recent = computed(() => [...readings.value].reverse())
const currentMeter = computed(() => meter.value && activeMeter(meter.value, readings.value))
const span = computed(() => monthWindow(month.value))
const totals = computed(() => {
  const data = book.value
  const window = span.value
  return data && window ? meters.value.map(item => ({ meter: item, result: calculateWindow(item, forMeter(data, item.id), window) })) : []
})
const balance = computed(() => book.value && span.value && meterBalance(meters.value, book.value, span.value))
const bills = computed(() => book.value?.bills.filter(row => row.medium === medium.value).sort((a, b) => b.period.localeCompare(a.period)) ?? [])
const archived = computed(() => bills.value.find(row => row.period === month.value))
const supplyConsumption = computed(() => totals.value.find(row => row.meter.role === 'supply')?.result)
const canArchive = computed(() => Boolean(supplyConsumption.value && span.value && span.value.end <= Date.now() && !archived.value))
const billPreview = computed(() => {
  const rate = parseFixed(price.value, 4)
  const result = supplyConsumption.value
  return rate === null || !result || rate > 10_000_000 ? undefined : billAmount(result.used, rate)
})
const money = (value: string | bigint) => {
  const text = fixedText(value, 2)
  const [whole, decimal = ''] = text.split('.')
  return whole + '.' + decimal.padEnd(2, '0')
}

function changeProject(id: string) {
  updateRouteQuery({ project: id, site: inventory.value.sites.find(item => item.projectId === id)?.id ?? null, meter: null }, { replace: false })
}

function changeStation(id: string) { updateRouteQuery({ site: id, meter: null }, { replace: false }) }
function changeMedium(id: Medium) { updateRouteQuery({ medium: id, meter: null }, { replace: false }) }
function clearNotice() { formError.value = ''; warning.value = false; confirmed.value = false }

function loadBook(key: string, siteId: string) {
  const saved = localStorage.getItem(key)
  if (saved === null) return seedMeterBook(siteId, Date.now())
  const result = decodeMeterBook(JSON.parse(saved))
  if (!result) throw new Error('当前站点的计量记录无法读取。')
  return result
}

let operation: AbortController | undefined
function beginOperation() {
  operation?.abort()
  operation = new AbortController()
  return operation.signal
}
async function refreshBook(resetForm = true) {
  const key = storageKey.value
  const signal = beginOperation()
  book.value = undefined
  directory.value = undefined
  saving.value = loading.value = false
  if (resetForm) form.value = undefined
  workspaceError.value = ''
  feedback.value = ''
  if (!station.value) return false
  if (isDemo.value) {
    try { book.value = loadBook(key, station.value.id); return true }
    catch (error) {
      workspaceError.value = error instanceof Error && error.name === 'Error' ? error.message : '当前站点的计量记录无法读取。'
      return false
    }
  }
  if (!owner.value) return false
  loading.value = true
  try {
    const next = await readStationBook(signal)
    if (signal.aborted) return false
    directory.value = book.value = next
    return true
  } catch (error) {
    if (!signal.aborted) workspaceError.value = error instanceof LedgerError ? error.message : '无法读取本站台账。'
    return false
  } finally {
    if (!signal.aborted) loading.value = false
  }
}

function receiveStorage(event: StorageEvent) {
  if (isDemo.value && (event.key === storageKey.value || event.key === null)) void refreshBook(false)
}
watch([storageKey, owner], () => { void refreshBook() }, { immediate: true })
watch([medium, () => meter.value?.id, month, tab], () => {
  if (!saving.value) form.value = undefined
  feedback.value = ''
})
onMounted(() => window.addEventListener('storage', receiveStorage))
onBeforeUnmount(() => {
  operation?.abort()
  window.removeEventListener('storage', receiveStorage)
})

async function saveRemote(action: 'meters' | 'readings' | 'bills', fields: object, message: string) {
  const snapshot = directory.value
  const account = owner.value
  if (!snapshot || !account || saving.value) return
  const signal = beginOperation()
  saving.value = true
  try {
    const id = await appendEntry(action, snapshot.revision, fields, signal)
    if (signal.aborted) return
    if (action === 'meters') updateRouteQuery({ meter: id, tab: 'readings' })
    const loaded = await refreshBook()
    if (account === owner.value && loaded) feedback.value = message
  } catch (error) {
    if (signal.aborted) return
    if (error instanceof LedgerError && error.status === 422) warning.value = true
    if (error instanceof LedgerError && [401, 403, 409].includes(error.status)) {
      await refreshBook()
      if (account === owner.value) feedback.value = error.status === 409 ? '台账已变更，请核对后重新提交。' : error.message
    } else {
      formError.value = error instanceof LedgerError ? error.message : '未收到保存回执，请刷新台账核对。'
    }
  } finally {
    if (!signal.aborted) saving.value = false
  }
}

function registerMeter() {
  const factor = parseFixed(multiplier.value, 3)
  if (!factor || factor > 10_000_000 || !/^[1-9]\d{0,8}$/.test(limit.value)) {
    formError.value = '请核对倍率及日用量上限。'
    return
  }
  void saveRemote('meters', { medium: medium.value, name: meterName.value.trim(), serial: serial.value.trim(),
    multiplier: factor, dailyLimit: Number(limit.value) }, '表计已登记。')
}

function startForm(kind: 'reading' | 'replacement' | 'bill' | 'meter') {
  meterName.value = limit.value = ''
  clearNotice()
  timestamp.value = queryLocalTime(Math.floor(Date.now() / 60_000) * 60_000)
  bottom.value = ''
  closing.value = ''
  serial.value = ''
  multiplier.value = kind === 'meter' ? '1' : fixedText(currentMeter.value.multiplier, 3, false)
  note.value = ''
  price.value = isDemo.value ? String(meterMedia[medium.value].rate) : ''
  form.value = kind
}

async function commit(apply: (latest: MeterBook) => MeterBook | undefined) {
  const key = storageKey.value
  const siteId = station.value?.id
  if (!key || !siteId || saving.value) return
  saving.value = true
  const write = () => {
    if (storageKey.value !== key) return
    const next = apply(loadBook(key, siteId))
    if (!next) return
    localStorage.setItem(key, JSON.stringify(next))
    book.value = next
    form.value = undefined
  }
  try {
    if (navigator.locks) await navigator.locks.request(key, write)
    else write()
  } catch { formError.value = '记录暂时无法保存。请确认浏览器允许本地存储后重试。' }
  finally { saving.value = false }
}

function submitReading() {
  const at = parseQueryTime(timestamp.value)
  const index = parseFixed(bottom.value, 3)
  const selected = meter.value
  if (at === null || index === null) { formError.value = '请填写有效时刻和最多三位小数的表底。'; return }
  const row: Reading = { meterId: selected.id, at, bottom: index, note: note.value.trim() }
  if (form.value === 'replacement') {
    const old = parseFixed(closing.value, 3)
    const factor = parseFixed(multiplier.value, 3)
    if (old === null || factor === null) { formError.value = '请填写旧表终值和新表倍率。'; return }
    row.replacement = { closing: old, multiplier: factor, serial: serial.value.trim() }
  }
  if (!isDemo.value) {
    void saveRemote('readings', { ...row, confirmed: confirmed.value }, row.replacement ? '换表已登记。' : '抄表已保存。')
    return
  }
  void commit(latest => {
    const saved = appendMeterReading(latest, selected, row, Date.now(), confirmed.value)
    formError.value = saved.error
    warning.value = Boolean(saved.warning)
    if (saved.book) feedback.value = row.replacement ? '换表已登记。' : '抄表已保存。'
    return saved.book
  })
}

function submitBill() {
  const rate = parseFixed(price.value, 4)
  if (rate === null || rate > 10_000_000) { formError.value = '请填写有效单价。'; return }
  const supply = meters.value[0]
  const period = month.value
  if (!isDemo.value) {
    void saveRemote('bills', { meterId: supply.id, period, rate }, '账单已归档。')
    return
  }
  void commit(latest => {
    const invoice = createMeterBill(latest, supply, period, rate, Date.now())
    if (!invoice) { formError.value = '账期开闭时刻必须各有一条总表记录。'; return }
    feedback.value = '账单已归档。'
    return latest.bills.some(item => item.id === invoice.id) ? latest : { ...latest, bills: [...latest.bills, invoice] }
  })
}

function changeMonth(input: HTMLInputElement) {
  if (input.value && input.value <= limitMonth && monthWindow(input.value)) month.value = input.value
  else input.value = month.value
}

function exportTable() {
  if (!book.value || !station.value || !meter.value) return
  const { unit } = meterMedia[medium.value]
  const site = station.value.name
  const file = `用能计量-${station.value.id}-${medium.value}-${tab.value}`
  if (tab.value === 'readings') downloadReportCsv([
    ['站点', '表计', '抄表时刻（北京时间）', '记录类别', `表底（${unit}）`, '旧表终值', '新表倍率', '新表编号', '校验', '备注'],
    ...recent.value.map(row => [site, meter.value.name, siteDateTime(row.at), row.replacement ? '换表' : '抄表', fixedText(row.bottom, 3, false),
      row.replacement ? fixedText(row.replacement.closing, 3, false) : null, row.replacement ? fixedText(row.replacement.multiplier, 3, false) : null,
      row.replacement?.serial ?? null, row.flagged ? '异常已备注' : '通过', row.note]),
  ], file + '.csv')
  else if (tab.value === 'bills') downloadReportCsv([
    ['站点', '账单编号', '数据来源', '账期', `总表用量（${unit}）`, '单价', '金额（元）', '归档时刻（北京时间）'],
    ...bills.value.map(row => [site, row.id, isDemo.value ? '本机抄表' : '站点台账', row.period, fixedText(row.usage, 6, false), fixedText(row.rate, 4, false),
      fixedText(row.amount, 2, false), siteDateTime(row.archivedAt)]),
  ], file + '.csv')
  else if (tab.value === 'loss' && balance.value) downloadReportCsv([
    ['站点', '账期', '介质', '边界', '总表', '分项合计', '差量', '差率'],
    [site, month.value, meterMedia[medium.value].label, unit, fixedText(balance.value.input, 6, false), fixedText(balance.value.output, 6, false),
      fixedText(balance.value.difference, 6, false), balance.value.rate],
  ], file + '.csv')
  else downloadReportCsv([
    ['站点', '账期', '表计', '单位', '期初表底', '期末表底', '换表次数', '有效用量', '口径'],
    ...totals.value.map(row => [site, month.value, row.meter.name, unit, row.result ? fixedText(row.result.startReading, 3, false) : null,
      row.result ? fixedText(row.result.endReading, 3, false) : null, row.result?.changes ?? null, row.result ? fixedText(row.result.used, 6, false) : null,
      row.result ? '边界齐全' : '缺账期边界读数']),
  ], file + '.csv')
}
</script>

<template>
  <main class="business-page metering-page" aria-labelledby="metering-title">
    <iframe v-if="enabled" :key="bridgeKey" ref="frame" :src="inventoryBridgeUrl" title="站点档案同步"
      sandbox="allow-scripts allow-same-origin" referrerpolicy="no-referrer" tabindex="-1" aria-hidden="true" hidden @load="request" />
    <header class="metering-head">
      <h1 id="metering-title">用能计量</h1>
      <div class="metering-tools"><span v-if="isDemo && station" class="metering-source">本机抄表</span>
        <template v-if="owner">
          <span v-if="directory" class="metering-revision">台账版本 · {{ directory.revision }}</span>
          <button type="button" class="button outline metering-icon" aria-label="刷新台账" :disabled="loading || saving" @click="refreshBook()"><RefreshCw :size="15"/></button>
        </template>
        <label v-if="projects.length > 1">项目<select :value="project?.id" @change="changeProject(($event.target as HTMLSelectElement).value)"><option v-for="item in projects" :key="item.id" :value="item.id">{{ item.name }}</option></select></label>
        <label>站点<select :value="station?.id ?? ''" :disabled="!sites.length" @change="changeStation(($event.target as HTMLSelectElement).value)">
          <option v-if="!station" value="" disabled>请选择站点</option><option v-for="item in sites" :key="item.id" :value="item.id">{{ item.name }}</option>
        </select></label>
      </div>
    </header>

    <p v-if="!station" class="business-surface metering-empty" role="status">当前范围没有该站点。</p>
    <p v-else-if="loading" class="business-surface metering-empty" role="status">正在读取计量台账…</p>
    <p v-else-if="!isDemo && !owner" class="business-surface metering-empty" role="status">当前账号没有计量查看权限。</p>
    <p v-else-if="workspaceError" class="business-surface metering-empty metering-error" role="alert">{{ workspaceError }}</p>
    <template v-else-if="book">
      <section class="business-surface metering-controls" aria-label="用能计量筛选">
        <nav class="business-segments" aria-label="计量视图"><button v-for="item in tabs" :key="item.id" type="button" :aria-pressed="tab === item.id"
          @click="updateRouteQuery({ tab: item.id }, { replace: false })">{{ item.name }}</button></nav>
        <div class="metering-tools">
          <div class="business-segments" role="group" aria-label="能源介质"><button v-for="item in choices" :key="item.id" type="button"
            :aria-pressed="medium === item.id" @click="changeMedium(item.id)">{{ item.label }}</button></div>
          <label v-if="tab === 'readings' && meter">表计<select :value="meter.id" @change="updateRouteQuery({ meter: ($event.target as HTMLSelectElement).value })">
            <option v-for="item in meters" :key="item.id" :value="item.id">{{ item.name }} · {{ item.code }}</option></select></label>
          <button v-if="meter && tab === 'readings' && canRegister" type="button" class="button outline" @click="startForm('meter')"><Plus :size="15"/>新增分项表</button>
          <div class="metering-tools metering-period" v-if="tab === 'allocation' || meter && tab !== 'readings'">
            <button type="button" class="button outline metering-icon" aria-label="上个账期" @click="month = moveMonth(month, -1)"><ChevronLeft :size="16" aria-hidden="true" /></button>
            <label>账期<input :key="month" type="month" :value="month" :max="limitMonth" @change="changeMonth($event.target as HTMLInputElement)" /></label>
            <button type="button" class="button outline metering-icon" aria-label="下个账期" :disabled="month >= limitMonth" @click="month = moveMonth(month, 1)"><ChevronRight :size="16" aria-hidden="true" /></button>
          </div>
        </div>
      </section>
      <p v-if="feedback" class="metering-feedback" role="status">{{ feedback }}</p>

      <MeterAllocation v-if="tab === 'allocation'" :key="[station.id, owner, month, directory?.revision].join('|')"
        :site="station.id" :station-name="station.name" :media="media" :medium="medium" :book="book"
        :meters="allMeters" :period="month" :revision="directory?.revision" @medium="changeMedium" />
      <section v-else-if="!meter" class="business-surface metering-setup">
        <Gauge :size="32" aria-hidden="true"/>
        <h2>尚未登记{{ meterMedia[medium].label }}总表</h2>
        <button v-if="canRegister" type="button" class="button primary" @click="startForm('meter')"><Plus :size="15"/>登记总表</button>
      </section>
      <template v-else-if="tab === 'readings'">
        <dl class="metering-metrics" aria-label="表计信息">
          <div><dt>当前表编号</dt><dd>{{ currentMeter.serial }}</dd></div>
          <div><dt>当前倍率</dt><dd>×{{ fixedText(currentMeter.multiplier, 3) }}</dd></div>
          <div><dt>最新表底</dt><dd>{{ recent[0] ? fixedText(recent[0].bottom, 3) : '—' }} <small>{{ meterMedia[medium].unit }}</small></dd></div>
          <div><dt>最近抄表（北京时间）</dt><dd>{{ recent[0] ? siteDateTime(recent[0].at) : '—' }}</dd></div>
        </dl>
        <section class="business-surface metering-panel" aria-labelledby="metering-readings-head">
          <header class="metering-panel-head"><h2 id="metering-readings-head">抄表记录</h2><div class="metering-tools">
            <button v-if="canRecord" type="button" class="button primary" @click="startForm('reading')"><Plus :size="15" aria-hidden="true" />录入抄表</button>
            <button v-if="canRecord" type="button" class="button outline" :disabled="!recent.length" @click="startForm('replacement')"><Repeat2 :size="15" aria-hidden="true" />登记换表</button>
            <button type="button" class="button outline" :disabled="!recent.length" @click="exportTable"><Download :size="15" aria-hidden="true" />导出 CSV</button>
          </div></header>
          <div class="metering-scroll" role="region" aria-label="抄表记录表" tabindex="0">
            <table class="metering-table"><thead><tr><th scope="col">抄表时刻（北京时间）</th><th scope="col">类别</th><th scope="col">表底（{{ meterMedia[medium].unit }}）</th>
              <th scope="col">旧表终值</th><th scope="col">新表倍率 / 编号</th><th scope="col">校验</th><th v-if="!isDemo" scope="col">录入人</th><th scope="col">备注</th></tr></thead>
              <tbody><tr v-for="entry in recent" :key="entry.at"><th scope="row">{{ siteDateTime(entry.at) }}</th><td>{{ entry.replacement ? '换表' : '抄表' }}</td>
                <td>{{ fixedText(entry.bottom, 3) }}</td><td>{{ entry.replacement ? fixedText(entry.replacement.closing, 3) : '—' }}</td>
                <td>{{ entry.replacement ? `×${fixedText(entry.replacement.multiplier, 3)} · ${entry.replacement.serial}` : '—' }}</td>
                <td :class="{ 'metering-warning': entry.flagged }">{{ entry.flagged ? '异常已备注' : '通过' }}</td><td v-if="!isDemo">{{ entry.actorName }}</td><td>{{ entry.note || '—' }}</td></tr></tbody></table>
            <p v-if="!recent.length" class="metering-empty" role="status">暂无抄表记录</p>
          </div>
        </section>
      </template>

      <section v-else-if="tab === 'totals'" class="business-surface metering-panel" aria-labelledby="metering-totals-head">
        <header class="metering-panel-head"><h2 id="metering-totals-head">账期汇总</h2><button type="button" class="button outline" @click="exportTable"><Download :size="15" aria-hidden="true" />导出 CSV</button></header>
        <p v-if="span" class="metering-note">{{ siteDateTime(span.start) }} 至 {{ siteDateTime(span.end) }} · 北京时间</p>
        <div class="metering-scroll" role="region" aria-label="账期汇总表" tabindex="0"><table class="metering-table">
          <thead><tr><th scope="col">表计</th><th scope="col">计量边界</th><th scope="col">期初表底</th><th scope="col">期末表底</th><th scope="col">换表次数</th><th scope="col">用量（{{ meterMedia[medium].unit }}）</th><th scope="col">核算状态</th></tr></thead>
          <tbody><tr v-for="row in totals" :key="row.meter.id"><th scope="row"><a class="detail-link" :href="`#/metering?site=${encodeURIComponent(station.id)}&medium=${medium}&meter=${row.meter.id}`">{{ row.meter.name }}</a></th>
            <td>{{ row.meter.role === 'supply' ? '总表' : '分项' }}</td><td>{{ row.result ? fixedText(row.result.startReading, 3) : '—' }}</td>
            <td>{{ row.result ? fixedText(row.result.endReading, 3) : '—' }}</td><td>{{ row.result?.changes ?? '—' }}</td><td>{{ row.result ? fixedText(row.result.used, 6) : '—' }}</td>
            <td>{{ row.result ? '已核算' : '缺账期边界读数' }}</td></tr></tbody>
        </table></div>
      </section>

      <section v-else-if="tab === 'bills'" class="business-surface metering-panel" aria-labelledby="metering-bills-head">
        <header class="metering-panel-head"><h2 id="metering-bills-head">账单归档</h2><div class="metering-tools">
          <button v-if="canBill" type="button" class="button primary" :disabled="!canArchive" @click="startForm('bill')"><Archive :size="15" aria-hidden="true" />生成账单</button>
          <button type="button" class="button outline" :disabled="!bills.length" @click="exportTable"><Download :size="15" aria-hidden="true" />导出 CSV</button>
        </div></header>
        <p class="metering-note">{{ month }} · {{ archived ? '已归档' : canArchive ? `可结算 ${fixedText(supplyConsumption!.used, 6)} ${meterMedia[medium].unit}` :
          month === limitMonth ? '账期未结束' : '缺总表边界读数' }}</p>
        <div v-if="bills.length" class="metering-scroll" role="region" aria-label="账单归档表" tabindex="0"><table class="metering-table">
          <thead><tr><th scope="col">账单编号</th><th scope="col">账期</th><th scope="col">总表用量（{{ meterMedia[medium].unit }}）</th><th scope="col">单价（元）</th><th scope="col">金额（元）</th><th scope="col">归档时刻（北京时间）</th><th v-if="!isDemo" scope="col">归档人</th></tr></thead>
          <tbody><tr v-for="invoice in bills" :key="invoice.id"><th scope="row">{{ invoice.id }}</th><td>{{ invoice.period }}</td>
            <td>{{ fixedText(invoice.usage, 6) }}</td><td>{{ fixedText(invoice.rate, 4) }}</td><td>{{ money(invoice.amount) }}</td><td>{{ siteDateTime(invoice.archivedAt) }}</td><td v-if="!isDemo">{{ invoice.actorName }}</td></tr></tbody>
        </table></div>
        <p v-else class="metering-empty" role="status">此介质暂无归档账单。</p>
      </section>

      <section v-else class="business-surface metering-panel" aria-labelledby="metering-loss-head">
        <header class="metering-panel-head"><h2 id="metering-loss-head">同边界损耗</h2><button type="button" class="button outline" :disabled="!balance"
          @click="exportTable"><Download :size="15" aria-hidden="true" />导出 CSV</button></header>
        <p v-if="span" class="metering-note">{{ siteDateTime(span.start) }} 至 {{ siteDateTime(span.end) }} · 北京时间</p>
        <dl v-if="balance" class="metering-metrics metering-balance" aria-label="损耗指标">
          <div><dt>总表用量</dt><dd>{{ fixedText(balance.input, 6) }} <small>{{ meterMedia[medium].unit }}</small></dd></div>
          <div><dt>分项合计</dt><dd>{{ fixedText(balance.output, 6) }} <small>{{ meterMedia[medium].unit }}</small></dd></div>
          <div><dt>计量差</dt><dd>{{ fixedText(balance.difference, 6) }} <small>{{ meterMedia[medium].unit }}</small></dd></div>
          <div><dt>差率</dt><dd>{{ balance.rate === null ? '—' : new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 2 }).format(balance.rate) }}</dd></div>
        </dl>
        <p v-if="balance && balance.difference < 0n" class="metering-note metering-warning" role="status">分项用量超过总表，请复核该账期的计量边界和表底。</p>
        <p v-else-if="!balance" class="metering-empty" role="status">总表或分项缺少同一账期的边界读数。</p>
        <div class="metering-scroll" role="region" aria-label="损耗总分表明细" tabindex="0"><table class="metering-table">
          <thead><tr><th scope="col">表计</th><th scope="col">边界</th><th scope="col">用量（{{ meterMedia[medium].unit }}）</th><th scope="col">账期读数</th></tr></thead>
          <tbody><tr v-for="row in totals" :key="row.meter.id"><th scope="row"><a class="detail-link" :href="`#/metering?site=${encodeURIComponent(station.id)}&medium=${medium}&meter=${row.meter.id}`">{{ row.meter.name }}</a></th>
            <td>{{ row.meter.role === 'supply' ? '总表' : '分项' }}</td><td>{{ row.result ? fixedText(row.result.used, 6) : '—' }}</td><td>{{ row.result ? '边界齐全' : '边界缺测' }}</td></tr></tbody>
        </table></div>
      </section>
    </template>

    <OpsDialog v-if="form" :busy="saving" :title="form === 'meter' ? (meters.length ? '新增分项表' : '登记总表') : form === 'bill' ? '确认归档账单' : form === 'replacement' ? '登记换表' : '录入抄表'" v-slot="{ close: dismissDialog }" @close="form = undefined">
      <form v-if="form === 'meter'" class="ops-form" @submit.prevent="registerMeter">
        <p class="ops-full metering-note">{{ station?.name }} · {{ meterMedia[medium].label }} · {{ meters.length ? '分项表' : '总表' }}</p>
        <label class="ops-field"><span>表计名称</span><input v-model="meterName" required maxlength="48" /></label>
        <label class="ops-field"><span>表计编号</span><input v-model="serial" required maxlength="32" /></label>
        <label class="ops-field"><span>倍率</span><input v-model="multiplier" type="text" inputmode="decimal" required maxlength="10" /></label>
        <label class="ops-field"><span>日用量上限（{{ meterMedia[medium].unit }}）</span><input v-model="limit" type="text" inputmode="numeric" required maxlength="9" /></label>
        <p v-if="formError" class="ops-error ops-full" role="alert">{{ formError }}</p>
        <div class="ops-form-actions ops-full">
          <button type="button" class="ops-button" :disabled="saving" @click="dismissDialog">取消</button>
          <button type="submit" class="ops-button ops-primary" :disabled="saving">登记表计</button>
        </div>
      </form>
      <form v-else-if="form === 'bill'" class="ops-form" @submit.prevent="submitBill">
        <p class="ops-full metering-note">{{ station?.name }} · {{ month }} · {{ meterMedia[medium].label }}总表</p>
        <label class="ops-field"><span>单价（元/{{ meterMedia[medium].unit }}）</span><input v-model="price" type="text" inputmode="decimal" required maxlength="16" /></label>
        <p class="ops-full metering-bill-preview">账单金额 <strong>{{ billPreview === undefined ? '—' : `${money(billPreview)} 元` }}</strong></p>
        <p v-if="formError" class="ops-error ops-full" role="alert">{{ formError }}</p>
        <div class="ops-form-actions ops-full"><button type="button" class="ops-button" @click="dismissDialog">取消</button>
          <button type="submit" class="ops-button ops-primary" :disabled="saving || billPreview === undefined">归档账单</button></div>
      </form>
      <form v-else-if="meter" class="ops-form" @submit.prevent="submitReading">
        <p class="ops-full metering-note">{{ meter.name }} · {{ currentMeter.serial }} · 当前倍率 ×{{ fixedText(currentMeter.multiplier, 3) }}</p>
        <label class="ops-field"><span>抄表时刻（北京时间）</span><input v-model="timestamp" type="datetime-local" required /></label>
        <template v-if="form === 'replacement'">
          <label class="ops-field"><span>旧表终值（{{ meterMedia[medium].unit }}）</span><input v-model="closing" type="text" inputmode="decimal" required maxlength="15" /></label>
          <label class="ops-field"><span>新表编号</span><input v-model="serial" maxlength="32" required /></label>
          <label class="ops-field"><span>新表倍率</span><input v-model="multiplier" type="text" inputmode="decimal" required maxlength="10" /></label>
        </template>
        <label class="ops-field"><span>{{ form === 'replacement' ? '新表起值' : '表底' }}（{{ meterMedia[medium].unit }}）</span><input v-model="bottom" type="text" inputmode="decimal" required maxlength="15" /></label>
        <label class="ops-field ops-full"><span>{{ form === 'replacement' ? '换表说明' : '备注' }}</span><textarea v-model="note" rows="2" maxlength="200" :required="form === 'replacement' || warning" /></label>
        <label v-if="warning" class="ops-full metering-check"><input v-model="confirmed" type="checkbox" />已核对异常读数</label>
        <p v-if="formError" class="ops-error ops-full" role="alert">{{ formError }}</p>
        <div class="ops-form-actions ops-full"><button type="button" class="ops-button" @click="dismissDialog">取消</button>
          <button type="submit" class="ops-button ops-primary" :disabled="saving">保存记录</button></div>
      </form>
    </OpsDialog>
  </main>
</template>
