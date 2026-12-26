<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { ArrowRight, ChevronLeft, ChevronRight, Download } from 'lucide-vue-next'
import { downloadReportCsv } from './energy'
import { duration, fault, latency, stamp, statusLabels, type Snapshot, type Status } from './projectRuntime'

const props = defineProps<{ data: Snapshot }>()
const records = ref<HTMLElement>()
const target = ref('')
const filter = ref('')
const sampling = ref(false)
const choices = computed(() => {
  const names = new Map(props.data.components.map(c => [c.id, c.name]))
  for (const e of props.data.events) if (!names.has(e.component)) names.set(e.component, e.name)
  return names
})
function matches(state: Status, previous?: Status | null) {
  if (filter.value === 'issues') return fault(state)
  if (filter.value === 'recovery') return !!previous && fault(previous) && state === 'ok'
  return !filter.value || state === filter.value
}
const changes = computed(() => props.data.events.filter(item =>
  (!target.value || item.component === target.value) && matches(item.status, item.previous)))
const samples = computed(() => props.data.timeline.slice().reverse().flatMap(item => {
  const entries = Object.entries(item.states).filter(([id, state]) =>
    (!target.value || target.value === id) && matches(state))
  if (!entries.length) return []
  const groups = new Map<Status, string[]>()
  for (const [id, state] of entries) {
    if (!groups.has(state)) groups.set(state, [])
    groups.get(state)!.push(choices.value.get(id) || id)
  }
  return [{ ...item, groups: [...groups] }]
}))
const total = computed(() => sampling.value ? samples.value.length : changes.value.length)
const size = 10
const page = ref(1)
const pages = computed(() => Math.max(1, Math.ceil(total.value / size)))
const start = computed(() => (page.value - 1) * size)
watch([target, filter, sampling], () => { page.value = 1 })
watch(pages, n => { page.value = Math.min(page.value, n) })
function open(id: string) {
  target.value = id
  filter.value = ''
  sampling.value = !props.data.events.some(item => item.component === id)
  page.value = 1
  nextTick(() => {
    records.value?.focus({ preventScroll: true })
    records.value?.scrollIntoView({ block: 'start' })
  })
}
defineExpose({ open })
function download() {
  const { project } = props.data
  const rows = sampling.value
    ? samples.value.flatMap(s => s.groups.map(([state, names]) =>
      [project.name, project.instanceId, stamp(s.time), statusLabels[state], names.join('、'), s.apiMs, s.dbMs]))
    : changes.value.map(c => [project.name, project.instanceId, stamp(c.time), c.name,
      c.previous ? statusLabels[c.previous] : '首次检测', statusLabels[c.status], c.durationMs, c.summary])
  const header = sampling.value ? ['采样起点', '区间最差状态', '组件', 'API 峰值 (ms)', 'SQLite 峰值 (ms)'] :
    ['发生时间', '组件', '原状态', '新状态', '原状态持续 (ms)', '诊断摘要']
  downloadReportCsv([['项目', '实例', ...header], ...rows], `${project.id}-${sampling.value ? '采样记录' : '状态变更'}-${stamp(props.data.serverTime).slice(0, 10)}.csv`)
}
</script>

<template>
  <section class="business-surface records" ref="records" tabindex="-1" aria-label="运行记录">
    <div class="tools">
      <div class="modes">
        <button :aria-pressed="!sampling" @click="sampling = false">状态变更</button>
        <button :aria-pressed="sampling" @click="sampling = true; if (filter === 'recovery') filter = ''">采样记录</button>
      </div>
      <select aria-label="记录组件" v-model="target">
        <option value="">全部组件</option>
        <option v-for="[id,name] in choices" :key="id" :value="id">{{ name }}</option>
      </select>
      <select aria-label="记录状态" v-model="filter">
        <option value="">全部状态</option>
        <option value="issues">告警及异常</option>
        <option v-if="!sampling" value="recovery">异常恢复</option>
        <option v-for="(label, id) of statusLabels" :key="id" :value="id">{{ label }}</option>
      </select>
      <button :disabled="!total" @click="download"><Download :size="16" />导出 CSV</button>
    </div>
    <div class="pages">
      <span>{{ sampling ? '近 24 小时 · 每 5 分钟最差状态' : '近 30 天 · 最近 200 条' }}</span>
      <span>{{ total }} 条</span>
      <template v-if="pages > 1">
        <button aria-label="上一页" :disabled="page === 1" @click="page--"><ChevronLeft :size="16"/></button>
        {{ page }} / {{ pages }}
        <button aria-label="下一页" :disabled="page === pages" @click="page++"><ChevronRight :size="16"/></button>
      </template>
    </div>
    <p class="empty" v-if="!total">{{ data.storageOk ? '暂无符合条件的记录' : '运行记录暂不可用' }}</p>
    <template v-else-if="!sampling">
      <div class="line labels"><span>发生时间</span><span>组件</span><span>状态变化</span><span>原状态持续</span><span>诊断摘要</span></div>
      <div class="line" v-for="item of changes.slice(start,start+size)" :key="item.id">
        <time>{{ stamp(item.time) }}</time>
        <strong>{{ item.name }}</strong>
        <span class="change">{{ item.previous ? statusLabels[item.previous] : '首次检测' }}
          <ArrowRight :size="16" aria-label="变为" />
          <b :data-state="item.status">{{ statusLabels[item.status] }}</b>
        </span>
        <span class="previous"><span>原状态持续 </span>{{ duration(item.durationMs) }}</span>
        <span class="summary">{{ item.summary }}</span>
      </div>
    </template>
    <template v-else>
      <div class="line sample labels"><span>采样起点</span><span>组件状态</span><span>API 峰值</span><span>SQLite 峰值</span></div>
      <div class="line sample" v-for="item of samples.slice(start,start+size)" :key="item.time">
        <time>{{ stamp(item.time) }}</time>
        <div class="summary">
          <div v-for="[state, names] of item.groups" :key="state" class="group">
            <b :data-state="state">{{ statusLabels[state] }}</b>{{ names.join('、') }}
          </div>
        </div>
        <span class="peak"><span>API 峰值 </span>{{ latency(item.apiMs) }}</span>
        <span class="peak"><span>SQLite 峰值 </span>{{ latency(item.dbMs) }}</span>
      </div>
    </template>
  </section>
</template>

<style scoped>
.records { scroll-margin-top:8px }
.records:focus { outline:none }
.tools,.modes,.pages,.change { display:flex; align-items:center; gap:8px }
.tools,.pages { flex-wrap:wrap; padding:8px var(--pad) }
.tools { border-bottom:1px solid var(--business-rule) }
.tools :deep(.select-enhancer-trigger:first-of-type) { width:10em }
.modes { margin-right:auto; gap:16px }
.modes button { border:0; border-radius:0; padding:0; color:var(--theme-text-muted); font-size:16px; font-weight:600 }
.modes button[aria-pressed=true] { color:var(--theme-link); box-shadow:0 2px var(--theme-link) }
.pages,.labels,.change,time { color:var(--theme-text-muted) }
.pages { min-height:48px }
.pages span:first-child { margin-right:auto }
.pages button { width:32px; min-height:32px; padding:0 }
.line { display:grid; align-items:center; gap:8px 16px; padding:12px var(--pad); border-top:1px solid var(--business-rule); grid-template-columns:158px minmax(104px,1fr) 145px 110px minmax(160px,2.5fr); overflow-wrap:anywhere }
.line.sample { grid-template-columns:158px minmax(160px,1fr) 110px 110px }
.line.labels { background:var(--stripe); padding-block:8px }
.line:not(.labels):hover { background:var(--stripe) }
.group { display:flex; gap:8px }
.group b { flex:none; min-width:3em }
.previous span,.peak span { display:none }
@container runtime (max-width:815px) {
  .line,.line.sample { grid-template-columns:1fr 1fr }
  .summary { grid-column:1/-1 }
  .previous span,.peak span { display:inline; color:var(--theme-text-muted) }
  .line.labels { display:none }
  .modes { width:100% }
}
@container runtime (max-width:510px) {
  .line { display:flex; flex-wrap:wrap; justify-content:space-between }
  .line.sample:not(.labels) { display:flex }
  .line .summary { width:100% }
  .tools > :is(select,button) { flex:auto; min-width:0; padding-inline:4px }
  .tools :deep(.select-enhancer-trigger) { flex:auto }
  .tools :deep(.select-enhancer-trigger:first-of-type) { width:9em }
}
</style>
