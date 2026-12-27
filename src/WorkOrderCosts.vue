<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { ChevronDown, Download, RefreshCw, ReceiptText } from 'lucide-vue-next'
import { apiFetch } from './session'
import { downloadReportCsv } from './energy'
import { siteDateTime } from './energyCalendar'
import { stamp, useMonitoringFeed } from './useMonitoringFeed'
import { allows } from './permissions'
import type { SparePart } from './spareParts'

const props = defineProps<{ id: string; revision: number; blocked: boolean }>()
const emit = defineEmits<{ busy: [boolean]; changed: [] }>()
const names = { issue: '领用', return: '退回', labor: '工时', other: '其他费用', reverse: '冲销' }
type Kind = keyof typeof names
type Entry = {
  entryId: string; kind: Kind; actor: string; time: number; note: string; amountFen: number
  originalId?: string; originalKind?: Kind; reversedBy?: string; minutes?: number; hourlyFen?: number
  partId?: string; code?: string; name?: string; model?: string; unit?: string; balance?: number
  quantity?: number; remaining?: number; unitPriceFen?: number
}
type Ledger = {
  revision: number; canPost: boolean; canMove: boolean; entries: Entry[]
  parts: Pick<SparePart, 'id' | 'code' | 'name' | 'model' | 'unit' | 'balance' | 'revision'>[]
  totals: { materialsFen: number | null; laborFen: number; minutes: number; otherFen: number; totalFen: number | null }
}
const endpoint = '/api/workorders/costs'
const expanded = ref(false)
const url = computed(() => expanded.value ? endpoint + '?id=' + encodeURIComponent(props.id) : '')
const { data, pending, error, invalidate } = useMonitoringFeed<Ledger>(url, 60000)
const money = (fen?: number | null) => fen == null ? '—' : (fen / 100).toLocaleString('zh-CN', {
  style: 'currency', currency: 'CNY', minimumFractionDigits: 2,
})
const kind = ref<Kind>()
const original = shallowRef<Entry>()
const partId = ref('')
const part = computed(() => data.value?.parts.find(p => p.id === partId.value))
const quantity = ref(1)
const minutes = ref(60)
const amount = ref('')
const note = ref('')
const busy = ref(false)
const message = ref('')
const revision = ref(0)
const form = ref<HTMLFormElement>()
const retry = shallowRef<{ entryId: string; body: string }>()
const canPost = computed(() => data.value?.canPost && allows('workorders.manage'))
const canMove = computed(() => canPost.value && data.value?.canMove && allows('devices.view'))
const outdated = computed(() => revision.value !== data.value?.revision)
const unavailable = computed(() => props.blocked || pending.value || error.value || busy.value)
const maxQuantity = computed(() => kind.value === 'return' ? original.value?.remaining : part.value?.balance)
let active = true

watch(() => props.revision, value => {
  if (expanded.value && value !== data.value?.revision) invalidate()
})
watch(data, value => {
  if (!value) return
  if (retry.value && value.entries.some(entry => entry.entryId === retry.value?.entryId)) accepted()
  if (!canPost.value || (!canMove.value && (kind.value === 'issue' || original.value?.partId))) reset()
})
onBeforeUnmount(() => { active = false; emit('busy', false) })

function download() {
  if (!data.value || unavailable.value) return
  downloadReportCsv([
    ['工单编号', '记录时间（北京时间）', '类型', '流水号', '关联流水号', '冲销流水号', '备件编号', '备件名称', '型号',
      '领用为正退回为负', '单位', '单价（元）', '结存', '工时（分钟）', '时薪（元）', '发生额（元）', '说明', '操作人'],
    ...data.value.entries.map(row => [
      props.id, siteDateTime(row.time, true), names[row.kind], row.entryId, row.originalId ?? '', row.reversedBy ?? '',
      row.code ?? '', row.name ?? '', row.model ?? '', row.quantity ?? null, row.unit ?? '',
      row.unitPriceFen == null ? null : row.unitPriceFen / 100, row.balance ?? null, row.minutes ?? null,
      row.hourlyFen == null ? null : row.hourlyFen / 100, row.amountFen / 100, row.note, row.actor,
    ]),
  ], props.id + '-工时与费用.csv')
}

function reset() {
  kind.value = undefined
  original.value = undefined
  retry.value = undefined
  message.value = ''
}
function begin(action: Kind, entry?: Entry) {
  if (!data.value || retry.value || busy.value) return
  reset()
  kind.value = action
  original.value = entry
  partId.value = ''
  quantity.value = 1
  minutes.value = 60
  amount.value = note.value = ''
  revision.value = data.value.revision
  requestAnimationFrame(() => form.value?.scrollIntoView({ block: 'nearest' }))
}
function accepted() {
  reset()
  emit('changed')
}
function makeRequest() {
  const action = kind.value
  const entryId = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('')
  const fields: Record<string, unknown> = { id: props.id, entryId, revision: revision.value, kind: action, note: note.value.trim() }
  if (action === 'return' || action === 'reverse') fields.originalId = original.value?.entryId
  if (action === 'issue' || action === 'return') fields.quantity = quantity.value
  if (action === 'issue' || action === 'labor' || action === 'other') {
    if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(amount.value.trim())) throw new Error('请输入金额，保留至多两位小数。')
    const [yuan, cents = ''] = amount.value.trim().split('.')
    const fen = Number(yuan) * 100 + Number(cents.padEnd(2, '0'))
    if (action === 'issue') Object.assign(fields, { partId: partId.value, partRevision: part.value?.revision, unitPriceFen: fen })
    if (action === 'labor') Object.assign(fields, { minutes: minutes.value, hourlyFen: fen })
    if (action === 'other') fields.amountFen = fen
  }
  return { entryId, body: JSON.stringify(fields) }
}
async function save() {
  if (!kind.value || !canPost.value || unavailable.value || (outdated.value && !retry.value)) return
  let request
  try { request = retry.value ?? makeRequest() }
  catch (e) { message.value = (e as Error).message; return }
  busy.value = true
  emit('busy', true)
  message.value = ''
  try {
    const response = await apiFetch(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Role': 'operator' },
      body: request.body, signal: AbortSignal.timeout(12000),
    })
    const result = await response.json()
    if (!active) return
    if (response.status >= 500) throw new Error()
    if (!response.ok) {
      retry.value = undefined
      if (response.status === 401 || response.status === 403) { reset(); data.value = undefined }
      message.value = result.error || '登记失败'
      if (response.status === 409 || response.status === 403) invalidate()
      return
    }
    data.value = result
    accepted()
  } catch {
    if (active) {
      // Reconcile the exact entry first. An explicit retry retains the same id and body.
      retry.value = request
      message.value = '提交结果待核对'
      invalidate()
    }
  } finally {
    busy.value = false
    if (active) emit('busy', false)
  }
}
</script>

<template>
  <section class="ops-section costs">
    <button type="button" class="cost-toggle" :aria-expanded="expanded" :disabled="busy" @click="expanded = !expanded">
      <ReceiptText :size="16" />工时与费用
      <ChevronDown :size="16" />
    </button>
    <div v-if="expanded" class="cost-body">
      <div class="cost-bar">
        <strong v-if="data">合计 {{ money(data.totals.totalFen) }}</strong>
        <span v-else class="ops-muted">{{ pending ? '读取中' : '台账暂不可用' }}</span>
        <button v-if="data?.entries.length" class="ops-button" type="button" :disabled="unavailable" @click="download">
          <Download :size="14" />导出 CSV
        </button>
        <button class="ops-button" type="button" :disabled="pending || busy" @click="invalidate">
          <RefreshCw :size="14" />{{ retry ? '核对记录' : '刷新台账' }}
        </button>
      </div>
      <p v-if="error" class="ops-error" role="alert">费用读取失败，请刷新台账。</p>
      <p v-if="message" class="ops-error" role="alert">{{ message }}</p>
      <template v-if="data">
        <dl class="ops-grid amounts">
          <div><dt>物料净额</dt><dd>{{ money(data.totals.materialsFen) }}</dd></div>
          <div><dt>工时 · {{ data.totals.minutes }} 分钟</dt><dd>{{ money(data.totals.laborFen) }}</dd></div>
          <div><dt>其他费用</dt><dd>{{ money(data.totals.otherFen) }}</dd></div>
        </dl>
        <p v-if="data.totals.totalFen === null" class="ops-muted">物料明细与合计需备件查看权限。</p>
        <div v-if="canPost && !kind" class="ops-line-actions">
          <button v-if="canMove" class="ops-button" :disabled="unavailable" @click="begin('issue')">领用备件</button>
          <button class="ops-button" :disabled="unavailable" @click="begin('labor')">登记工时</button>
          <button class="ops-button" :disabled="unavailable" @click="begin('other')">其他费用</button>
        </div>
        <form v-if="canPost && kind" ref="form" class="ops-form cost-form" @submit.prevent="save">
          <strong class="ops-full">{{ names[kind] }}
            <template v-if="original"> · {{ original.name || names[original.kind] }} · {{ money(original.amountFen) }} · {{ stamp(original.time) }}</template>
          </strong>
          <p v-if="outdated && !retry" class="ops-error ops-full">工单有变更，请取消并重新核对。</p>
          <label v-if="kind === 'issue'" class="ops-field ops-full"><span>库存备件</span>
            <select v-model="partId" :disabled="busy || !!retry" required aria-label="库存备件">
              <option value="">{{ data.parts.length ? '选择备件' : '暂无可领库存' }}</option>
              <option v-for="item in data.parts" :key="item.id" :value="item.id">{{ item.code }} · {{ item.name }} {{ item.model }} · 余 {{ item.balance }} {{ item.unit }}</option>
            </select>
          </label>
          <label v-if="kind === 'issue' || kind === 'return'" class="ops-field">
            <span>{{ names[kind] }}数量 <template v-if="maxQuantity">· 最多 {{ maxQuantity }} {{ part?.unit || original?.unit }}</template></span>
            <input v-model.number="quantity" type="number" required min="1" :max="maxQuantity" :disabled="busy || !!retry" aria-label="数量">
          </label>
          <label v-if="kind === 'labor'" class="ops-field"><span>工时（分钟）</span>
            <input v-model.number="minutes" type="number" required min="1" max="60000" :disabled="busy || !!retry" aria-label="工时分钟">
          </label>
          <label v-if="kind !== 'reverse' && kind !== 'return'" class="ops-field">
            <span>{{ kind === 'issue' ? '领用单价' : kind === 'labor' ? '每小时费用' : '金额' }}（元）</span>
            <input v-model="amount" type="text" inputmode="decimal" maxlength="12" required :disabled="busy || !!retry" aria-label="金额">
          </label>
          <label class="ops-field ops-full"><span>{{ kind === 'reverse' ? '冲销原因' : '费用说明' }}</span>
            <input v-model="note" maxlength="120" :required="kind === 'other' || kind === 'reverse'" :disabled="busy || !!retry" aria-label="费用说明">
          </label>
          <div class="ops-form-actions ops-full">
            <button class="ops-button" type="button" :disabled="busy" @click="reset">取消</button>
            <button class="ops-button ops-primary" type="submit" :disabled="unavailable || (outdated && !retry)">
              {{ retry ? '原单重试' : '确认' + names[kind] }}
            </button>
          </div>
        </form>
        <p v-if="!data.entries.length" class="ops-muted">暂无费用记录</p>
        <ol v-else class="cost-list">
          <li v-for="item in data.entries" :key="item.entryId">
            <div>
              <strong>{{ names[item.kind] }}{{ item.originalKind ? ' · ' + names[item.originalKind] : '' }}
                <span v-if="item.reversedBy" class="ops-muted"> · 已冲销</span>
              </strong>
              <span v-if="item.partId">{{ item.code }} · {{ item.name }} {{ item.model }} · {{ Math.abs(item.quantity!) }} {{ item.unit }} × {{ money(item.unitPriceFen) }} · 结存 {{ item.balance }}</span>
              <span v-if="item.minutes">{{ Math.abs(item.minutes) }} 分钟 · {{ money(item.hourlyFen) }}/时</span>
              <span v-if="item.note">{{ item.note }}</span>
              <span class="ops-muted">{{ stamp(item.time) }} · {{ item.actor }}</span>
            </div>
            <div class="cost-actions">
              <strong :class="{ credit: item.amountFen < 0 }">{{ money(item.amountFen) }}</strong>
              <template v-if="canPost && !item.reversedBy && item.kind !== 'reverse' && !kind">
                <button v-if="canMove && item.remaining" class="ops-button" :disabled="unavailable" @click="begin('return', item)">退回 {{ item.remaining }} {{ item.unit }}</button>
                <button v-if="(!item.partId || canMove) && (item.kind !== 'issue' || item.remaining === item.quantity)" class="ops-button" :disabled="unavailable" @click="begin('reverse', item)">冲销</button>
              </template>
            </div>
          </li>
        </ol>
      </template>
    </div>
  </section>
</template>

<style scoped>
.cost-toggle { width: 100%; background: none; border: 0; padding: 0; color: inherit; display: flex; align-items: center; gap: 6px; font: inherit; font-weight: 650; font-size: 14px; cursor: pointer; }
.cost-toggle svg { color: var(--ops-blue); }
.cost-toggle svg:last-child { margin-left: auto; }
.cost-toggle[aria-expanded=true] svg:last-child { transform: rotate(180deg); }
.cost-body, .cost-list li > div { display: grid; min-width: 0; gap: 6px; }
.cost-body { margin-top: 10px; }
.cost-bar, .cost-list li { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
.cost-bar { flex-wrap: wrap; gap: 6px; }
.cost-bar strong { font-size: 16px; margin-right: auto; }
.costs .amounts { grid-template-columns: repeat(3, minmax(0,1fr)); padding: 10px; background: var(--ops-row); gap: 8px; }
.amounts dd { font-weight: 650; }
.cost-list { list-style: none; margin: 0; padding: 0; max-height: 380px; overflow-y: auto; }
.cost-list li { border-top: 1px solid var(--ops-rule); padding: 10px 0; }
.cost-actions { text-align: right; align-self: start; justify-items: end; }
.cost-actions button { white-space: nowrap; }
.cost-actions .credit { color: var(--theme-success); }
.cost-form { padding-block: 12px; }
@media (max-width: 500px) {
  .costs .amounts { grid-template-columns: repeat(2, minmax(0,1fr)); }
  .cost-list li { align-items: stretch; flex-direction: column; gap: 6px; }
  .cost-list .cost-actions { display: flex; flex-wrap: wrap; align-items: center; }
}
</style>
