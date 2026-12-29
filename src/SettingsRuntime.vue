<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Activity, AlertTriangle, Database, Plug, RefreshCw, Server } from 'lucide-vue-next'
import { updateRouteQuery } from './navigation'
import { revealInList } from './revealInList'
import RuntimeConnection from './RuntimeConnection.vue'
import RuntimeRecords from './RuntimeRecords.vue'
import RuntimeStrip from './RuntimeStrip.vue'
import { bucket, clock, duration, fault, latency, stamp, statusLabels, useRuntime } from './projectRuntime'

const props = defineProps<{ component: string | null }>()
const detail = ref<InstanceType<typeof RuntimeConnection>>()
const { snapshot: data, error, loading, refresh } = useRuntime()
const records = ref<InstanceType<typeof RuntimeRecords>>()
const selected = ref('')
const hours = ref(1)
const group = ref('')
const state = ref('')
const icons = { service: Server, database: Database, connection: Plug }
const groups = { service: '后台服务', database: '数据库', connection: '外部连接' }
const key = computed(() => JSON.stringify([data.value?.project.id, data.value?.project.instanceId]))
watch(key, () => {
  selected.value = props.component || ''
  group.value = state.value = ''
}, { immediate:true })
watch(() => props.component, id => {
  if (id === selected.value || (!id && selected.value === 'gateway')) return
  selected.value = id || ''
  group.value = state.value = ''
})
function select(id: string) {
  selected.value = id
  updateRouteQuery({ component: id === 'gateway' ? null : id })
}
async function openBackups() {
  group.value = state.value = ''
  select('database')
  await nextTick()
  detail.value?.showBackups()
}
const checks = computed(() => data.value?.components ?? [])
const filtered = computed(() => checks.value.filter(c =>
  (!group.value || group.value === c.group) && (state.value === 'issues' ? fault(c.status) : !state.value || c.status === state.value))
  .sort((a,b) => Number(b.group === 'connection') - Number(a.group === 'connection')))
const active = computed(() => filtered.value.find(c => c.id === selected.value) ??
  filtered.value.find(c => c.id === 'gateway') ?? filtered.value[0])
const list = ref<HTMLElement>()
const alignList = () => revealInList(list.value, '.check.selected')
watch(() => active.value?.id, alignList, { flush: 'post' })
let horizontal = false
function checkLayout() {
  const next = !!list.value && getComputedStyle(list.value).display === 'flex'
  if (next !== horizontal) {
    horizontal = next
    alignList()
  }
}
watch(list, checkLayout, { flush: 'post' })
onMounted(() => window.addEventListener('resize', checkLayout))
onBeforeUnmount(() => window.removeEventListener('resize', checkLayout))
const stale = computed(() => data.value?.checkedAt && data.value.serverTime - data.value.checkedAt > 3 * data.value.intervalMs)
const overall = computed(() => {
  if (!data.value) return
  if (error.value || stale.value) return { status: 'warning', text: '上次快照' }
  if (!data.value.checkedAt || !checks.value.length) return { status: 'unknown', text: '等待采样' }
  const issues = checks.value.filter(c => fault(c.status))
  const unknown = checks.value.filter(c => c.status === 'unknown').length
  if (!data.value.storageOk) return { status: 'error', text: '记录异常' }
  if (issues.length) return { status: issues.some(c => c.status === 'error') ? 'error' : 'warning', text: `${issues.length} 项需处理` }
  if (unknown) return { status: 'unknown', text: `${unknown} 项待确认` }
  return { status: 'ok', text: '运行正常' }
})
const connections = computed(() => checks.value.filter(c => c.group === 'connection' && c.status !== 'disabled'))
const api = computed(() => checks.value.find(c => c.id === 'api'))
const db = computed(() => checks.value.find(c => c.group === 'database'))
const backup = computed(() => {
  const facts = db.value?.inspection?.facts
  const date = facts?.find(f => f.label === '本机备份')?.value
  if (!date) return
  const status = facts?.find(f => f.label === '最近备份状态')?.value
  const issue = date === '登记异常' || (status && !['已完整校验', '创建快检'].includes(status))
  return { title: status ? date + ' · ' + status : date, issue }
})
const samples = computed(() => new Map(data.value?.timeline.map(row => [row.time, row])))
const count = computed(() => hours.value * 12)
const start = computed(() => Math.floor((data.value?.serverTime ?? 0) / bucket) * bucket - (count.value - 1) * bucket)
</script>

<template>
  <div class="runtime" aria-labelledby="runtime-title" role="region">
    <section class="business-surface">
      <header class="top">
        <h2 id="runtime-title">项目运行状态</h2>
        <strong v-if="overall" class="status" :data-state="overall.status" role="status">{{ overall.text }}</strong>
        <span v-if="data" class="project">{{ data.project.name }} · {{ data.project.version }}</span>
        <time v-if="data?.checkedAt" :title="stamp(data.checkedAt)">检查于 {{ stamp(data.checkedAt).slice(stale || error ? 5 : 11) }}</time>
        <button @click="refresh" :disabled="loading">
          <RefreshCw :size="16" />{{ loading ? '刷新中' : error ? '重试' : '刷新' }}
        </button>
      </header>
      <p role="alert" v-if="error || stale" class="problem">{{ error || '巡检超时' }}{{ data ? '，当前状态尚未确认' : '' }}</p>
      <p role="alert" v-if="data && !data.storageOk" class="problem">运行记录存储异常，历史数据可能不完整</p>
      <template v-if="data">
        <dl class="metrics">
          <div :title="'启动于 ' + stamp(data.startedAt)"><dt>服务运行时长</dt><dd>{{ duration(data.serverTime - data.startedAt) }}</dd></div>
          <div><dt>API 响应</dt><dd>{{ latency(api?.latencyMs) }}</dd></div>
          <div>
            <dt>SQLite 查询</dt>
            <dd>{{ latency(db?.latencyMs) }}
              <button v-if="backup" class="backup-link" :title="backup.title" :data-state="backup.issue ? 'warning' : undefined"
                type="button" aria-controls="runtime-detail" @click="openBackups">
                <AlertTriangle v-if="backup.issue" :size="15" aria-hidden="true"/>本机备份
              </button>
            </dd>
          </div>
          <div><dt>正常连接 / 已启用</dt><dd v-if="connections.length">{{ connections.filter(c => c.status === 'ok').length }} / {{ connections.length }}</dd><dd v-else>未启用</dd></div>
        </dl>
        <div class="filters">
          <select aria-label="组件分类" v-model="group">
            <option value="">全部组件</option>
            <option v-for="(label, id) in groups" :key="id" :value="id">{{ label }}</option>
          </select>
          <select aria-label="当前状态" v-model="state">
            <option value="">全部状态</option>
            <option value="issues">告警及异常</option>
            <option v-for="(label, id) of statusLabels" :key="id" :value="id">{{ label }}</option>
          </select>
          <div class="legend">
            <span v-for="(label, id) of statusLabels" :key="id" class="status" :data-state="id">{{ label }}</span>
            <span class="status">无采样</span>
          </div>
          <select aria-label="时间轴范围" v-model.number="hours">
            <option v-for="h of [1,6,24]" :value="h" :key="h">近 {{ h }} 小时</option>
          </select>
        </div>
        <div v-if="active" class="workspace">
          <div class="directory" role="group" aria-label="组件与状态时间轴">
            <div class="axis">
              <span>{{ stamp(start).slice(0,10) !== stamp(data.serverTime).slice(0,10) ? '昨日 ' : '' }}{{ clock(start) }}</span>
              <span>5 分钟最差状态</span><span>{{ clock(data.serverTime) }}</span>
            </div>
            <div class="list" ref="list">
              <div v-for="item of filtered" :key="item.id" class="check" :class="{ selected: active.id === item.id }">
                <button class="name" :aria-pressed="active.id === item.id" :aria-label="item.name + '详情'"
                  :title="item.summary" aria-controls="runtime-detail" @click="select(item.id)">
                  <component :is="icons[item.group]" :size="16"/>{{ item.name }}
                  <span :data-state="item.status">{{ statusLabels[item.status] }}</span>
                </button>
                <RuntimeStrip :item="item" :samples="samples" :count="count" :start="start" />
              </div>
            </div>
          </div>
          <RuntimeConnection ref="detail" :key="active.id" :item="active" :data="data" @history="records?.open(active.id)" />
        </div>
        <p v-else class="empty">{{ checks.length ? '暂无符合条件的组件' : '等待首次检查' }}</p>
      </template>
      <p v-else-if="loading" class="empty" role="status"><Activity :size="18" /> 正在读取运行状态…</p>
    </section>
    <RuntimeRecords v-if="data" ref="records" :key="key" :data="data" />
  </div>
</template>

<style scoped src="./settings-runtime.css"></style>
