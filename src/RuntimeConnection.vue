<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { AlertTriangle, ArrowRight, History } from 'lucide-vue-next'
import { routeHref } from './navigation'
import { canOpen } from './permissions'
import { fault, latency, stamp, statusLabels, type Check, type Snapshot, type Status } from './projectRuntime'
import RuntimeObservations from './RuntimeObservations.vue'

const props = defineProps<{ item: Check; data: Snapshot }>()
defineEmits<{ history: [] }>()
const info = computed(() => props.item.inspection)
const coverageTitle = '历史统计覆盖'
const replicaFields = ['待同步时段','最近同步','副本心跳','副本核对']
const queryFields = ['历史查询策略','最近查询库','查询核对','查询时间']
const replicaStates = new Map<string, Status>([
  ['未启用','disabled'], ['初始化','unknown'], ['追平中','unknown'], ['已同步','ok'],
  ['连接异常','error'], ['心跳超时','error'], ['待复核','warning'],
])
const queryStates = new Map<string, Status>([
  ['一致','ok'], ['尚未核对','disabled'],
  ['副本不可用','warning'], ['副本滞后','warning'], ['查询繁忙','warning'], ['查询超时','warning'],
  ['结果不符','error'], ['归属不符','error'], ['配置异常','error'],
])
const storage = computed(() => {
  if (props.item.id !== 'database' || !info.value) return
  const { facts, tables } = info.value
  const coverage = tables.some(t => t.title === coverageTitle)
  const values = new Map(facts.map(f => [f.label, f.value]))
  const replica = values.get('历史副本')
  const policy = values.get('历史查询策略')
  if (!coverage && !replica && !policy) return
  const state = replicaStates.get(replica ?? '') ?? 'unknown'
  const check = policy ? queryStates.get(values.get('查询核对') ?? '') : undefined
  const issues = [state, check]
  return {
    coverage, replica, state, check,
    alert: issues.includes('error') ? 'error' : issues.includes('warning') ? 'warning' : undefined,
    metrics: replica === '未启用' ? [] : facts.filter(f => replicaFields.includes(f.label)),
    query: policy ? facts.filter(f => queryFields.includes(f.label) &&
      !(f.label === '查询核对' && f.value === '本机查询' && policy === f.value)) : [],
  }
})
const facts = computed(() => {
  const { metrics, latencyMs, lastSeenAt, since, id } = props.item
  const values = new Map([...metrics, ...(info.value?.facts ?? [])].map(m => [m.label, m.value]))
  if (storage.value) {
    values.delete('历史副本')
    for (const label of replicaFields) values.delete(label)
    for (const label of queryFields) values.delete(label)
  }
  if (id === 'gateway') {
    if (values.has('采集来源')) values.delete('来源')
    if (values.has('失联阈值')) values.delete('超时阈值')
  }
  if (latencyMs != null && !values.has('发送至接收') && !values.has('主查询耗时') && !values.has('最近耗时')) values.set('检测耗时', latency(latencyMs))
  if (id === 'api') values.set('启动时间', stamp(props.data.startedAt))
  if (lastSeenAt && !values.has('最近签收')) values.set('最近观测', stamp(lastSeenAt))
  values.set('当前状态起始', stamp(since))
  if (id === 'gateway' || (id === 'database' && values.has('本机备份'))) {
    const priority = id === 'gateway'
      ? ['网关编号','采集来源','推送周期','现场链路','最近签收','发送至接收']
      : ['逻辑容量','已用空间','日志模式','主查询耗时','本机备份','最近备份状态']
    return [...priority.filter(k => values.has(k)).map(k => [k,values.get(k)!]), ...[...values].filter(([k]) => !priority.includes(k))]
  }
  return [...values]
})
const limit = computed(() => facts.value.length > 12 ? 6 : facts.value.length)
const groups = computed(() => {
  const rest = facts.value.slice(limit.value)
  const cache = props.item.id === 'gateway' ? rest.filter(([key]) => /缓存|积压|补传|重试|超期/.test(key)) : []
  return [
    { title:props.item.id === 'gateway' ? '收发统计' : '详细参数', entries:rest.filter(entry => !cache.includes(entry)) },
    { title:'缓存与补传', entries:cache },
  ].filter(group => group.entries.length)
})
const chosen = ref(props.item.id === 'database' ? '本机备份' : '')
const panel = ref<HTMLElement>()
function backupState(value: string) {
  if (value === '已完整校验') return 'ok'
  if (value === '创建快检') return 'unknown'
  return 'warning'
}
async function showBackups() {
  chosen.value = '本机备份'
  await nextTick()
  const target = panel.value?.querySelector<HTMLElement>('.backup-table .scroll') ?? panel.value
  target?.focus({ preventScroll:true })
  target?.scrollIntoView({ block:'nearest' })
}
defineExpose({ showBackups })
const tables = computed(() => {
  const tables = info.value?.tables ?? []
  // The server omits empty inventories. Query policy and replica health are independent.
  return storage.value && !storage.value.coverage ? [...tables, { title:coverageTitle, columns:[], rows:[] }] : tables
})
const category = (title: string) => storage.value && title === coverageTitle ? '历史存储' : title
const sections = computed(() => [...groups.value, ...tables.value].map(g => category(g.title)))
const section = computed(() => sections.value.includes(chosen.value) ? chosen.value : sections.value[0])
const lastIssue = computed(() => props.data.events.find(c => c.component === props.item.id && fault(c.status)))
</script>

<template>
  <section ref="panel" tabindex="-1" id="runtime-detail" aria-labelledby="runtime-component" class="detail">
    <header>
      <h3 id="runtime-component">{{ item.name }}</h3>
      <strong :data-state="item.status">{{ statusLabels[item.status] }}</strong>
      <a v-if="item.id === 'gateway' && item.status !== 'disabled'" :href="routeHref('settings',{ tab:'edge' })">现场采集</a>
      <button type="button" @click="$emit('history')"><History :size="16"/>查看运行记录</button>
    </header>
    <p class="diagnosis" :class="{ alarm:fault(item.status) }">
      <b>{{ item.summary }}</b><span>{{ item.detail }}</span>
    </p>
    <div v-if="info" class="route">
      <ol aria-label="连接路径">
        <li v-for="(step,i) in info.route" :key="i">
          <ArrowRight v-if="i" :size="16" aria-hidden="true"/>{{ step }}
        </li>
      </ol>
      <span>{{ info.direction }}</span><span>{{ info.protocol }}</span>
    </div>
    <dl class="facts">
      <div v-for="[label,value] of facts.slice(0,limit)" :key="label" :class="{ wide:String(value).length > 28 }">
        <dt>{{ label }}</dt>
        <dd :data-state="label === '最近备份状态' ? backupState(value) : value === '登记异常' ? 'warning' : undefined">{{ value }}</dd>
      </div>
    </dl>
    <p v-if="lastIssue" class="incident">
      <b :data-state="lastIssue.status">最近{{ statusLabels[lastIssue.status] }}</b>
      <time>{{ stamp(lastIssue.time) }}</time>{{ lastIssue.summary }}
    </p>
    <RuntimeObservations :item="item" :interval="data.intervalMs" />
    <div v-if="sections.length > 1" class="sections" role="group" aria-label="明细分类">
      <button v-for="title in sections" :key="title" type="button" :aria-pressed="section === title" @click="chosen = title">
        {{ title }}
        <AlertTriangle v-if="title === '历史存储' && storage?.alert" :size="15" :data-state="storage.alert" aria-hidden="true"/>
      </button>
    </div>
    <dl v-for="group in groups" :key="group.title" class="facts" v-show="section === group.title">
      <div v-for="[label,value] of group.entries" :key="label" :class="{ wide:String(value).length > 28 }">
        <dt>{{ label }}</dt><dd>{{ value }}</dd>
      </div>
    </dl>
    <section v-for="table in tables" :key="table.title" v-show="section === category(table.title)"
      class="inventory" :class="{ 'backup-table': table.title === '本机备份', storage:table.title === coverageTitle }">
      <template v-if="storage && table.title === coverageTitle">
        <div class="storage-head">
          <span>本机业务库 <b>SQLite</b></span>
          <span v-if="storage.replica">MySQL 统计副本 <strong :data-state="storage.state">{{ storage.replica }}</strong></span>
          <a v-if="canOpen('history')" :href="routeHref('history',{ view:'statistics' })">历史统计<ArrowRight :size="15" aria-hidden="true"/></a>
        </div>
        <dl v-if="storage.query.length" class="facts" aria-label="历史查询">
          <div v-for="{label,value} of storage.query" :key="label">
            <dt>{{ label }}</dt><dd :data-state="label === '查询核对' ? storage.check : undefined">{{ value }}</dd>
          </div>
        </dl>
        <dl v-if="storage.metrics.length" class="facts" aria-label="副本同步">
          <div v-for="{label,value} of storage.metrics" :key="label" :class="{ wide:String(value).length > 28 }">
            <dt>{{ label }}</dt><dd>{{ value }}</dd>
          </div>
        </dl>
        <h4>本机统计时段 <small>北京时间</small></h4>
        <p v-if="!table.rows.length" class="empty">暂无统计时段</p>
      </template>
      <h4 v-else-if="sections.length === 1">{{ table.title }}</h4>
      <div v-if="table.rows.length" class="scroll" tabindex="0" role="region" :aria-label="table.title">
        <table>
          <thead><tr><th v-for="(col,i) in table.columns" scope="col" :key="i">{{ col }}</th></tr></thead>
          <tbody><tr v-for="(row,i) in table.rows" :key="i">
            <td v-for="(cell,j) in row" :key="j" :data-label="table.columns[j]">
              <strong v-if="table.title === '本机备份' && table.columns[j] === '文件状态'" :data-state="backupState(cell)">{{ cell }}</strong>
              <template v-else>{{ cell }}</template>
            </td>
          </tr></tbody>
        </table>
      </div>
    </section>
  </section>
</template>

<style scoped>
.detail { container:detail / inline-size; min-width:0; overflow-wrap:anywhere }
h3,h4,dl,dd,p,ol { margin:0 }
header,.diagnosis,.route,ol,li,.incident { display:flex; flex-wrap:wrap; gap:4px 12px; align-items:center }
header { padding:8px var(--pad) }
h3 { font-size:18px; font-weight:650 }
header strong { margin-right:auto }
a,header button { color:var(--theme-link) }
a:hover { text-decoration:underline }
.diagnosis { padding:0 var(--pad) 8px }
.diagnosis span,dt,.route span,.incident time { color:var(--theme-text-muted); font-size:13px }
.alarm { padding-block:8px; background:var(--theme-warning-soft) }
.alarm b { color:var(--theme-warning) }
.route { padding:8px var(--pad); background:var(--stripe) }
ol { list-style:none; padding:0; gap:4px 8px; margin-right:auto }
li { font-weight:550; flex-wrap:nowrap; gap:8px }
li svg { flex:none; color:var(--theme-text-subtle) }
.route span+span { padding-left:12px; border-left:1px solid var(--theme-input-border) }
.facts { padding:16px var(--pad); display:grid; grid-template-columns:repeat(auto-fit,minmax(min(156px,100%),1fr)); gap:12px 16px }
.wide { grid-column:1/-1 }
dd { font-weight:550 }
.observations,.incident,.inventory { border-top:1px solid var(--business-rule); padding:8px var(--pad) 12px }
.sections { display:flex; flex-wrap:wrap; align-items:center; gap:4px 16px; padding:4px var(--pad); border-block:1px solid var(--business-rule) }
.sections button { padding:0; font-size:13px; color:var(--theme-text-muted); border:0; border-radius:0 }
.sections button[aria-pressed=true] { color:var(--theme-link); box-shadow:0 2px var(--theme-link); font-weight:600 }
.sections ~ .inventory { border:0 }
h4 { font-size:14px; margin-bottom:8px }
.scroll { overflow:auto; max-height:238px; scrollbar-width:thin }
table { width:100%; border-spacing:0; text-align:left; white-space:nowrap; font-size:13px }
th,td { padding:6px 8px; border-bottom:1px solid var(--business-rule) }
th { position:sticky; top:0; color:var(--theme-text-muted); background:var(--theme-surface-muted); font-weight:500 }
tr:hover td { background:var(--stripe) }
.backup-table strong { font-weight:550 }
.storage-head,.storage-head span,.storage-head a { display:flex; align-items:center; gap:8px }
.storage-head { flex-wrap:wrap; gap:4px 24px; color:var(--theme-text-muted); font-size:13px }
.storage-head b,.storage-head strong { font-size:14px; font-weight:600; color:var(--theme-text) }
.storage-head a { gap:4px; margin-left:auto; min-height:32px }
.storage .facts { padding:8px 0 4px; font-size:13px }
.storage .facts + .facts { border-top:1px solid var(--business-rule); margin-top:4px }
.storage h4 { margin-top:12px; font-weight:600 }
.storage small { margin-left:4px; color:var(--theme-text-muted); font-size:12px; font-weight:400 }
.storage table { white-space:normal }
@container detail (min-width:601px) {
  .storage td:first-child { max-width:14em }
  .storage td:nth-child(n+3) { min-width:11em }
}
@container detail (max-width:710px) {
  .storage .facts:has(> :nth-child(4)) { grid-template-columns:repeat(2,minmax(0,1fr)) }
}
@container detail (max-width:405px) {
  .storage-head { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:4px 8px }
  .storage-head span { grid-column:1 }
  .storage-head a { grid-column:2; grid-row:1 / span 2; min-height:40px }
}
@container detail (min-width:601px) and (max-width:735px) {
  .backup-table td:first-child,.backup-table td:last-child { white-space:normal; min-width:84px; overflow-wrap:normal }
  .backup-table :is(th,td) { padding-inline:5px }
}
@container detail (max-width:510px) {
  .facts { grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px }
  .route ol { width:100%; margin:0 }
  header { gap:4px 8px }
  header button { padding:0 4px; border:0 }
  .diagnosis { display:grid }
  .route span+span { border:0; padding:0 }
}
</style>
