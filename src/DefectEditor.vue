<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import OpsDialog from './OpsDialog.vue'
import { defectLevels, opsLocalDateTime, readOpsDateTime, type Defect, type DefectFields, type DefectLevel } from './operationsHandover'
import { workStates, type WorkOrder } from './useOperations'

const props = defineProps<{ previous?: Defect; devices: string[]; orders: WorkOrder[]; error?: string }>()
const emit = defineEmits<{ close: []; save: [fields: DefectFields] }>()
const title = ref(props.previous?.title ?? '')
const device = ref(props.previous?.device ?? '')
const level = ref<DefectLevel>(props.previous?.level ?? 'routine')
const assignee = ref(props.previous?.assignee ?? '')
const discovered = ref(opsLocalDateTime(props.previous?.discoveredAt ?? Date.now()))
const description = ref(props.previous?.description ?? '')
const order = ref(props.previous?.workOrderId ?? '')
const validation = ref('')
const choices = computed(() => [...new Set([...props.devices, props.previous?.device].filter((value): value is string => Boolean(value)))])
const orderChoices = computed(() => props.orders.filter(item => item.device === device.value))
watch(device, () => { order.value = '' })

function save() {
  const discoveredAt = readOpsDateTime(discovered.value)
  if (!title.value.trim() || !choices.value.includes(device.value) || !description.value.trim() ||
    discoveredAt === null || discoveredAt > Date.now()) {
    validation.value = '请填写缺陷标题、设备、有效发现时间和缺陷描述。'
    return
  }
  validation.value = ''
  emit('save', { title: title.value.trim(), device: device.value, level: level.value, assignee: assignee.value.trim(),
    discoveredAt, description: description.value.trim(), workOrderId: order.value || null })
}
</script>

<template>
  <OpsDialog :title="previous ? '编辑缺陷' : '登记缺陷'" v-slot="{ close: dismissDialog }" @close="emit('close')">
    <form class="ops-form" @submit.prevent="save">
      <label class="ops-field ops-full"><span>缺陷标题</span><input v-model="title" maxlength="100" required /></label>
      <label class="ops-field"><span>缺陷设备</span><select v-model="device" required>
        <option value="">选择设备</option><option v-for="choice in choices" :key="choice" :value="choice">{{ choice }}</option>
      </select></label>
      <label class="ops-field"><span>缺陷级别</span><select v-model="level">
        <option v-for="(name, value) in defectLevels" :key="value" :value="value">{{ name }}</option>
      </select></label>
      <label class="ops-field"><span>缺陷责任人</span><input v-model="assignee" maxlength="60" /></label>
      <label class="ops-field"><span>发现时间（北京时间）</span><input v-model="discovered" type="datetime-local" required /></label>
      <label class="ops-field ops-full"><span>缺陷描述</span><textarea v-model="description" rows="3" maxlength="1000" required /></label>
      <label class="ops-field ops-full"><span>关联工单</span><select v-model="order">
        <option value="">不关联</option>
        <option v-if="order && !orderChoices.some(item => item.id === order)" :value="order">{{ order }} · 当前未读取到工单</option>
        <option v-for="item in orderChoices" :key="item.id" :value="item.id">{{ item.title }} · {{ workStates[item.status] }} · {{ item.id }}</option>
      </select></label>
      <p v-if="validation || error" class="ops-full ops-error" role="alert">{{ validation || error }}</p>
      <div class="ops-form-actions ops-full">
        <button class="ops-button" type="button" @click="dismissDialog">取消</button>
        <button class="ops-button ops-primary" type="submit">保存缺陷</button>
      </div>
    </form>
  </OpsDialog>
</template>
