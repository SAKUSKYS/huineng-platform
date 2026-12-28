<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { RefreshCw, Wifi, WifiOff } from 'lucide-vue-next'
import { apiFetch, session } from './session'
import { routeHref } from './navigation'
import { canOpen } from './permissions'
import { duration, stamp } from './projectRuntime'
import type { BackfillRange } from './useMonitoringFeed'
import EdgePointReview from './EdgePointReview.vue'
import { precise, validCounts, type PointCounts, type PointReview } from './edgePointReview'

type Status = {
  gatewayId: string; devices?: string[]; mode: 'simulation' | 'ingest' | 'unbound'; canSimulate: boolean
  serverTime: number; intervalMs: number; connected: boolean
  outbox: null | {
    enabled: boolean; paused: boolean; reportedAt?: number; pending: number; oldestAt: number | null; latestAt: number | null
    replayed: number; lastReplayAt: number | null; expired: number; bytes: number; healthy: boolean; error: string | null
  }
  backfill: {
    frames: number; lastReceivedAt: number | null; firstSampleAt: number | null; lastSampleAt: number | null
    ranges: (BackfillRange & { counts?: PointCounts })[]
    pointReview?: PointReview
    lastGapReview?: PointReview
  }
}
const snapshot = shallowRef<Status & { channels?: Status[] }>()
const selected = ref('')
const channels = computed(() => snapshot.value?.channels ?? [])
const data = computed(() => channels.value.find(c => c.gatewayId === selected.value) ?? channels.value[0] ?? snapshot.value)
const queue = computed(() => data.value?.outbox)
const paused = computed(() => queue.value?.paused)
const canSimulate = computed(() => data.value?.canSimulate === true && queue.value?.enabled)
const failure = ref('')
const changing = ref(false)
const longestFirst = ref(false)
const delay = (r: BackfillRange) => r.receivedAt - r.end
const records = computed(() => [...data.value?.backfill.ranges ?? []].sort((a,b) =>
  (longestFirst.value && delay(b) - delay(a)) || b.receivedAt - a.receivedAt))
const hasCounts = computed(() => records.value.some(r => r.counts != null))
const count = (n: number) => n.toLocaleString('zh-CN')
const historyHref = (point: string, at: number) => routeHref('history', { point, at })
const bytes = (n: number) => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KiB' : (n / 1048576).toFixed(1) + ' MiB'
function range(start: number | null, end: number | null) {
  const a = stamp(start), b = stamp(end)
  return a === b ? a : a + ' – ' + (a.slice(0, 10) === b.slice(0, 10) ? b.slice(11) : b)
}

let request: AbortController | undefined
let timer: number | undefined
let denied = false
async function refresh(action?: 'pause' | 'resume') {
  if (action) {
    if (!canSimulate.value || changing.value || failure.value) return
    request?.abort()
  } else if (document.hidden || request) return
  window.clearTimeout(timer)
  const controller = request = new AbortController()
  changing.value = !!action
  try {
    const headers = new Headers()
    if (session.value?.mode === 'demo') headers.set('X-Role', 'operator')
    if (action) headers.set('Content-Type', 'application/json')
    const response = await apiFetch('/api/edge-collection', {
      method: action ? 'POST' : 'GET', body: action && JSON.stringify({ action, gatewayId: channels.value.length ? data.value?.gatewayId : undefined }), headers, cache: 'no-store',
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
    })
    if (controller.signal.aborted) return
    denied = response.status === 401 || response.status === 403
    if (denied) {
      snapshot.value = undefined
      failure.value = '登录已失效或没有操作权限'
      return
    }
    if (!response.ok) throw new Error()
    const result: Status = await response.json()
    if (controller.signal.aborted) return
    if (!Number.isFinite(result?.serverTime) || !Array.isArray(result.backfill?.ranges) ||
        typeof result.connected !== 'boolean' || (result.outbox?.enabled && !Number.isFinite(result.outbox.pending))) throw new Error()
    snapshot.value = result
    failure.value = ''
  } catch {
    if (!controller.signal.aborted) failure.value = action ? '未能确认操作结果，正在核对上报状态' : '暂时无法读取现场采集状态'
  } finally {
    if (request === controller) {
      changing.value = false
      request = undefined
      if (!document.hidden && !denied) timer = window.setTimeout(() => refresh(), 2000)
    }
  }
}
function visibility() {
  if (document.hidden) window.clearTimeout(timer)
  else if (!denied) void refresh()
}
onMounted(() => {
  document.addEventListener('visibilitychange', visibility)
  visibility()
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', visibility)
  window.clearTimeout(timer)
  request?.abort()
  request = undefined
})
</script>

<template>
  <section class="edge business-surface" aria-labelledby="edge-title">
    <header>
      <h2 id="edge-title">现场采集</h2>
      <strong v-if="data" role="status" :class="failure || paused || !data.connected ? 'warning' : 'ok'">
        {{ failure ? '上次快照' : paused ? '上报已暂停' : data.connected ? '实时上报中' : '未收到实时上报' }}
      </strong>
      <label v-if="channels.length">采集网关
        <select data-native-select :value="data?.gatewayId" :disabled="changing" @change="selected = ($event.target as HTMLSelectElement).value">
          <option v-for="channel in channels" :key="channel.gatewayId" :value="channel.gatewayId">
            {{ channel.gatewayId }} · {{ channel.outbox?.paused ? '暂停' : channel.connected ? '在线' : '离线' }}
          </option>
        </select>
      </label>
      <span v-else-if="data?.gatewayId">{{ data.mode === 'simulation' ? '网关生成' : '设备上报' }} · {{ data.gatewayId }}</span>
      <a v-if="canSimulate && !channels.length && canOpen('devices')" :href="routeHref('settings',{tab:'point-table'})">采集模型与点表</a>
      <time v-if="data" :title="stamp(data.serverTime)">更新于 {{ stamp(data.serverTime).slice(11) }}</time>
      <button v-if="failure" type="button" @click="refresh()"><RefreshCw :size="16" />重试</button>
    </header>
    <p v-if="failure" class="problem" role="alert">{{ failure }}</p>
    <p v-else-if="!data" role="status">正在读取现场采集状态…</p>
    <template v-if="data">
      <div v-if="canSimulate" class="control" :class="{ paused }">
        <div id="edge-hint">
          <b>网关上报</b>
          <span>{{ paused ? '采集继续，恢复上报后自动补传。' : '暂停期间采集数据保存在本地。' }}</span>
        </div>
        <button type="button" aria-describedby="edge-hint" :disabled="!!failure || changing || (!paused && !queue?.healthy)"
          @click="refresh(paused ? 'resume' : 'pause')">
          <Wifi v-if="paused" :size="16" /><WifiOff v-else :size="16" />
          {{ changing ? '处理中…' : paused ? '恢复上报' : '暂停上报' }}
        </button>
      </div>
      <p v-if="data.mode === 'unbound'">本站尚未绑定采集网关</p>
      <p v-else-if="!queue" class="warning">{{ data.mode === 'ingest' ? '等待现场端上报队列状态' : '现场端状态暂不可用' }}</p>
      <p v-else-if="!queue.enabled">网关未启用离线缓存</p>
      <template v-else>
        <p v-if="queue.reportedAt" :class="{ warning: !data.connected || data.serverTime - queue.reportedAt >= 8000 }">
          {{ !data.connected || data.serverTime - queue.reportedAt >= 8000 ? '现场快照已过期' : '现场队列快照' }} · {{ stamp(queue.reportedAt) }}
        </p>
        <p v-if="!queue.healthy || queue.error" class="problem" role="alert">本地队列异常{{ queue.error ? ' · ' + queue.error : '' }}</p>
        <dl class="metrics">
          <div><dt>本地待补传</dt><dd>{{ count(queue.pending) }} <small>帧</small></dd></div>
          <div><dt>本地队列占用</dt><dd>{{ bytes(queue.bytes) }}</dd></div>
          <div><dt>网关已补传</dt><dd>{{ count(queue.replayed) }} <small>帧</small></dd></div>
          <div><dt>过期未补传</dt><dd :class="{ warning: queue.expired }">{{ count(queue.expired) }} <small>帧</small></dd></div>
        </dl>
        <dl class="times">
          <div><dt>待补传时段</dt><dd>{{ range(queue.oldestAt, queue.latestAt) }}</dd></div>
          <div><dt>最近补传</dt><dd>{{ stamp(queue.lastReplayAt) }}</dd></div>
        </dl>
      </template>
      <div class="records">
        <h3>离线补传记录</h3>
        <span>平台已签收 {{ count(data.backfill.frames) }} 帧 · 北京时间</span>
        <button v-if="records.length > 1" type="button" :aria-pressed="longestFirst" @click="longestFirst = !longestFirst">延迟最长优先</button>
        <a v-if="canOpen('history') && data.mode !== 'unbound'" :href="routeHref('history', { view: 'quality', gateway: data.gatewayId })">采集质量</a>
        <a v-if="canOpen('history')" :href="routeHref('history', { hours: 1, point: data.devices?.length ? data.devices[0] + '.p' : undefined })">历史趋势</a>
      </div>
      <EdgePointReview v-if="data.backfill.frames || data.backfill.pointReview || data.backfill.lastGapReview"
        :latest="data.backfill.pointReview" :gap="data.backfill.lastGapReview"
        :history-href="canOpen('history') ? historyHref : undefined" />
      <p v-if="records.length" class="delay-note">接收延迟按每批最后一帧的采集时间计算。</p>
      <div v-if="records.length" class="record-list">
      <table aria-label="离线补传记录">
        <thead><tr>
          <th scope="col">采集时段</th><th scope="col">签收时间</th><th scope="col">接收延迟</th><th scope="col">签收帧数</th>
          <template v-if="hasCounts">
            <th scope="col">实写读数</th><th scope="col">重复</th><th scope="col">过期</th><th scope="col">站外跳过</th>
          </template>
        </tr></thead>
        <tbody>
          <tr v-for="r of records" :key="r.start + '-' + r.receivedAt">
            <td>{{ range(r.start, r.end) }}</td>
            <td>{{ precise(r.receivedAt) }}</td>
            <td :class="{ warning: delay(r) < 0 }">{{ delay(r) < 0 ? '接收早于采集，请核对时钟' : duration(delay(r)) }}</td>
            <td>{{ count(r.count) }}</td>
            <template v-if="hasCounts">
              <template v-if="validCounts(r.counts)">
                <td data-label="实写">{{ count(r.counts.written) }}</td>
                <td data-label="重复">{{ count(r.counts.duplicate) }}</td>
                <td data-label="过期" :class="{ gap: r.counts.expired > 0 }">{{ count(r.counts.expired) }}</td>
                <td data-label="站外跳过">{{ count(r.counts.skipped) }}</td>
              </template>
              <td v-else colspan="4" class="unknown">{{ r.counts ? '读数核对数据不完整' : '未提供读数统计' }}</td>
            </template>
          </tr>
        </tbody>
      </table>
      </div>
      <p v-else class="empty">{{ data.backfill.frames ? '暂无分批记录' : '暂无离线补传记录' }}</p>
    </template>
  </section>
</template>

<style scoped>
.edge { container-type:inline-size; color:var(--theme-text); font-size:14px; line-height:1.5; font-variant-numeric:tabular-nums; overflow-wrap:anywhere }
.edge > * { --pad:20px }
h2,h3,dl,dd,p { margin:0 }
h2 { font-size:20px; font-weight:650 }
h3 { font-size:16px }
select { color:var(--theme-text); background:var(--theme-surface); font:inherit; padding:6px; border:1px solid var(--theme-input-border) }
header,.control,.records,.times,.times div { display:flex; flex-wrap:wrap; gap:8px 16px; align-items:center }
header,.control,.records,p,.times { padding:16px var(--pad) }
header,.control { border-bottom:1px solid var(--business-rule) }
strong,button { display:inline-flex; align-items:center; gap:8px; white-space:nowrap }
strong::before { content:""; width:8px; height:8px; border-radius:50%; background:currentColor }
.ok { color:var(--theme-success) }
.warning,.problem,.paused b { color:var(--theme-warning) }
.problem,.paused { background:var(--theme-warning-soft) }
time,dt,span,.empty { color:var(--theme-text-muted) }
time,a,button { margin-left:auto }
a,button { color:var(--theme-link) }
a:hover { text-decoration:underline }
button { padding:0 16px; min-height:36px; border:1px solid var(--theme-input-border); background:var(--theme-surface); border-radius:var(--business-control-radius); font:inherit }
button svg { stroke-width:1.5 }
button:enabled:hover { background:var(--theme-surface-muted) }
button:disabled { opacity:.6 }
.control button { margin-left:0; order:-1 }
.control span { display:block; margin-top:4px }
.metrics { padding-block:16px; display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:16px 0 }
.metrics div { padding-inline:var(--pad) }
.metrics div+div { border-left:1px solid var(--business-rule) }
.metrics dd { margin-top:4px; font-size:clamp(18px,2cqi,24px); font-weight:600 }
small { font-size:14px; font-weight:400 }
.times { padding-top:0; gap:8px 24px }
.times div { gap:4px 8px }
.records { border-top:1px solid var(--business-rule) }
.records button[aria-pressed=true] { color:var(--theme-link); background:var(--theme-accent-soft); border-color:currentColor }
.delay-note { padding-top:0; font-size:13px; color:var(--theme-text-muted) }
.empty { padding-block:24px 40px; text-align:center }
table { border-spacing:0; width:100%; text-align:left; font-size:13px }
th,td { padding:8px; border-top:1px solid var(--business-rule) }
th { background:var(--theme-surface-muted); color:var(--theme-text-muted); font-weight:500; white-space:nowrap }
tr > :first-child { padding-left:var(--pad) }
tr > :last-child { padding-right:var(--pad) }
tr > :nth-child(n+4) { text-align:right }
td.gap { color:var(--theme-warning); background:var(--theme-warning-soft); font-weight:650 }
.unknown { color:var(--theme-text-muted) }
@media screen and (min-width:1151px) {
  .edge { display:flex; flex-direction:column; min-height:100% }
  .record-list { overflow:auto; height:0; flex:1 0 160px }
  .record-list th { position:sticky; top:0; z-index:1; background:var(--theme-row) }
}
@container (max-width:680px) {
  .edge > * { --pad:16px }
  .metrics { grid-template-columns:repeat(2,minmax(0,1fr)) }
  .metrics div:nth-child(odd) { border:0 }
  header span,.records span { width:100%; order:1 }
  button { min-height:40px }
  .times div { width:100% }
}
@container (max-width:820px) {
  thead { position:absolute; clip-path:inset(100%); width:1px; height:1px; overflow:hidden }
  tbody tr { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)) minmax(4.2em,1fr); gap:4px 8px; padding:10px var(--pad); border-top:1px solid var(--business-rule) }
  tr > td:first-child,tr > td:last-child,td { padding:0; border:0 }
  td:first-child,.unknown { grid-column:1/-1 }
  td:nth-child(2) { grid-column:1/-1; color:var(--theme-text-muted); font-size:13px }
  td:nth-child(2)::before { content:"签收于 " }
  td:nth-child(3) { grid-column:span 3 }
  td:nth-child(3)::before { content:"延迟 " }
  td:nth-child(4)::after { content:" 帧" }
  tr > td[data-label] { text-align:center; margin-top:4px }
  td[data-label]::before { content:attr(data-label); display:block; color:var(--theme-text-muted); font-weight:400 }
}
@container (max-width:420px) {
  h2 { font-size:18px }
  header { gap:8px }
  header span { width:auto }
  time { order:2; font-size:13px }
  .control button { width:100%; justify-content:center }
  .times div { display:block }
}
</style>
