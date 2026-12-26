<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import { computed, ref, shallowRef, watch } from 'vue'
import { ArrowUpRight, Download, Plus, Search } from 'lucide-vue-next'
import WorkOrderForm from './WorkOrderForm.vue'
import OpsDateRange from './OpsDateRange.vue'
import OpsQueue from './OpsQueue.vue'
import { inPeriod } from './inspectionReview'
import { downloadReportCsv } from './energy'
import { canOpen } from './permissions'
import { platformRouteRestriction } from './platformAuthorization'
import DefectEditor from './DefectEditor.vue'
import OpsDialog from './OpsDialog.vue'
import { customerError } from './customerAccess'
import { siteDate, siteDateTime } from './energyCalendar'
import { updateRouteQuery, useMonitorQuery } from './navigation'
import { advanceDemoDefect, defectLevels, defectNext, defectStates, saveDemoDefect,
  type Defect, type DefectFields, type DefectState } from './operationsHandover'
import { opsFilter, workOrderHref, workStates, type WorkOrder } from './useOperations'

const props = defineProps<{ demo: boolean; editable: boolean; siteId: string; defects: Defect[]; devices: string[]; orders: WorkOrder[]; pending: boolean; error: boolean }>()
const query = useMonitorQuery()
const emit = defineEmits<{ refreshOrders: [] }>()
const workEnabled = computed(() => canOpen('workorders') && !platformRouteRestriction('workorders'))
const keyword = opsFilter(query, 'q')
const status = opsFilter(query, 'status', Object.keys(defectStates))
const level = opsFilter(query, 'level', Object.keys(defectLevels))
const assignee = opsFilter(query,'assignee')
const device = opsFilter(query,'device')
const from = opsFilter(query,'from')
const to = opsFilter(query,'to')
const queue = opsFilter(query,'queue',['open','unassigned','unlinked','review','returned'])
const owners = computed(() => [...new Set(props.defects.map(d=>d.assignee).filter(Boolean))])
const deviceNames = computed(() => [...new Set(props.defects.map(d=>d.device))])
const orderById = computed(() => new Map(props.orders.map(o=>[o.id,o])))
const matching = computed(() => {
  const term = keyword.value.trim().toLocaleLowerCase('zh-CN')
  return props.defects.filter(row => (!status.value || row.status === status.value) && (!level.value || row.level === level.value) &&
    (!assignee.value || assignee.value === row.assignee) && (!device.value || row.device === device.value) &&
    inPeriod(siteDate(row.discoveredAt),from.value,to.value) &&
    (!term || [row.title, row.id, row.device, row.assignee,row.description,row.workOrderId].some(text => text?.toLocaleLowerCase('zh-CN').includes(term))))
    .sort((a, b) => b.discoveredAt - a.discoveredAt)
})
const groups = computed(() => {
  const open = matching.value.filter(d => d.status !== 'closed')
  return [
    {key:'',label:'全部',rows:matching.value},
    {key:'open',label:'未关闭',rows:open},
    {key:'unassigned',label:'未指派',warning:true,rows:open.filter(d=>!d.assignee)},
    {key:'unlinked',label:'未关联工单',rows:open.filter(d=>!d.workOrderId)},
    {key:'review',label:'待验收',rows:open.filter(d=>d.status === 'review')},
    {key:'returned',label:'验收退回未结',warning:true,rows:open.filter(d=>d.status === 'processing' && d.history.some(h=>h.status === 'review'))},
  ]
})
const rows = computed(() => groups.value.find(g=>g.key === queue.value)!.rows)
const transfer = shallowRef<Defect>()
const conflict = ref('')
function linked(order: WorkOrder) {
  const entry = transfer.value
  transfer.value = undefined
  emit('refreshOrders')
  if (!entry) return
  try {
    if (!props.editable || entry.device !== order.device) throw new Error('关联条件已变化。')
    const { title,device,level,assignee,description,discoveredAt } = entry
    saveDemoDefect(props.siteId,{ title,device,level,assignee,description,discoveredAt,workOrderId:order.id },entry)
    feedback.value = '已关联工单 ' + order.id
    conflict.value = ''
  } catch {
    conflict.value = '工单 ' + order.id + ' 已创建，缺陷关联未保存。请在编辑缺陷中关联此单。'
  }
}
function download() {
  downloadReportCsv([['缺陷编号','标题','设备','级别','责任人','发现时间（北京时间）','状态','工单','缺陷描述','处理记录'],
    ...rows.value.map(r=>[r.id,r.title,r.device,defectLevels[r.level],r.assignee,siteDateTime(r.discoveredAt,true),defectStates[r.status],
      r.workOrderId,r.description,r.history.map(h=>[siteDateTime(h.at,true),h.actor,defectStates[h.status],h.note].join(' · ')).join('\n')])],
    '缺陷台账-' + siteDate(Date.now()) + '.csv')
}
const selected = ref<string>()
const current = computed(() => props.defects.find(row => row.id === selected.value))
const associated = computed(() => props.orders.find(order => order.id === current.value?.workOrderId))
const editor = ref<'new' | 'edit'>()
const edited = shallowRef<Defect>()
const nextState = ref<DefectState>()
const actor = ref('')
const note = ref('')
const actionError = ref('')
const feedback = ref('')
const transitionNames = { open: '待处理', processing: '开始或退回处理', review: '提交验收', closed: '验收关闭' } as const
watch(() => query.value.get('defect'), id => { if (id) selected.value = id }, { immediate: true })

watch(current, row => {
  actionError.value = ''
  nextState.value = row && defectNext[row.status][0]
  actor.value = row?.assignee ?? ''
  note.value = ''
}, { immediate: true })

function openEditor(mode: 'new' | 'edit') {
  actionError.value = ''
  feedback.value = ''
  edited.value = mode === 'edit' ? current.value : undefined
  editor.value = mode
}

function save(fields: DefectFields) {
  if (!props.editable || !editor.value) return
  try {
    const saved = saveDemoDefect(props.siteId, fields, edited.value)
    editor.value = undefined
    selected.value = saved.id
    feedback.value = '缺陷登记已保存。'
  } catch (error) { actionError.value = customerError(error) }
}

function transition() {
  if (!props.editable || !current.value || !nextState.value) return
  try {
    advanceDemoDefect(props.siteId, current.value, nextState.value, actor.value, note.value)
    feedback.value = '缺陷状态已更新。'
  } catch (error) { actionError.value = customerError(error) }
}

function closeDetail() {
  selected.value = undefined
  if (query.value.has('defect')) updateRouteQuery({ defect: null })
}
</script>

<template>
  <section class="business-surface ops-transfer-panel" aria-label="缺陷清单">
    <header v-if="demo" class="ops-transfer-header">
      <div class="ops-transfer-filters">
        <label class="ops-transfer-search"><Search :size="15" aria-hidden="true" />
          <input v-model="keyword" type="search" aria-label="搜索缺陷" placeholder="编号、标题、设备或责任人" />
        </label>
        <select v-model="status" aria-label="缺陷状态筛选">
          <option value="">全部状态</option><option v-for="(name, value) in defectStates" :key="value" :value="value">{{ name }}</option>
        </select>
        <select v-model="level" aria-label="缺陷级别筛选">
          <option value="">全部级别</option><option v-for="(name, value) in defectLevels" :key="value" :value="value">{{ name }}</option>
        </select>
        <select v-model="device" aria-label="缺陷设备筛选"><option value="">全部设备</option><option v-for="name in deviceNames" :key="name" :value="name">{{ name }}</option></select>
        <select v-model="assignee" aria-label="缺陷责任人筛选"><option value="">全部责任人</option><option v-for="name in owners" :key="name" :value="name">{{ name }}</option></select>
        <OpsDateRange label="发现" :from="from" :to="to" />
        <button v-if="device || assignee || status || level || keyword || from || to || queue" class="ops-transfer-detail" @click="updateRouteQuery({device:null,assignee:null,status:null,level:null,q:null,from:null,to:null,queue:null})">清除筛选</button>
      </div>
      <div class="defect-actions">
        <button v-if="rows.length" class="ops-button" @click="download"><Download :size="15" />导出 CSV</button>
        <button v-if="editable" type="button" class="ops-button ops-primary" @click="openEditor('new')"><Plus :size="15" aria-hidden="true" />登记缺陷</button>
      </div>
    </header>
    <OpsQueue v-if="defects.length" title="缺陷处理筛选" :active="queue" :items="groups.map(g=>({...g,count:g.rows.length}))" @select="queue = $event" />
    <p v-if="conflict" class="ops-transfer-message" role="alert">{{ conflict }}</p>
    <p v-if="feedback" class="ops-transfer-message" role="status">{{ feedback }}</p>
    <div v-if="rows.length" class="ops-transfer-scroll" role="region" aria-label="缺陷列表" tabindex="0">
      <table class="ops-transfer-table" data-adaptive="defects">
        <thead><tr><th scope="col">缺陷 / 编号</th><th scope="col">设备</th><th scope="col">责任人</th>
          <th scope="col">发现时间</th><th scope="col">级别</th><th scope="col">状态</th><th v-if="workEnabled">关联工单</th></tr></thead>
        <tbody><tr v-for="row in rows" :key="row.id" :data-defect-id="row.id">
          <th scope="row"><button class="ops-transfer-detail detail-link" type="button" @click="selected = row.id">
            <span><SearchHit :text="row.title" :query="keyword" /></span><ArrowUpRight :size="13" aria-hidden="true" />
          </button><small><SearchHit :text="row.id" :query="keyword" /></small></th>
          <td><SearchHit :text="row.device" :query="keyword" /></td><td><span class="ops-transfer-mobile-label">责任人</span><SearchHit :text="row.assignee || '未指派'" :query="keyword" /></td>
          <td class="ops-transfer-time">{{ siteDateTime(row.discoveredAt) }}</td>
          <td><span class="ops-transfer-level" :data-level="row.level">{{ defectLevels[row.level] }}</span></td>
          <td><span class="ops-transfer-state" :data-status="row.status">{{ defectStates[row.status] }}</span></td>
          <td v-if="workEnabled" class="defect-order">
            <a v-if="row.workOrderId" :href="workOrderHref(row.workOrderId,row.device)" class="detail-link">{{ row.workOrderId }}
              {{ orderById.has(row.workOrderId) ? workStates[orderById.get(row.workOrderId)!.status] : '' }}</a>
            <button v-else-if="editable && row.status !== 'closed' && devices.includes(row.device)" class="ops-transfer-detail" @click="transfer = row">转工单</button>
            <span v-else>—</span>
          </td>
        </tr></tbody>
      </table>
    </div>
    <p v-else class="ops-transfer-empty" role="status">
      {{ demo ? '没有符合筛选条件的缺陷。' : '正式站点尚未启用缺陷档案。' }}
    </p>
  </section>

  <OpsDialog v-if="transfer && editable && workEnabled" title="缺陷转工单" :subtitle="transfer.id" @close="transfer = undefined">
    <p class="ops-muted">工单保存到站点，缺陷关联仅保存在本机。</p>
    <WorkOrderForm :devices="[transfer.device]" :initial-device="transfer.device"
      :initial-title="('缺陷 · '+transfer.title).slice(0,100)" :initial-description="(transfer.id + ' · ' + transfer.description).slice(0,1000)"
      :initial-priority="transfer.level === 'critical' ? 'urgent' : transfer.level === 'important' ? 'high' : 'normal'"
      @cancel="transfer = undefined" @saved="linked" />
  </OpsDialog>
  <DefectEditor v-else-if="editor" :previous="edited" :devices="devices" :orders="orders" :error="actionError"
    @close="editor = undefined; actionError = ''" @save="save" />
  <OpsDialog v-else-if="current" title="缺陷详情" :subtitle="current.title + ' · ' + current.id" @close="closeDetail">
    <dl class="ops-grid">
      <div><dt>设备</dt><dd>{{ current.device }}</dd></div><div><dt>缺陷责任人</dt><dd>{{ current.assignee || '未指派' }}</dd></div>
      <div><dt>级别</dt><dd>{{ defectLevels[current.level] }}</dd></div>
      <div><dt>状态</dt><dd :data-status="current.status" class="ops-transfer-state">{{ defectStates[current.status] }}</dd></div>
      <div><dt>发现时间（北京时间）</dt><dd>{{ siteDateTime(current.discoveredAt) }}</dd></div>
      <div><dt>关联工单</dt><dd>
        <a v-if="associated && workEnabled" :href="workOrderHref(associated.id, associated.device)" class="detail-link">{{ associated.title }} · {{ workStates[associated.status] }}</a>
        <span v-else>{{ current.workOrderId ?? '未关联' }}</span>
      </dd></div>
      <div class="ops-full"><dt>缺陷描述</dt><dd class="ops-transfer-multiline">{{ current.description }}</dd></div>
    </dl>
    <section class="ops-transfer-dialog-section" aria-label="缺陷处理记录">
      <h3>处理记录</h3>
      <ol class="ops-transfer-history"><li v-for="(entry, index) in current.history" :key="index">
        <strong>{{ defectStates[entry.status] }}</strong><span>{{ siteDateTime(entry.at) }} · {{ entry.actor }} · {{ entry.note }}</span>
      </li></ol>
    </section>
    <form v-if="editable && defectNext[current.status].length" class="ops-form ops-transfer-dialog-section" @submit.prevent="transition">
      <label class="ops-field"><span>处理动作</span><select v-model="nextState">
        <option v-for="value in defectNext[current.status]" :key="value" :value="value">{{ transitionNames[value] }}</option>
      </select></label>
      <label class="ops-field"><span>处理人</span><input v-model="actor" maxlength="60" required /></label>
      <label class="ops-field ops-full"><span>处理说明</span><textarea v-model="note" rows="2" maxlength="600" required /></label>
      <p v-if="actionError" class="ops-full ops-error" role="alert">{{ actionError }}</p>
      <div class="ops-form-actions ops-full">
        <button type="button" class="ops-button" @click="openEditor('edit')">编辑缺陷</button>
        <button v-if="!current.workOrderId && !error && !pending && workEnabled && devices.includes(current.device)" type="button" class="ops-button" @click="transfer = current">转工单</button>
        <button type="submit" class="ops-button ops-primary">保存处理</button>
      </div>
    </form>
  </OpsDialog>
</template>
<style scoped>
.defect-actions { display:flex; flex-wrap:wrap; gap:8px; margin-left:auto }
.ops-transfer-filters { flex-basis:710px }
.ops-transfer-search { flex-basis:170px }
@media (max-width:560px) {
  .defect-order { grid-column:1/-1 }
}
</style>
