<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import { computed, ref, shallowRef, watch } from 'vue'
import { ArrowUpRight, Download, Plus, Search } from 'lucide-vue-next'
import { downloadReportCsv } from './energy'
import HandoverEditor from './HandoverEditor.vue'
import OpsDialog from './OpsDialog.vue'
import { customerError } from './customerAccess'
import { siteDate, siteDateTime } from './energyCalendar'
import { routeHref, updateRouteQuery, useMonitorQuery } from './navigation'
import { confirmDemoHandover, dutyShifts, saveDemoHandover, type OpenItem, type ShiftFields, type ShiftHandover } from './operationsHandover'
import { alarmDetailHref, opsFilter, workOrderHref } from './useOperations'

const props = defineProps<{ demo: boolean; editable: boolean; siteId: string; handovers: ShiftHandover[]; items: OpenItem[]; pending: boolean; error: boolean }>()
const query = useMonitorQuery()
const status = opsFilter(query, 'status', ['pending', 'confirmed'])
const shift = opsFilter(query, 'shift', Object.keys(dutyShifts))
const search = opsFilter(query, 'q')
const matching = computed(() => props.handovers.filter(row =>
  (!shift.value || row.shift === shift.value) &&
  (!search.value.trim() || [row.from,row.to,row.id,row.note,row.confirmation?.note,...row.items.flatMap(i => [i.id,i.device,i.title])]
    .some(value => value?.toLowerCase().includes(search.value.trim().toLowerCase()))))
  .sort((a, b) => b.handoverAt - a.handoverAt))
const rows = computed(() => matching.value.filter(row => !status.value || status.value === (row.confirmation ? 'confirmed' : 'pending')))
const pendingCount = computed(() => matching.value.filter(row => !row.confirmation).length)
const selected = ref<string>()
const current = computed(() => props.handovers.find(row => row.id === selected.value))
const editor = ref<'new' | 'edit'>()
const edited = shallowRef<ShiftHandover>()
const note = ref('')
const errorText = ref('')
const feedback = ref('')
const labels = { defect: '缺陷', order: '工单', alarm: '告警' }
const itemType = ref<OpenItem['type']>()
const key = (item: OpenItem) => item.type + ':' + item.id
const open = computed(() => new Map(props.items.map(item => [key(item),item])))
const latest = computed(() => {
  const records = new Map<string,ShiftHandover>()
  for (const row of props.handovers) {
    for (const item of row.items) {
      const last = records.get(key(item))
      if (!last || last.handoverAt < row.handoverAt) records.set(key(item),row)
    }
  }
  return records
})
const uncoveredOnly = ref(false)
const byType = computed(() => props.items.filter(item => !itemType.value || item.type === itemType.value))
const unseen = computed(() => byType.value.filter(item => !latest.value.has(key(item))))
const outstanding = computed(() => uncoveredOnly.value ? unseen.value : byType.value)
watch(itemType, () => { uncoveredOnly.value = false })
function download() {
  downloadReportCsv([
    ['交班编号','班次','交班人','接班人','交班时间（北京时间）','确认时间','交班纪要','接班备注','移交数量','移交明细'],
    ...rows.value.map(r => [r.id,dutyShifts[r.shift],r.from,r.to,siteDateTime(r.handoverAt,true),
      r.confirmation ? siteDateTime(r.confirmation.at,true) : '',r.note,r.confirmation?.note ?? '',r.items.length,
      r.items.map(i => [labels[i.type],i.id,i.device,i.title,i.status].join(' · ')).join('\n')]),
  ],'交接班记录-' + siteDate(Date.now()) + '.csv')
}
watch(() => query.value.get('handover'), id => { if (id) selected.value = id }, { immediate: true })
watch(current, () => { note.value = ''; errorText.value = '' })

function itemHref(item: OpenItem) {
  if (item.type === 'defect') return routeHref('defects', { defect: item.id })
  if (item.type === 'alarm') return alarmDetailHref(item.id, item.device)
  return workOrderHref(item.id, item.device)
}

function openEditor(mode: 'new' | 'edit') {
  edited.value = mode === 'edit' ? current.value : undefined
  editor.value = mode
  errorText.value = ''
  feedback.value = ''
}

function save(fields: ShiftFields) {
  if (!props.editable || !editor.value) return
  try {
    const saved = saveDemoHandover(props.siteId, fields, edited.value)
    editor.value = undefined
    selected.value = saved.id
    feedback.value = '交班记录已保存，待接班人确认。'
  } catch (error) { errorText.value = customerError(error) }
}

function confirm() {
  if (!props.editable || !current.value) return
  try {
    confirmDemoHandover(props.siteId, current.value, note.value)
    feedback.value = '接班已确认。'
  } catch (error) { errorText.value = customerError(error) }
}

function closeDetail() {
  selected.value = undefined
  if (query.value.has('handover')) updateRouteQuery({ handover: null })
}
</script>

<template>
  <section class="business-surface ops-transfer-panel" aria-label="交接班记录">
    <header v-if="demo" class="ops-transfer-header">
      <div class="ops-transfer-filters">
        <label class="ops-transfer-search"><Search :size="15" /><input type="search" aria-label="搜索交接班" v-model="search" placeholder="搜索人员、纪要、移交事项" /></label>
        <select v-model="shift" aria-label="班次筛选">
          <option value="">全部班次</option><option v-for="(label,value) in dutyShifts" :key="value" :value="value">{{ label }}</option>
        </select>
        <select v-model="status" aria-label="交接状态筛选">
          <option value="">全部状态</option><option value="pending">待接班</option><option value="confirmed">已确认</option>
        </select>
        <button class="ops-transfer-detail" :aria-pressed="status === 'pending'" @click="status = status === 'pending' ? '' : 'pending'">待接班 {{ pendingCount }}</button>
      </div>
      <button class="ops-button" :disabled="!rows.length" @click="download"><Download :size="15" />导出 CSV</button>
      <button v-if="editable" type="button" class="ops-button ops-primary" @click="openEditor('new')"><Plus :size="15" aria-hidden="true" />发起交班</button>
    </header>
    <p v-if="feedback" class="ops-transfer-message" role="status">{{ feedback }}</p>
    <p v-if="demo && error" class="ops-transfer-message" role="alert">部分未结事项同步失败。</p>
    <div v-if="rows.length" class="ops-transfer-scroll" role="region" aria-label="交接班列表" tabindex="0">
      <table class="ops-transfer-table" data-adaptive="shift">
        <thead><tr><th scope="col">班次 / 编号</th><th scope="col">交班人</th><th scope="col">接班人</th>
          <th scope="col">交班时间</th><th scope="col">移交事项</th><th scope="col">状态</th></tr></thead>
        <tbody><tr v-for="row in rows" :key="row.id" :data-handover-id="row.id">
          <th scope="row"><button class="ops-transfer-detail detail-link" type="button" :aria-label="'查看交班 ' + row.id" @click="selected = row.id">
            {{ dutyShifts[row.shift] }}<ArrowUpRight :size="13" aria-hidden="true" />
          </button><small><SearchHit :text="row.id" :query="search" /></small></th>
          <td><span class="ops-transfer-mobile-label">交班</span><SearchHit :text="row.from" :query="search" /></td>
          <td><span class="ops-transfer-mobile-label">接班</span><SearchHit :text="row.to" :query="search" /></td><td class="ops-transfer-time">{{ siteDateTime(row.handoverAt) }}</td>
          <td>{{ row.items.length }} 项<span v-if="row.items.length && !pending && !error"> · 仍未结 {{ row.items.filter(i => open.has(key(i))).length }}</span></td>
          <td><span class="ops-transfer-state" :data-status="row.confirmation ? 'closed' : 'open'">{{ row.confirmation ? '已确认' : '待接班' }}</span></td>
        </tr></tbody>
      </table>
    </div>
    <p v-else class="ops-transfer-empty" role="status">{{ demo ? '没有符合筛选条件的交接班记录。' : '正式站点尚未启用交接班记录。' }}</p>
  </section>

  <section v-if="demo" class="business-surface ops-transfer-panel" aria-label="当前未结事项">
    <header class="ops-transfer-header">
      <h2>当前未结事项</h2>
      <div class="business-segments">
        <button type="button" :aria-pressed="!itemType" @click="itemType = undefined">全部 {{ items.length }}</button>
        <button v-for="(label,code) in labels" :key="code" type="button" :aria-pressed="itemType === code" @click="itemType = code">{{ label }} {{ items.filter(i => i.type === code).length }}</button>
      </div>
      <button class="ops-transfer-detail" :aria-pressed="uncoveredOnly" @click="uncoveredOnly = !uncoveredOnly">无移交记录 {{ unseen.length }} 项</button>
    </header>
    <div v-if="outstanding.length" class="ops-transfer-scroll open-list">
      <table class="ops-transfer-table" data-compact>
        <thead><tr><th>事项</th><th>设备</th><th>当前状态</th><th>最近移交</th></tr></thead>
        <tbody><tr v-for="item in outstanding" :key="key(item)">
          <th><a :href="itemHref(item)" class="detail-link">{{ labels[item.type] }} · {{ item.title }}</a></th>
          <td data-label="设备">{{ item.device }}</td><td data-label="当前状态">{{ item.status }}</td>
          <td data-label="最近移交"><button v-if="latest.has(key(item))" type="button" class="ops-transfer-detail detail-link" @click="selected = latest.get(key(item))?.id">
            {{ latest.get(key(item))?.to }} · {{ latest.get(key(item))?.confirmation ? '已确认' : '待接班' }}
          </button><span v-else>—</span></td>
        </tr></tbody>
      </table>
    </div>
    <p v-else class="ops-transfer-empty">{{ pending ? '正在同步' : error ? '未结事项暂不可用' : '暂无未结事项' }}</p>
  </section>

  <HandoverEditor v-if="editor" :previous="edited" :items="items" :pending="pending" :error="errorText"
    @close="editor = undefined; errorText = ''" @save="save" />
  <OpsDialog v-else-if="current" title="交接班详情" :subtitle="dutyShifts[current.shift] + ' · ' + current.id" @close="closeDetail">
    <dl class="ops-grid">
      <div><dt>交班人</dt><dd>{{ current.from }}</dd></div><div><dt>接班人</dt><dd>{{ current.to }}</dd></div>
      <div><dt>交班时间（北京时间）</dt><dd>{{ siteDateTime(current.handoverAt) }}</dd></div>
      <div><dt>状态</dt><dd :data-status="current.confirmation ? 'closed' : 'open'" class="ops-transfer-state">{{ current.confirmation ? '已确认' : '待接班' }}</dd></div>
      <div class="ops-full"><dt>交班纪要</dt><dd class="ops-transfer-multiline">{{ current.note }}</dd></div>
    </dl>
    <section class="ops-transfer-dialog-section" aria-label="交班事项">
      <h3>交班时的未结事项</h3>
      <ul v-if="current.items.length" class="ops-transfer-history">
        <li v-for="item in current.items" :key="item.type + item.id">
          <a :href="itemHref(item)" class="detail-link" data-quiet>{{ item.title }}</a>
          <span>{{ labels[item.type] }} · {{ item.device }} · 交班时 {{ item.status }}
            <template v-if="!pending && !error"> · 当前 {{ open.get(key(item))?.status ?? '未在未结清单中' }}</template>
          </span>
        </li>
      </ul>
      <p v-else class="ops-muted">本次无移交事项。</p>
    </section>
    <section v-if="current.confirmation" class="ops-transfer-dialog-section" aria-label="接班确认记录">
      <h3>接班确认</h3>
      <p>{{ current.confirmation.by }} · {{ siteDateTime(current.confirmation.at) }}</p>
      <p v-if="current.confirmation.note" class="ops-transfer-multiline">{{ current.confirmation.note }}</p>
    </section>
    <form v-else-if="editable" class="ops-form ops-transfer-dialog-section" @submit.prevent="confirm">
      <label class="ops-field ops-full"><span>接班备注</span><textarea v-model="note" rows="2" maxlength="600" /></label>
      <p v-if="errorText" class="ops-full ops-error" role="alert">{{ errorText }}</p>
      <div class="ops-form-actions ops-full">
        <button class="ops-button" type="button" @click="openEditor('edit')">更正交班</button>
        <button class="ops-button ops-primary" type="submit">以{{ current.to }}身份确认接班</button>
      </div>
    </form>
  </OpsDialog>
</template>
<style scoped>
.open-list { max-height:42dvh }
.open-list table { min-width:510px }
.open-list thead { position:sticky; top:0 }
.open-list td:last-child { white-space:nowrap }
.ops-transfer-detail[aria-pressed=true] { font-weight:650; color:var(--theme-link); text-decoration:underline }
</style>
