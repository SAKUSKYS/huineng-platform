<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import { computed, ref } from 'vue'
import OpsDialog from './OpsDialog.vue'
import { dutyShifts, opsLocalDateTime, readOpsDateTime, type DutyShift, type OpenItem, type ShiftFields, type ShiftHandover } from './operationsHandover'

const props = defineProps<{ previous?: ShiftHandover; items: OpenItem[]; pending?: boolean; error?: string }>()
const emit = defineEmits<{ close: []; save: [fields: ShiftFields] }>()
const sourceNames = { defect: '缺陷', order: '工单', alarm: '告警' }
const key = (item: OpenItem) => item.type + ':' + item.id
const shift = ref<DutyShift>(props.previous?.shift ?? 'day')
const from = ref(props.previous?.from ?? '')
const to = ref(props.previous?.to ?? '')
const at = ref(opsLocalDateTime(props.previous?.handoverAt ?? Date.now()))
const notes = ref(props.previous?.note ?? '')
const selected = ref((props.previous?.items ?? []).map(key))
const validation = ref('')
const choices = computed(() => [...new Map([...(props.previous?.items ?? []), ...props.items].map(item => [key(item), item])).values()])
const search = ref('')
const filtered = computed(() => {
  const term = search.value.trim().toLowerCase()
  return term ? choices.value.filter(i => [i.device,i.title,i.id,sourceNames[i.type]].some(field => field.toLowerCase().includes(term))) : choices.value
})
const allChecked = computed(() => filtered.value.length > 0 && filtered.value.every(i => selected.value.includes(key(i))))
function toggleVisible() {
  const ids = new Set(filtered.value.map(key))
  selected.value = allChecked.value ? selected.value.filter(id => !ids.has(id)) : [...new Set([...selected.value,...ids])]
}

function save() {
  const handoverAt = readOpsDateTime(at.value)
  if (!from.value.trim() || !to.value.trim() || from.value.trim() === to.value.trim() || handoverAt === null ||
    handoverAt > Date.now() || !notes.value.trim()) {
    validation.value = '请填写不同的交班人、接班人、有效交班时间和交班纪要。'
    return
  }
  validation.value = ''
  emit('save', { shift: shift.value, from: from.value.trim(), to: to.value.trim(), handoverAt,
    note: notes.value.trim(), items: choices.value.filter(item => selected.value.includes(key(item))) })
}
</script>

<template>
  <OpsDialog :title="previous ? '更正交班' : '发起交班'" v-slot="{ close: dismissDialog }" @close="emit('close')">
    <form class="ops-form" @submit.prevent="save">
      <label class="ops-field"><span>交接班次</span><select v-model="shift">
        <option v-for="(label, value) in dutyShifts" :key="value" :value="value">{{ label }}</option>
      </select></label>
      <label class="ops-field"><span>交班时间（北京时间）</span><input v-model="at" type="datetime-local" required /></label>
      <label class="ops-field"><span>交班人</span><input v-model="from" maxlength="60" required /></label>
      <label class="ops-field"><span>接班人</span><input v-model="to" maxlength="60" required /></label>
      <label class="ops-field ops-full"><span>交班纪要</span><textarea v-model="notes" rows="3" maxlength="1500" required /></label>
      <fieldset class="ops-full ops-transfer-choices">
        <legend>移交事项 · 已选 {{ selected.length }}</legend>
        <p v-if="!choices.length" class="ops-muted">{{ pending ? '正在读取未结事项…' : '当前没有可选的未结事项。' }}</p>
        <div v-else class="ops-transfer-filters">
          <label class="ops-transfer-search"><input v-model="search" aria-label="搜索未结事项" placeholder="设备、类型、事项或编号" type="search" /></label>
          <button type="button" class="ops-transfer-detail" :disabled="!filtered.length" @click="toggleVisible">
            {{ allChecked ? '取消选中' : '全选' }} {{ filtered.length }} 项
          </button>
        </div>
        <div v-if="filtered.length" class="ops-transfer-items">
          <label v-for="item in filtered" :key="key(item)">
            <input v-model="selected" type="checkbox" :value="key(item)" />
            <span><strong><SearchHit :text="sourceNames[item.type]" :query="search" /> · <SearchHit :text="item.title" :query="search" /></strong><small><SearchHit :text="item.device" :query="search" /> · {{ item.status }}</small></span>
          </label>
        </div>
        <p v-else-if="choices.length" class="ops-muted">无匹配事项</p>
      </fieldset>
      <p v-if="validation || error" class="ops-full ops-error" role="alert">{{ validation || error }}</p>
      <div class="ops-form-actions ops-full">
        <button type="button" class="ops-button" @click="dismissDialog">取消</button>
        <button type="submit" class="ops-button ops-primary">保存交班</button>
      </div>
    </form>
  </OpsDialog>
</template>
