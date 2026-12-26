<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { alarmTimeline } from './alarmAnalysis'
import type { JournalEntry } from './deviceJournal'
import { siteDateTime } from './energyCalendar'
import { defectStates } from './operationsHandover'
import { allows } from './permissions'
import { useMonitoringFeed } from './useMonitoringFeed'
import { recordLabels, useOpsMutation, workStates, type AlarmDetails, type WorkDetails } from './useOperations'
import WorkOrderForm from './WorkOrderForm.vue'
import OpsDialog from './OpsDialog.vue'

const props = defineProps<{ row: JournalEntry; canCreate: boolean }>()
const emit = defineEmits<{ changed: []; open: [id: string]; saved: [order: WorkDetails] }>()
const creating = ref(false)
const note = ref('')
const { submit, error, busy } = useOpsMutation()
const alarmFeed = useMonitoringFeed<AlarmDetails>(computed(() => props.row.alarm && allows('alarms.view')
  ? '/api/alarm?id=' + encodeURIComponent(props.row.alarm.id) : ''))
const workFeed = useMonitoringFeed<WorkDetails>(computed(() => props.row.order && allows('workorders.view')
  ? '/api/workorders?id=' + encodeURIComponent(props.row.order.id) : ''))
watch(() => props.row.order?.revision, (next, before) => {
  if (next != null && before != null && next !== before) workFeed.invalidate()
})
const alarm = computed(() => {
  const item = alarmFeed.data.value
  return item && item.id === props.row.alarm?.id && item.device === props.row.alarm.device ? item : undefined
})
const work = computed(() => {
  const item = workFeed.data.value
  return item && item.id === props.row.order?.id && item.device === props.row.order.device ? item : undefined
})
const timeline = computed(() => {
  const { alarm: source, visit, defect } = props.row
  const events = source ? alarmTimeline(source, alarm.value, work.value)
    : (work.value?.records ?? []).map(item => ({ time: item.time, actor: item.actor, text: item.message, label: recordLabels[item.kind], type: item.kind }))
  if (visit) events.push({ time: visit.executedAt, actor: visit.actor, label: '执行巡检', text: visit.note, type: 'visit' })
  for (const item of defect?.history ?? []) events.push({ time: item.at, actor: item.actor, label: defectStates[item.status], text: item.note, type: 'defect' })
  return events.sort((a, b) => a.time - b.time)
})
const format = (time: number) => siteDateTime(time, true)
async function record(action: 'acknowledge' | 'notes') {
  if (!alarm.value || !allows('alarms.manage')) return
  const result = await submit<AlarmDetails>('/api/alarms/' + action, { id: alarm.value.id, message: note.value })
  if (result) {
    if (action === 'notes') note.value = ''
    alarmFeed.data.value = result
    emit('changed')
  }
}
async function transfer() {
  const visit = props.row.visit
  if (!visit || visit.result !== 'abnormal' || !props.canCreate) return
  const result = await submit<WorkDetails>('/api/workorders', {
    inspectionRecordId: visit.id, title: ('巡检异常 · ' + visit.planName).slice(0, 100), description: visit.note, priority: 'high',
  })
  if (result) emit('saved', result)
}
function saved(order: WorkDetails) {
  creating.value = false
  alarmFeed.invalidate()
  emit('saved', order)
}
</script>

<template>
  <div class="device-trace">
    <div class="trace-summary">
      <span v-if="row.alarm">告警 {{ row.alarm.id }} · {{ row.alarm.message }} · {{ row.alarm.pointId || '设备级' }}</span>
      <span v-if="row.visit">巡检 {{ row.visit.id }} · {{ row.visit.planName }} · {{ row.visit.checklist }}</span>
      <span v-if="row.defect">缺陷 {{ row.defect.id }} · {{ row.defect.description }}</span>
      <span v-if="row.order">工单 {{ row.order.id }} · {{ row.order.title }} · {{ row.order.assignee || '未指派' }} · {{ workStates[row.order.status] }}</span>
      <strong v-if="row.order?.status === 'completed' && row.alarm?.end === null">工单已完工，告警仍未恢复，请复核现场状态。</strong>
    </div>
    <div class="trace-actions">
      <slot />
      <button v-if="alarm && alarm.acknowledgedAt == null && allows('alarms.manage')" type="button" :disabled="busy" @click="record('acknowledge')">确认告警</button>
      <button v-if="row.order" type="button" @click="emit('open', row.order.id)">查看工单</button>
      <button v-else-if="canCreate && alarm && !alarm.workOrderId && !row.alarm?.workOrderId" type="button" @click="creating = true">创建告警工单</button>
      <button v-else-if="canCreate && row.visit?.result === 'abnormal' && !row.visit.workOrderId" type="button" :disabled="busy" @click="transfer">巡检异常转工单</button>
    </div>
    <ol>
      <li v-for="(entry, i) in timeline" :key="i"><time>{{ format(entry.time) }}</time><b>{{ entry.label }}</b>
        <span>{{ entry.actor }}</span><span>{{ entry.text }}</span></li>
    </ol>
    <p v-if="alarmFeed.error.value || workFeed.error.value" role="status">部分处置记录读取失败。</p>
    <form v-if="alarm && allows('alarms.manage')" @submit.prevent="record('notes')">
      <input v-model="note" aria-label="处置备注" maxlength="1000" placeholder="填写现场复核结果或处置备注" />
      <button type="submit" :disabled="busy || !note.trim()">添加备注</button>
    </form>
    <p v-if="error" role="alert">{{ error }}</p>
    <OpsDialog v-if="creating && canCreate && alarm" title="创建告警工单" :subtitle="alarm.id" @close="creating = false">
      <WorkOrderForm :alarm="alarm" @cancel="creating = false" @saved="saved" />
    </OpsDialog>
  </div>
</template>

<style scoped>
.device-trace { padding: 12px 16px; border-inline-start: 2px solid var(--business-blue); overflow-wrap: anywhere; }
.trace-summary { display: grid; gap: 4px; }
.trace-summary strong { color: var(--business-error); }
.trace-actions, .device-trace > form { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.trace-actions :is(button, a), .trace-actions :slotted(*), .device-trace > form :is(button, input) { border: 1px solid var(--theme-border); border-radius: var(--business-control-radius); background: var(--theme-row); color: var(--business-blue); padding: 6px 10px; font: inherit; }
.device-trace > form input { flex: 1; min-width: 140px; color: inherit; }
.device-trace button:disabled { opacity: .55; }
.device-trace > ol { list-style: none; margin: 10px 0; padding: 0; }
.device-trace > ol li { display: grid; grid-template-columns: 145px 90px 100px 1fr; gap: 8px; padding: 6px 0; border-top: 1px solid var(--business-rule); white-space: pre-wrap; }
.device-trace time { color: var(--business-muted); }
@container journal (max-width: 690px) {
  .device-trace > ol li { display: flex; flex-wrap: wrap; }
  .device-trace > ol li span:last-child { width: 100%; }
}
</style>
