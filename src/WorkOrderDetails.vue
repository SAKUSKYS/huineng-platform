<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Check, ClipboardCheck, Play, Wrench } from 'lucide-vue-next'
import { alarmLevelNames } from './alarmLevels'
import OpsActivity from './OpsActivity.vue'
import OpsDialog from './OpsDialog.vue'
import WorkOrderCosts from './WorkOrderCosts.vue'
import { session } from './session'
import { allows } from './permissions'
import { stamp, useMonitoringFeed } from './useMonitoringFeed'
import { alarmDetailHref, inspectionRecordHref, priorities, useOpsMutation, workStates, type Priority, type WorkDetails } from './useOperations'

const props = defineProps<{ orderId: string }>()
const emit = defineEmits<{ close: []; changed: [] }>()
const url = computed(() => `/api/workorders?id=${encodeURIComponent(props.orderId)}`)
const { data: order, error: loadError, refresh, invalidate } = useMonitoringFeed<WorkDetails>(url)
const costBusy = ref(false)
const costView = computed(() => JSON.stringify([props.orderId, session.value?.user?.id,
  session.value?.user?.permissions, session.value?.user?.administrator, session.value?.user?.siteScope]))
const assignee = ref('')
const priority = ref<Priority>('normal')
const completion = ref('')
const note = ref('')
const { busy, error, conflict, submit } = useOpsMutation()
const currentRevision = ref<number>()

watch(order, (value, previous) => {
  if (!value || value.id === previous?.id && value.revision === currentRevision.value) return
  if (value.id !== previous?.id || previous.assignee === assignee.value) assignee.value = value.assignee
  if (value.id !== previous?.id || previous.priority === priority.value) priority.value = value.priority
  currentRevision.value = value.revision
})

async function update(action: 'assignment' | 'status' | 'notes', fields: object) {
  const item = order.value
  if (!item || costBusy.value) return
  const result = await submit<WorkDetails>(`/api/workorders/${action}`, { id: item.id, revision: item.revision, ...fields })
  if (!result) {
    if (conflict.value) void refresh()
    return
  }
  order.value = result
  if (action === 'assignment') {
    assignee.value = result.assignee
    priority.value = result.priority
  } else if (action === 'notes') {
    note.value = ''
  } else {
    completion.value = ''
  }
  emit('changed')
}
</script>

<template>
  <OpsDialog title="工单详情" :subtitle="orderId" :busy="costBusy" @close="emit('close')">
    <p v-if="!order" class="ops-loading" role="status">{{ loadError ? '无法读取此工单' : '正在读取工单' }}</p>
    <template v-else>
      <section class="ops-section">
        <h3><ClipboardCheck :size="16" />{{ order.title }}</h3>
        <dl class="ops-grid">
          <div><dt>设备</dt><dd>{{ order.device }}</dd></div>
          <div><dt>来源</dt><dd class="work-alarm-source"><a v-if="order.alarmId && allows('alarms.view')" class="detail-link" :href="alarmDetailHref(order.alarmId, order.device)">查看来源告警</a><a v-else-if="order.inspectionRecordId && allows('inspections.view')" class="detail-link" :href="inspectionRecordHref(order.inspectionRecordId)">查看来源巡检</a><span v-else>{{ order.alarmId ? '告警创建' : order.inspectionRecordId ? '巡检转单' : '手动创建' }}</span><span v-if="order.alarmLevel" class="alarm-level-tag" :data-alarm-level="order.alarmLevel">{{ alarmLevelNames[order.alarmLevel] }}</span></dd></div>
          <div><dt>处理状态</dt><dd>{{ workStates[order.status] }}</dd></div>
          <div><dt>创建时间</dt><dd>{{ stamp(order.createdAt) }}</dd></div>
          <div><dt>当前负责人</dt><dd>{{ order.assignee || '未指派' }}</dd></div>
          <div><dt>优先级</dt><dd>{{ priorities[order.priority] }}</dd></div>
          <div class="ops-full"><dt>任务说明</dt><dd><p class="ops-paragraph">{{ order.description }}</p></dd></div>
          <template v-if="order.completedAt !== null">
            <div><dt>完工时间</dt><dd>{{ stamp(order.completedAt) }}</dd></div>
            <div class="ops-full"><dt>完工说明</dt><dd><p class="ops-paragraph">{{ order.completion }}</p></dd></div>
          </template>
        </dl>
      </section>

      <WorkOrderCosts v-if="order.status !== 'pending' && allows('workorders.view')" :key="costView"
        :id="order.id" :revision="order.revision" :blocked="busy || loadError"
        @busy="costBusy = $event" @changed="invalidate(); emit('changed')" />

      <section v-if="order.status !== 'completed' && allows('workorders.manage')" class="ops-section">
        <h3><Wrench :size="16" />指派与处理</h3>
        <form class="ops-form" @submit.prevent="update('assignment', { assignee, priority })">
          <label class="ops-field">
            <span>负责人</span>
            <input v-model="assignee" maxlength="60" placeholder="姓名或班组" aria-label="负责人">
          </label>
          <label class="ops-field">
            <span>优先级</span>
            <select v-model="priority" aria-label="优先级">
              <option v-for="(label, key) in priorities" :key="key" :value="key">{{ label }}</option>
            </select>
          </label>
          <div class="ops-form-actions ops-full">
            <button type="submit" class="ops-button" :disabled="costBusy || busy || (priority === order.priority && assignee.trim() === order.assignee)">保存指派</button>
            <button v-if="order.status === 'pending'" type="button" class="ops-button ops-primary" :disabled="busy || !order.assignee" @click="update('status', { status: 'in_progress' })"><Play :size="14" />开始处理</button>
          </div>
        </form>
        <p v-if="order.status === 'pending' && !order.assignee" class="ops-help ops-muted">保存负责人后可开始处理。</p>
        <form v-if="order.status === 'in_progress'" class="ops-form completion-form" @submit.prevent="update('status', { status: 'completed', completion })">
          <label class="ops-field ops-full">
            <span>完工说明</span>
            <textarea v-model="completion" rows="3" maxlength="1000" required aria-label="完工说明" />
          </label>
          <div class="ops-form-actions ops-full"><button type="submit" class="ops-button ops-primary" :disabled="costBusy || busy || !completion.trim()"><Check :size="15" />提交完工</button></div>
        </form>
      </section>

      <OpsActivity :records="order.records" title="处理记录" />
      <form v-if="allows('workorders.manage')" class="ops-form" @submit.prevent="update('notes', { message: note })">
        <label class="ops-field ops-full"><span>处理记录</span><textarea v-model="note" rows="2" maxlength="1000" aria-label="处理记录" /></label>
        <p v-if="error" class="ops-error ops-full" role="alert">{{ error }}</p>
        <p v-if="loadError" class="ops-muted ops-full" role="status">刷新失败，正在显示上次成功记录。</p>
        <div class="ops-form-actions ops-full"><button type="submit" class="ops-button" :disabled="costBusy || busy || !note.trim()">添加记录</button></div>
      </form>
    </template>
  </OpsDialog>
</template>

<style scoped>
.completion-form { margin-top: 11px; }
</style>
