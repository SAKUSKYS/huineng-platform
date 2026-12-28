<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import { computed, ref, watch } from 'vue'
import OpsDialog from './OpsDialog.vue'
import { historyOptions, widgetLabels, widthLabels, type DashboardWidget } from './dashboardWidgets'
import type { Point } from './model'

const props = defineProps<{ initial: DashboardWidget; points: Point[]; existing: boolean; canReadHistory: boolean }>()
const emit = defineEmits<{ close: []; save: [value: DashboardWidget] }>()
const form = ref({ ...props.initial, points: [...props.initial.points] })
const search = ref('')
const error = ref('')
const selectedPoint = computed({
  get: () => form.value.points[0] ?? '',
  set: id => { form.value.points = id ? [id] : [] },
})
const pointNames = computed(() => new Map(props.points.map(point => [point.id, point])))
const selectedUnit = computed(() => pointNames.value.get(selectedPoint.value)?.unit)
const candidatePoints = computed(() => {
  const keyword = search.value.trim().toLowerCase()
  return props.points.filter(point => `${point.device} ${point.name} ${point.id}`.toLowerCase().includes(keyword))
})
const missingPoints = computed(() => form.value.points.filter(id => !pointNames.value.has(id)))

watch(() => form.value.kind, kind => {
  if (kind === 'history' && form.value.width === 'compact') form.value.width = 'wide'
  if (kind !== 'ranking') form.value.points = form.value.points.slice(0, 1)
})

function submit() {
  const { kind, points, min, max } = form.value
  const selected = points.map(id => pointNames.value.get(id))
  if (kind === 'ranking' && (points.length < 2 || points.length > 8 || selected.some(point => !point || point.unit !== selectedUnit.value))) {
    error.value = '请选择 2 至 8 个单位相同的测点。'
    return
  }
  if (!points.length) {
    error.value = '请选择测点。'
    return
  }
  if (kind === 'gauge' && (!Number.isFinite(min) || !Number.isFinite(max) || max <= min)) {
    error.value = '量程上限必须大于下限。'
    return
  }
  emit('save', { ...form.value, title: form.value.title.trim() })
}
</script>

<template>
  <OpsDialog :title="existing ? '编辑看板组件' : '添加看板组件'" v-slot="{ close: dismissDialog }" @close="emit('close')">
    <form class="ops-form dashboard-widget-form" @submit.prevent="submit">
      <label class="ops-field">组件类型<select v-model="form.kind" aria-label="组件类型">
        <option v-for="(text, kind) in widgetLabels" :key="kind" :value="kind" :disabled="kind === 'history' && !canReadHistory">{{ text }}</option>
      </select></label>
      <label class="ops-field">组件宽度<select v-model="form.width" aria-label="组件宽度">
        <option v-for="(text, width) in widthLabels" :key="width" :value="width">{{ text }}</option>
      </select></label>
      <label class="ops-field ops-full">组件标题<input v-model="form.title" maxlength="80" placeholder="留空时使用测点名称" /></label>

      <div v-if="form.kind === 'ranking'" class="ops-full dashboard-ranking-choice">
        <label class="ops-field">搜索排行测点<input v-model="search" type="search" /></label>
        <fieldset class="dashboard-ranking-points"><legend>排行测点（{{ form.points.length }} / 8）</legend>
          <label v-for="point in candidatePoints" :key="point.id">
            <input v-model="form.points" :value="point.id" type="checkbox" :disabled="!form.points.includes(point.id) && ((form.points.length > 0 && selectedUnit !== point.unit) || form.points.length >= 8)" />
            <span><SearchHit :text="point.device" :query="search" /> · <SearchHit :text="point.name" :query="search" /> <small><SearchHit :text="point.id" :query="search" /></small></span>
          </label>
          <label v-for="id in missingPoints" :key="id"><input v-model="form.points" type="checkbox" :value="id" /><span>{{ id }} · 测点暂不可用</span></label>
        </fieldset>
        <p class="ops-muted">按实时读数由高到低排列，测点需使用同一单位。</p>
      </div>
      <label v-else class="ops-field ops-full">组件测点<select v-model="selectedPoint" required>
        <option value="">请选择测点</option><option v-for="id in missingPoints" :key="id" :value="id">{{ id }} · 测点暂不可用</option>
        <option v-for="point in points" :key="point.id" :value="point.id">{{ point.device }} · {{ point.name }}（{{ point.id }}）</option>
      </select></label>

      <template v-if="form.kind === 'gauge'">
        <label class="ops-field">量程下限<input v-model.number="form.min" type="number" step="any" required /></label>
        <label class="ops-field">量程上限<input v-model.number="form.max" type="number" step="any" required /></label>
      </template>
      <label v-else-if="form.kind === 'history'" class="ops-field ops-full">趋势时间范围<select v-model.number="form.hours">
        <option v-for="hours in historyOptions" :key="hours" :value="hours">近 {{ hours }} 小时</option>
      </select></label>
      <p v-if="error" class="ops-error ops-full" role="alert">{{ error }}</p>
      <div class="ops-form-actions ops-full"><button class="ops-button" type="button" @click="dismissDialog">取消</button><button class="ops-button ops-primary" type="submit">保存组件</button></div>
    </form>
  </OpsDialog>
</template>

<style scoped>
.dashboard-widget-form :is(input, select), .dashboard-ranking-choice { min-width: 0; }
.dashboard-ranking-points { display: grid; max-height: 180px; gap: 8px; margin: 8px 0; padding: 8px; border: 1px solid var(--ops-line); overflow: auto; }
.dashboard-ranking-points label { display: flex; align-items: center; gap: 8px; }
.dashboard-ranking-points small { color: var(--ops-muted); font-size: 12px; }
.dashboard-ranking-points input:disabled + span { color: var(--ops-muted); }
</style>
