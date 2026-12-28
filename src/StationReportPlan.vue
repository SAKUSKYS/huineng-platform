<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { siteDateTime } from './energyCalendar'
import { origin, reportError, ReportRequestError, request, type Catalogue, type Plan } from './stationReports'
import OpsDialog from './OpsDialog.vue'

const props = defineProps<{ catalogue: Catalogue; point?: string }>()
const emit = defineEmits<{ close: []; reload: []; saved: [plan: Plan] }>()
const initial = props.catalogue.schedule
const pointId = ref(initial.enabled || initial.revision > 0 ? initial.pointId : props.point || initial.pointId)
const time = ref(initial.time)
const enabled = ref(initial.enabled)
const pending = ref(false)
const stale = ref(false)
const error = ref('')
const changed = computed(() => enabled.value !== initial.enabled || pointId.value !== initial.pointId || time.value !== initial.time)
const valid = computed(() => props.catalogue.points.some(p => p.id === pointId.value) && /^([01]\d|2[0-3]):[0-5]\d$/.test(time.value))
const controller = new AbortController()
onBeforeUnmount(() => controller.abort())

async function save() {
  if (pending.value || stale.value || !props.catalogue.canManage || !changed.value || !valid.value) return
  pending.value = true
  error.value = ''
  try {
    const body = { pointId: pointId.value, enabled: enabled.value, time: time.value, revision: initial.revision }
    const { schedule } = await request<{ schedule: Plan }>('', controller.signal, 'PUT', body)
    if (!controller.signal.aborted) emit('saved', schedule)
  } catch (e) {
    if (controller.signal.aborted) return
    error.value = reportError(e)
    stale.value = e instanceof ReportRequestError && [401, 403, 404, 409].includes(e.status)
  } finally { pending.value = false }
}
</script>

<template>
  <OpsDialog title="归档计划" :subtitle="[catalogue.stationName, origin(catalogue), '站点服务执行'].filter(Boolean).join(' · ')"
    :busy="pending" v-slot="{ close: dismissDialog }" @close="emit('close')">
    <form class="plan-editor" @submit.prevent="save">
      <label class="ops-field">功率测点
        <select v-model="pointId" required :disabled="pending || stale" aria-label="计划功率测点">
          <option v-for="item in catalogue.points" :key="item.id" :value="item.id">{{ item.name }} · {{ item.id }}</option>
        </select>
      </label>
      <label class="ops-field">生成时间（北京）<input required type="time" v-model="time" :disabled="pending || stale" /></label>
      <label class="switch"><input type="checkbox" v-model="enabled" :disabled="pending || stale" /> 每天归档前一日数据</label>
      <div class="notice">
        <strong v-if="!changed && initial.nextRunAt">下次执行 {{ siteDateTime(initial.nextRunAt) }}（北京时间）</strong>
        <strong v-else-if="enabled && valid">从下一次 {{ time }} 开始，归档前一日 00:00 至 24:00 的记录。</strong>
        <strong v-else-if="!enabled">{{ initial.enabled ? '保存后停止定时归档，已有日报继续保留。' : '当前不自动生成日报。' }}</strong>
        <p>本站仅保留一条计划。关闭浏览器后仍由站点服务执行，重启时最多追补最近六个完整自然日内已到期的日报。</p>
      </div>
      <p v-if="error" role="alert">{{ error }}</p>
      <div class="controls">
        <span role="status">{{ pending ? '正在提交计划' : changed ? '有未保存的更改' : '当前版本 ' + initial.revision }}</span>
        <button type="button" class="ops-button" @click="dismissDialog" :disabled="pending">取消</button>
        <button v-if="stale" type="button" class="ops-button ops-primary" @click="emit('reload')">放弃修改并刷新</button>
        <button v-else type="submit" class="ops-button ops-primary" :disabled="pending || !changed || !valid">{{ pending ? '提交中…' : '保存计划' }}</button>
      </div>
    </form>
  </OpsDialog>
</template>

<style scoped>
.plan-editor { display:grid;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr);gap:16px;font-size:13px }
.plan-editor > :not(.ops-field) { grid-column:1/-1 }
.switch,.controls { display:flex;align-items:center;flex-wrap:wrap;gap:8px }
.controls span { margin-right:auto;color:var(--theme-text-muted) }
.notice { padding:12px 16px;background:var(--theme-surface-muted);line-height:1.65 }
.notice p { margin:4px 0 0;color:var(--theme-text-muted) }
.plan-editor [role=alert] { color:var(--theme-danger);margin:0 }
@media(max-width:560px) { .plan-editor {grid-template-columns:minmax(0,1fr)} }
</style>
