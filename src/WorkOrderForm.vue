<script setup lang="ts">
import { ref } from 'vue'
import { ClipboardPlus } from 'lucide-vue-next'
import { alarmLevelNames } from './alarmLevels'
import type { AlarmEvent } from './useMonitoringFeed'
import { priorities, useOpsMutation, type Priority, type WorkDetails } from './useOperations'

const props = defineProps<{ devices?: string[]; initialDevice?: string; initialTitle?: string; initialDescription?: string; initialPriority?: Priority; alarm?: AlarmEvent }>()
const emit = defineEmits<{ saved: [order: WorkDetails]; cancel: [] }>()
const device = ref(props.alarm?.device ?? props.initialDevice ?? '')
const title = ref(props.alarm ? `${props.alarm.device} · ${props.alarm.message}` : props.initialTitle ?? '')
const description = ref(props.alarm ? `核查${props.alarm.device}${props.alarm.pointId ? `（${props.alarm.pointId}）` : ''}告警原因并记录处理结果。` : props.initialDescription ?? '')
const assignee = ref('')
const priority = ref<Priority>(props.alarm?.level === 3 ? 'urgent' : props.alarm?.level === 2 ? 'high' : props.initialPriority ?? 'normal')
const { busy, error, submit } = useOpsMutation()

async function save() {
  const source = location.hash
  const order = await submit<WorkDetails>('/api/workorders', {
    alarmId: props.alarm?.id, device: device.value, title: title.value, description: description.value,
    assignee: assignee.value, priority: priority.value,
  })
  if (order && location.hash === source) emit('saved', order)
}
</script>

<template>
  <form class="ops-form" @submit.prevent="save">
    <div v-if="alarm" class="work-alarm-source ops-full">来源告警<span class="alarm-level-tag" :data-alarm-level="alarm.level">{{ alarmLevelNames[alarm.level] }}</span></div>
    <label class="ops-field">
      <span>设备</span>
      <input v-if="alarm" :value="device" readonly aria-label="设备">
      <select v-else v-model="device" required aria-label="设备">
        <option value="">选择设备</option>
        <option v-if="device && !devices?.includes(device)" :value="device">{{ device }}</option>
        <option v-for="name in devices" :key="name" :value="name">{{ name }}</option>
      </select>
    </label>
    <label class="ops-field">
      <span>工单标题</span>
      <input v-model="title" maxlength="100" required aria-label="工单标题">
    </label>
    <label class="ops-field ops-full">
      <span>任务说明</span>
      <textarea v-model="description" rows="3" maxlength="1000" required aria-label="任务说明" />
    </label>
    <label class="ops-field">
      <span>负责人</span>
      <input v-model="assignee" maxlength="60" placeholder="可在开始处理前填写" aria-label="负责人">
    </label>
    <label class="ops-field">
      <span>优先级</span>
      <select v-model="priority" aria-label="优先级">
        <option v-for="(label, key) in priorities" :key="key" :value="key">{{ label }}</option>
      </select>
    </label>
    <p v-if="error" class="ops-error ops-full" role="alert">{{ error }}</p>
    <div class="ops-form-actions ops-full">
      <button class="ops-button" type="button" @click="emit('cancel')">取消</button>
      <button class="ops-button ops-primary" type="submit" :disabled="busy || (!alarm && !devices?.length)"><ClipboardPlus :size="15" />保存工单</button>
    </div>
  </form>
</template>
