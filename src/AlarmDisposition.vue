<script setup lang="ts">
import { computed, ref } from 'vue'
import { Bell, Check, ClipboardPlus } from 'lucide-vue-next'
import { alarmLevelNames, alarmState, alarmStateLabel } from './alarmLevels'
import type { Point } from './model'
import OpsActivity from './OpsActivity.vue'
import OpsDialog from './OpsDialog.vue'
import StationRuleReadings from './StationRuleReadings.vue'
import { navigateTo, routeHref } from './navigation'
import WorkOrderForm from './WorkOrderForm.vue'
import { allows, canOpen } from './permissions'
import { stamp, useMonitoringFeed } from './useMonitoringFeed'
import { useOpsMutation, workOrderHref, type AlarmDetails, type WorkDetails } from './useOperations'

const props = defineProps<{ alarmId: string; startOrder?: boolean; points?: Point[] }>()
const emit = defineEmits<{ close: []; changed: [] }>()
const { data: event, error: loadError } = useMonitoringFeed<AlarmDetails>(computed(() => `/api/alarm?id=${encodeURIComponent(props.alarmId)}`))
const rule = computed(() => event.value?.stationRule)
const unit = computed(() => props.points?.find(p => p.id === event.value?.pointId)?.unit)
function reading(value: number | null) {
  return value == null ? '—' : unit.value ? `${value} ${unit.value}` : String(value)
}
const note = ref('')
const creating = ref(props.startOrder === true && allows('workorders.manage'))
const canCreate = computed(() => creating.value && !event.value?.workOrderId && allows('workorders.manage'))
const { busy, error, submit } = useOpsMutation()

async function record(action: 'acknowledge' | 'notes') {
  const result = await submit<AlarmDetails>(`/api/alarms/${action}`, { id: props.alarmId, message: note.value })
  if (!result) return
  event.value = result
  if (action === 'notes') note.value = ''
  emit('changed')
}

function orderSaved(order: WorkDetails) {
  emit('changed')
  navigateTo(workOrderHref(order.id, order.device))
}
</script>

<template>
  <OpsDialog :title="canCreate ? '创建告警工单' : '告警处置详情'" :subtitle="alarmId" @close="emit('close')">
    <p v-if="!event" class="ops-loading" role="status">{{ loadError ? '无法读取此告警' : '正在读取告警' }}</p>
    <WorkOrderForm v-else-if="canCreate" :alarm="event" @saved="orderSaved" @cancel="props.startOrder ? emit('close') : (creating = false)" />
    <template v-else>
      <section class="ops-section" :data-alarm-level="event.level">
        <h3><Bell :size="16" />{{ event.message }}</h3>
        <dl class="ops-grid">
          <div><dt>设备</dt><dd>{{ event.device }} <code v-if="event.pointId">{{ event.pointId }}</code></dd></div>
          <div><dt>级别</dt><dd><span class="alarm-level-tag">{{ alarmLevelNames[event.level] }}</span></dd></div>
          <div><dt>发生时间</dt><dd>{{ stamp(event.start) }}</dd></div>
          <div><dt>告警状态</dt><dd class="alarm-detail-state" :class="alarmState(event)">{{ alarmStateLabel(event) }}<template v-if="event.end !== null"> · {{ stamp(event.end) }}</template></dd></div>
          <div><dt>人工确认</dt><dd>{{ event.acknowledgedAt === null ? '未确认' : `已确认 · ${stamp(event.acknowledgedAt)}` }}</dd></div>
          <div v-if="allows('workorders.view')"><dt>关联工单</dt><dd>{{ event.workOrderId || '未创建' }}</dd></div>
        </dl>
        <div class="ops-line-actions">
          <button v-if="event.acknowledgedAt === null && allows('alarms.manage')" type="button" class="ops-button" :disabled="busy" @click="record('acknowledge')"><Check :size="15" />确认告警</button>
          <a v-if="event.workOrderId && allows('workorders.view')" class="ops-button ops-primary" :href="workOrderHref(event.workOrderId, event.device)">查看工单</a>
          <button v-else-if="!event.workOrderId && allows('workorders.manage')" type="button" class="ops-button ops-primary" :disabled="busy" @click="creating = true"><ClipboardPlus :size="15" />创建工单</button>
          <a v-if="event.pointId && allows('analysis.view')" class="ops-button" :href="routeHref('history', { point: event.pointId, at: event.start })">查看趋势</a>
        </div>
      </section>
      <section v-if="rule" class="ops-section" data-station-rule>
        <h3>站端值守 · {{ rule.name }} <small>V{{ rule.version }}</small></h3>
        <StationRuleReadings v-if="rule.conditions && event.pointId" :rule="rule" :primary="event.pointId"
          :points="points" :derived="rule.derived" :readings="rule.triggerReadings" :ended="rule.endReadings" event />
        <dl class="ops-grid">
          <div v-if="rule.conditions"><dt>连续保持</dt><dd>{{ rule.holdSeconds ? rule.holdSeconds + ' 秒' : '即时触发' }}</dd></div>
          <template v-else>
          <div><dt>触发条件</dt><dd>{{ rule.operator === 'gt' ? '高于' : '低于' }} {{ reading(rule.threshold) }} · {{ rule.holdSeconds ? '持续 ' + rule.holdSeconds + ' 秒' : '即时触发' }}</dd></div>
          <div><dt>触发读数</dt><dd>{{ reading(rule.triggerValue) }}</dd></div>
          <div><dt>恢复条件</dt><dd>{{ rule.operator === 'gt' ? '≤' : '≥' }} {{ reading(rule.recovery) }}</dd></div>
          </template>
          <div v-if="event.closedManually"><dt>停用人</dt><dd>{{ rule.closedBy }}</dd></div>
          <div v-else-if="!rule.conditions"><dt>恢复读数</dt><dd>{{ reading(rule.endValue) }}</dd></div>
          <div v-if="event.closedManually" class="ops-full"><dt>停用原因</dt><dd>{{ rule.reason }}</dd></div>
        </dl>
        <div v-if="event.end === null && canOpen('automation')" class="ops-line-actions">
          <a class="ops-button" :href="routeHref('automation', { tab: 'station', rule: rule.id })">查看值守规则</a>
        </div>
      </section>
      <OpsActivity :records="event.records" title="告警处置记录" />
      <form v-if="allows('alarms.manage')" class="ops-form" @submit.prevent="record('notes')">
        <label class="ops-field ops-full"><span>处置备注</span><textarea v-model="note" rows="2" maxlength="1000" aria-label="处置备注" /></label>
        <p v-if="error" class="ops-error ops-full" role="alert">{{ error }}</p>
        <p v-if="loadError" class="ops-muted ops-full" role="status">刷新失败，正在显示上次成功记录。</p>
        <div class="ops-form-actions ops-full"><button type="submit" class="ops-button" :disabled="busy || !note.trim()">添加备注</button></div>
      </form>
    </template>
  </OpsDialog>
</template>
