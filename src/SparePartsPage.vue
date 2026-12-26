<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import './business-page.css'
import './operations.css'
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { ArrowDownToLine, ArrowDownToDot, ArrowUpFromDot, PackagePlus, Search } from 'lucide-vue-next'
import { downloadReportCsv } from './energy'
import { updateRouteQuery, useMonitorQuery } from './navigation'
import { session } from './session'
import { currentStation, parkSite } from './siteInventory'
import { stamp } from './useMonitoringFeed'
import { demoMoveSpare, demoSavePart, draftPart, editDemoSpares, emptySpareDirectory, loadSpares, moveSpare,
  readDemoSpares, saveSpare, spareCode, spareError, spareId, validateQuantity, type PartDraft, type SparePart } from './spareParts'

const query = useMonitorQuery('spare-parts')
const demo = computed(() => session.value?.mode === 'demo')
const station = computed(() => demo.value ? parkSite : currentStation)
const siteAllowed = computed(() => !query.value.get('site') || query.value.get('site') === station.value)
const canEdit = computed(() => siteAllowed.value && (demo.value || session.value?.user?.administrator === true))
const owner = computed(() => session.value?.user?.id ?? session.value?.mode)
const directory = shallowRef(emptySpareDirectory())
const pending = ref(false)
const failure = ref('')
const status = ref('')
const reload = ref(0)
const tab = computed(() => query.value.get('tab') === 'ledger' ? 'ledger' : 'stock')
const search = computed(() => query.value.get('q') ?? '')
const lowOnly = computed(() => query.value.get('low') === '1')
const partIndex = computed(() => new Map(directory.value.parts.map(part => [part.id, part])))
const filtered = computed(() => directory.value.parts.filter(part => {
  const fields = [part.code, part.name, part.model, part.location].join(' ')
  return (!lowOnly.value || part.balance <= part.minimum) && spareCode(fields).includes(spareCode(search.value))
}).sort((left, right) => left.code.localeCompare(right.code, 'zh-CN', { numeric: true })))
const lowCount = computed(() => directory.value.parts.filter(part => part.balance <= part.minimum).length)
const movements = computed(() => directory.value.movements.filter(movement => {
  const part = partIndex.value.get(movement.partId)
  return Boolean(part && (!query.value.get('part') || query.value.get('part') === part.id) &&
    spareCode([part.code, part.name, movement.reason, movement.actorName].join(' ')).includes(spareCode(search.value)))
}))

watch([station, siteAllowed, owner, reload], async ([site, allowed], _, cleanup) => {
  failure.value = ''
  directory.value = emptySpareDirectory()
  if (!allowed) return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  pending.value = true
  try {
    const data = demo.value ? readDemoSpares(site) : await loadSpares(controller.signal)
    if (!controller.signal.aborted) directory.value = data
  } catch (cause) {
    if (!controller.signal.aborted) failure.value = spareError(cause)
  } finally {
    if (!controller.signal.aborted) pending.value = false
  }
}, { immediate: true })

type Action = 'create' | 'edit' | 'in' | 'out'
const labels = { create: '新增备件', edit: '编辑备件', in: '入库', out: '出库' }
const action = ref<Action>('create')
const dialog = ref<HTMLDialogElement>()
const selected = shallowRef<SparePart>()
const form = ref<PartDraft>({ code: '', name: '', model: '', unit: '件', location: '', minimum: 0 })
const quantity = ref(1)
const reason = ref('')
const movementId = ref('')
const saving = ref(false)
const formError = ref('')
const metadata = computed(() => action.value === 'create' || action.value === 'edit')
const submittedOwner = ref<string>()

async function open(kind: Action, part?: SparePart) {
  if (!canEdit.value) return
  action.value = kind
  selected.value = part
  form.value = part ? draftPart(part) : { code: '', name: '', model: '', unit: '件', location: '', minimum: 0 }
  quantity.value = 1
  reason.value = ''
  movementId.value = spareId()
  formError.value = ''
  submittedOwner.value = owner.value
  await nextTick()
  dialog.value?.showModal()
}

async function submit() {
  if (saving.value || !canEdit.value || owner.value !== submittedOwner.value) return
  const siteId = station.value
  const selectedPart = selected.value
  const label = labels[action.value]
  saving.value = true
  formError.value = ''
  try {
    if (metadata.value) {
      const input = draftPart(form.value)
      if (demo.value) directory.value = await editDemoSpares(siteId, data => demoSavePart(data, siteId, input, selectedPart))
      else await saveSpare(siteId, input, selectedPart)
    } else if (selectedPart) {
      const entry = { id: movementId.value, partId: selectedPart.id, direction: action.value === 'in' ? 'in' as const : 'out' as const,
        quantity: validateQuantity(quantity.value), reason: reason.value.trim() }
      if (demo.value) directory.value = await editDemoSpares(siteId, data => demoMoveSpare(data, entry))
      else await moveSpare(siteId, entry)
    }
    if (!demo.value) reload.value++
    dialog.value?.close()
    status.value = label + '已保存。'
  } catch (cause) {
    formError.value = spareError(cause)
  } finally { saving.value = false }
}

function selectTab(value: 'ledger' | 'stock', part?: SparePart) {
  updateRouteQuery({ tab: value === 'ledger' ? 'ledger' : null, part: part?.id ?? null, q: null })
}

function exportCsv() {
  if (tab.value === 'stock') {
    downloadReportCsv([['编号', '名称', '规格型号', '库位', '单位', '结存', '最低库存'], ...filtered.value.map(part =>
      [part.code, part.name, part.model, part.location, part.unit, part.balance, part.minimum])], '备品备件库存.csv')
  } else {
    downloadReportCsv([['时间（北京时间）', '备件编号', '方向', '数量', '结存', '经手人', '说明'], ...movements.value.map(entry =>
      [stamp(Date.parse(entry.createdAt)), partIndex.value.get(entry.partId)?.code ?? '', labels[entry.direction], entry.quantity, entry.balance, entry.actorName, entry.reason])], '备品备件出入库.csv')
  }
}
</script>

<template>
  <main class="business-page spare-page" aria-labelledby="spare-title">
    <header class="spare-heading">
      <div><h1 id="spare-title">备品备件</h1><span v-if="demo" class="spare-muted">演示库存 · 本浏览器</span></div>
      <div class="spare-actions">
        <button class="button outline" type="button" :disabled="tab === 'stock' ? !filtered.length : !movements.length" @click="exportCsv">
          <ArrowDownToLine :size="16" aria-hidden="true" />导出 CSV</button>
        <button v-if="canEdit" class="button primary" type="button" @click="open('create')"><PackagePlus :size="16" aria-hidden="true" />新增备件</button>
      </div>
    </header>
    <p v-if="!siteAllowed" class="business-surface spare-state" role="status">没有此站点的备件访问权限。</p>
    <p v-else-if="failure" class="business-surface spare-state" role="alert">{{ failure }} <button class="button outline" type="button" @click="reload++">重新读取</button></p>
    <p v-else-if="pending" class="spare-state" role="status">正在读取备件档案</p>
    <template v-else>
      <p v-if="status" class="spare-state" role="status">{{ status }}</p>
      <section class="business-surface spare-workspace" aria-label="备件库存与流水">
        <header class="spare-toolbar">
          <div class="business-segments" role="group" aria-label="备件视图">
            <button type="button" :aria-pressed="tab === 'stock'" @click="selectTab('stock')">备件库存</button>
            <button type="button" :aria-pressed="tab === 'ledger'" @click="selectTab('ledger')">出入库流水</button>
          </div>
          <div class="spare-actions">
            <label class="spare-search"><Search :size="16" aria-hidden="true" /><input type="search" :value="search" aria-label="搜索备件" placeholder="编号、名称或关键词"
              @input="updateRouteQuery({ q: ($event.target as HTMLInputElement).value || null })" /></label>
            <button v-if="tab === 'stock'" type="button" class="button outline" :aria-pressed="lowOnly" @click="updateRouteQuery({ low: lowOnly ? null : 1 })">低库存 {{ lowCount }}</button>
            <button v-else-if="query.get('part')" type="button" class="button outline" @click="updateRouteQuery({ part: null })">全部备件</button>
          </div>
        </header>
        <div v-if="tab === 'stock' && filtered.length" class="spare-table-scroll" role="region" tabindex="0" aria-label="备件库存表">
          <table class="spare-table">
            <thead><tr><th scope="col">备件 / 编号</th><th scope="col">规格与库位</th><th scope="col">结存</th><th scope="col">最低库存</th><th scope="col">操作</th></tr></thead>
            <tbody><tr v-for="part in filtered" :key="part.id" :data-part-id="part.id">
              <th scope="row"><strong><SearchHit :text="part.name" :query="search" /></strong><small><SearchHit :text="part.code" :query="search" /></small></th>
              <td><SearchHit :text="part.model || '—'" :query="search" /><small><SearchHit :text="part.location || '—'" :query="search" /></small></td>
              <td><strong>{{ part.balance }} {{ part.unit }}</strong><small v-if="part.balance <= part.minimum" class="spare-low">低库存</small></td>
              <td>{{ part.minimum }}</td>
              <td><div class="spare-row-actions">
                <button type="button" class="button outline" @click="selectTab('ledger', part)">查流水</button>
                <template v-if="canEdit">
                  <button type="button" class="button outline" @click="open('in', part)"><ArrowDownToDot :size="14" aria-hidden="true" />入库</button>
                  <button type="button" class="button outline" :disabled="part.balance === 0" @click="open('out', part)"><ArrowUpFromDot :size="14" aria-hidden="true" />出库</button>
                  <button type="button" class="button outline" @click="open('edit', part)">编辑</button>
                </template>
              </div></td>
            </tr></tbody>
          </table>
        </div>
        <div v-else-if="tab === 'ledger' && movements.length" class="spare-table-scroll" role="region" tabindex="0" aria-label="备件出入库流水表">
          <table class="spare-table">
            <thead><tr><th scope="col">时间</th><th scope="col">备件</th><th scope="col">数量</th><th scope="col">结存</th><th scope="col">经手人</th><th scope="col">说明</th></tr></thead>
            <tbody><tr v-for="entry in movements" :key="entry.id" :data-movement-id="entry.id">
              <td>{{ stamp(Date.parse(entry.createdAt)) }}</td><th scope="row"><SearchHit :text="partIndex.get(entry.partId)?.name ?? ''" :query="search" /></th>
              <td>{{ entry.direction === 'in' ? '+' : '−' }}{{ entry.quantity }}<small>{{ labels[entry.direction] }}</small></td>
              <td>{{ entry.balance }}</td><td><SearchHit :text="entry.actorName" :query="search" /></td><td><SearchHit :text="entry.reason || '—'" :query="search" /></td>
            </tr></tbody>
          </table>
        </div>
        <p v-else class="spare-state" role="status">{{ tab === 'stock' ? (search || lowOnly ? '没有匹配的备件。' : '本站暂无备件档案。') : '没有匹配的出入库流水。' }}</p>
      </section>
    </template>

    <dialog ref="dialog" class="ops-dialog spare-dialog" aria-labelledby="spare-dialog-title" @cancel="saving && $event.preventDefault()">
      <form @submit.prevent="submit">
        <header class="ops-dialog-head"><h2 id="spare-dialog-title">{{ labels[action] }}</h2></header>
        <div class="ops-dialog-body spare-form">
          <template v-if="metadata">
            <label class="ops-field">备件编号<input v-model="form.code" maxlength="48" required autofocus /></label>
            <label class="ops-field">备件名称<input v-model="form.name" maxlength="80" required /></label>
            <label class="ops-field">规格型号<input v-model="form.model" maxlength="80" /></label>
            <label class="ops-field">单位<input v-model="form.unit" maxlength="16" required /></label>
            <label class="ops-field">库位<input v-model="form.location" maxlength="80" /></label>
            <label class="ops-field">最低库存<input v-model.number="form.minimum" type="number" min="0" max="2147483647" step="1" required /></label>
          </template>
          <template v-else>
            <p class="spare-form-wide">{{ selected?.name }} · 结存 {{ selected?.balance }} {{ selected?.unit }}</p>
            <label class="ops-field">数量<input v-model.number="quantity" type="number" min="1" max="2147483647" step="1" required autofocus /></label>
            <label class="ops-field spare-form-wide">业务说明<input v-model="reason" maxlength="120" /></label>
          </template>
          <p v-if="formError" class="spare-form-wide spare-low" role="alert">{{ formError }}</p>
        </div>
        <footer class="ops-dialog-foot"><button type="button" class="ops-button" :disabled="saving" @click="dialog?.close()">取消</button>
          <button type="submit" class="ops-button ops-primary" :disabled="saving">{{ saving ? '正在保存' : '确认保存' }}</button></footer>
      </form>
    </dialog>
  </main>
</template>

<style scoped>
.spare-page { min-width: 0; min-height: 0; overflow: auto; }
.spare-heading, .spare-actions, .spare-toolbar, .spare-row-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.spare-heading, .spare-toolbar { justify-content: space-between; }
.spare-heading { margin-block-end: var(--business-section-gap); }
.spare-toolbar { padding: var(--business-header-space); }
.spare-toolbar button[aria-pressed="true"] { background: var(--theme-surface-muted); }
.spare-muted, .spare-table small { color: var(--theme-text-muted); font-size: 12px; }
.spare-search { display: flex; align-items: center; gap: 6px; padding: 0 8px; border: 1px solid var(--theme-input-border); color: var(--theme-text-muted); border-radius: var(--business-control-radius); }
.spare-search:focus-within { outline: 2px solid var(--theme-focus); }
.spare-search input { min-height: 34px; width: min(180px, 44vw); padding: 0; border: 0; outline: 0; background: transparent; color: var(--theme-text); }
.spare-table-scroll { overflow-x: auto; }
.spare-table { width: 100%; min-width: 590px; border-collapse: collapse; text-align: left; font-variant-numeric: tabular-nums; }
.spare-table :is(td, th) { padding: 8px 16px; border-block-start: 1px solid var(--business-rule); overflow-wrap: anywhere; }
.spare-table thead th { background: var(--theme-surface-muted); color: var(--theme-text-muted); font-size: 12px; white-space: nowrap; }
.spare-table tbody tr:is(:hover, :focus-within) { background: var(--theme-row); }
.spare-table small { display: block; margin-block-start: 3px; }
.spare-table .spare-low, .spare-low { color: var(--theme-warning); }
.spare-row-actions .button { min-height: 32px; padding-inline: 8px; }
.spare-state { margin: 8px 0; padding: 8px 16px; color: var(--theme-text-muted); }
.spare-dialog form { margin: 0; }
.spare-form { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.spare-form-wide { grid-column: 1 / -1; margin: 0; }
@media (max-width: 540px) {
  .spare-table :is(td, th) { padding-inline: 8px; }
  .spare-form { grid-template-columns: minmax(0, 1fr); }
}
</style>
