<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue'
import { Check, History, RefreshCw, RotateCcw, Search } from 'lucide-vue-next'
import { apiFetch } from './session'
import { stamp } from './projectRuntime'
import type { Telemetry } from './model'
import SearchHit from './SearchHit.vue'
import { calibration, compareTables, operationId, validParameter } from './pointTable'
import type { Calibration, PointTable, Revision } from './pointTable'

const props = defineProps<{ telemetry?: Telemetry; telemetryError?: boolean }>()
const data = shallowRef<PointTable>()
const deviceId = ref('')
const query = ref('')
const adjustable = ref(false)
const historyOpen = ref(false)
const draft = ref<Record<string, Calibration>>({})
const note = ref('')
const dialog = ref<HTMLDialogElement>()
const restoring = ref<number>()
const busy = ref(false)
const failure = ref('')
const notice = ref('')
const conflict = ref(false)
const model = computed(() => data.value?.models.find(item => item.deviceId === deviceId.value))
const names = computed(() => new Map(data.value?.models.flatMap(m => m.points.map(p => [p.pointId, m.name + ' · ' + p.name] as const))))
const devices = computed(() => data.value?.models ?? [])
const match = computed(() => props.telemetry?.delivery?.gatewayId === data.value?.gatewayId)
const online = computed(() => match.value && !props.telemetryError && props.telemetry?.delivery?.connected)
const sampled = computed(() => online.value ? props.telemetry?.delivery?.pointTableVersion ?? 0 : null)
const live = computed(() => new Map(online.value ? props.telemetry?.points.map(p => [p.id, p]) : []))
const rows = computed(() => model.value?.points.filter(p => (!adjustable.value || p.editable) &&
  query.value.toLowerCase().trim().split(/\s+/).every(term => [p.name,p.pointId,p.unit].join(' ').toLowerCase().includes(term))) ?? [])
const next = computed(() => Object.values(draft.value).filter(row => row.scale !== 1 || row.offset !== 0))
const valid = (row: Calibration) => validParameter(row.scale, .5) && validParameter(row.offset, -2)
const invalid = computed(() => next.value.find(r => !valid(r)))
const history = computed(() => [...data.value?.history ?? [], {
  version: 0, entries: [], schemas: {} as Record<string,string>, actor: '系统', note: '原始点表', at: 0, requestId: '', action: 'publish', restoredFrom: null,
} satisfies Revision])
const edits = computed(() => compareTables(data.value?.entries ?? [], next.value))
const changes = computed(() => restoring.value === undefined ? edits.value : compareTables(data.value?.entries ?? [],
  history.value.find(row => row.version === restoring.value)?.entries ?? []))
const impact = computed(() => new Set(changes.value.map(c => c.pointId.split('.')[0])).size)
const reason = computed(() => invalid.value ? invalid.value.pointId + ' 参数无效' : next.value.length > 16 ? '最多调整 16 个测点' : '')
function reading(pointId: string) {
  const current = live.value.get(pointId)
  if (!current || current.quality === 'stale' || current.value === null) return '—'
  if (pointId.endsWith('.s')) return current.value === 1 ? '合闸' : '分闸'
  return current.value
}
function resetDraft() {
  if (!data.value) return
  draft.value = Object.fromEntries(data.value.models.flatMap(m => m.points.filter(p => p.editable)
    .map(p => [p.pointId, { ...calibration(data.value!.entries, p.pointId) }])))
}
function review(version?: number) {
  if (busy.value || conflict.value) return
  restoring.value = version
  note.value = ''
  dialog.value?.showModal()
}
function install(table: PointTable) {
  data.value = table
  if (!model.value) deviceId.value = table.models[0]?.deviceId ?? ''
  resetDraft()
}
function choose(id: string) {
  deviceId.value = id
  query.value = ''
}
const auth = { 'X-Role':'operator', 'Content-Type':'application/json' }
async function load() {
  if (busy.value) return
  busy.value = true
  notice.value = ''
  try {
    const response = await apiFetch('/api/point-table', { headers:auth, cache:'no-store' })
    const payload = await response.json()
    if (!response.ok) throw new Error(payload.error || '未能读取网关点表')
    install(payload)
    failure.value = ''
    conflict.value = false
  } catch (e) {
    failure.value = e instanceof Error ? e.message : '未能读取网关点表'
    conflict.value = true
  } finally { busy.value = false }
}
async function submit() {
  if (busy.value || !data.value || !changes.value.length || conflict.value || !note.value.trim() || reason.value) return
  busy.value = true
  failure.value = notice.value = ''
  const requestId = operationId()
  const expectedVersion = data.value.version
  const command = restoring.value === undefined ?
    {action:'publish', entries:next.value} : {action:'rollback', version:restoring.value}
  try {
    const response = await apiFetch('/api/point-table', { method:'POST', headers:auth,
      body:JSON.stringify({ ...command, expectedVersion, requestId, note:note.value.trim() }) })
    const payload = await response.json()
    if (!response.ok) {
      failure.value = payload.error || '网关未确认变更'
      conflict.value = response.status !== 400
      return
    }
    const receipt = (payload as PointTable).history.find(r => r.requestId === requestId)
    if (!receipt || receipt.version !== expectedVersion + 1) throw new Error()
    install(payload)
    notice.value = '网关已应用 V' + receipt.version
    historyOpen.value = false
  } catch {
    failure.value = '未确认结果，请先刷新版本记录核对本次操作'
    conflict.value = true
  } finally {
    dialog.value?.close()
    busy.value = false
  }
}
onMounted(load)
</script>

<template>
  <section class="point-config business-surface" aria-labelledby="point-model-title">
    <header class="titlebar">
      <h2 id="point-model-title">采集模型与点表</h2>
      <template v-if="data">
        <span>采集网关 · {{ data.gatewayId }}</span>
        <b>{{ data.conflict ? '已暂停' : '生效' }} V{{ data.version }}</b>
        <span :class="sampled === data.version ? 'ok' : 'warning'" role="status">
          {{ sampled === null ? '未收到实时帧' : sampled === data.version ? '回读一致' : '等待新版上报' }}
          {{ sampled !== null ? 'V' + sampled : '' }}
        </span>
      </template>
      <button class="button outline end" type="button" :disabled="busy || (!!edits.length && !conflict)" @click="load">
        <RefreshCw :size="15" />{{ conflict && edits.length ? '放弃草稿并刷新' : '刷新' }}
      </button>
    </header>
    <p v-if="data?.conflict" class="message warning" role="alert">{{ data.conflict }}</p>
    <p v-if="failure" class="message warning" role="alert">{{ failure }}</p>
    <p v-else-if="notice" class="message ok" role="status"><Check :size="16" />{{ notice }}</p>
    <p v-else-if="!data" class="message">正在读取网关点表…</p>
    <template v-if="data">
      <nav class="mode" aria-label="网关点表">
        <button type="button" :aria-pressed="!historyOpen" @click="historyOpen=false">设备模型 · {{ devices.length }}</button>
        <button type="button" :aria-pressed="historyOpen" @click="historyOpen=true"><History :size="15" />版本记录</button>
        <span class="end">已调整 {{ next.length }} / 16</span>
      </nav>
      <div v-if="historyOpen" class="versions">
        <article v-for="item in history" :key="item.version">
          <div class="line">
            <b>V{{ item.version }}</b>
            <span v-if="item.version === data.version" class="ok">当前版本</span>
            <span v-if="item.at">{{ item.action === 'rollback' ? '恢复自 V' + item.restoredFrom : '发布' }} · {{ stamp(item.at) }}</span>
            <span>{{ item.actor }}</span>
            <button v-if="item.version !== data.version" class="button outline end" type="button"
              :disabled="busy || conflict || !!edits.length || !compareTables(data.entries,item.entries).length"
              @click="review(item.version)">{{ compareTables(data.entries,item.entries).length ? '核对回退' : '与当前一致' }}</button>
          </div>
          <p>{{ item.note }}</p>
          <details v-if="item.entries.length"><summary>点表快照 · {{ item.entries.length }} 项调整</summary>
            <div v-for="e in item.entries" :key="e.pointId" class="line">
              {{ names.get(e.pointId) }} <span>{{ e.pointId }}</span>
              <b>× {{ e.scale }}</b><span>偏移 {{ e.offset }}</span>
              <small v-if="item.schemas[e.pointId.split('.')[0]!]">结构指纹 {{ item.schemas[e.pointId.split('.')[0]!] }}</small>
            </div>
          </details>
        </article>
      </div>
      <div v-else class="layout">
        <aside aria-label="设备模型">
          <button v-for="m in devices" :key="m.deviceId" type="button" class="business-option" :aria-pressed="deviceId===m.deviceId" @click="choose(m.deviceId)">
            <span>{{ m.name }}</span>
            <b v-if="edits.some(item => item.pointId.startsWith(m.deviceId+'.'))" class="warning">待发布</b>
            <small v-else>{{ m.points.length }}</small>
          </button>
        </aside>
        <div v-if="model" class="body">
          <div class="toolbar">
            <div><h3>{{ model.name }}</h3><small>结构指纹 {{ model.schema }}</small></div>
            <label class="find"><Search :size="16" /><input v-model="query" type="search" placeholder="名称、标识、单位" aria-label="筛选当前设备测点" /></label>
            <label><input v-model="adjustable" type="checkbox" />只看可调</label>
          </div>
          <div class="edit-bar">
            <span>倍率 0.5 – 2　偏移 ±2　最多 6 位小数</span>
            <strong v-if="reason" class="warning">{{ reason }}</strong>
            <button v-if="edits.length" class="button outline end" type="button" :disabled="busy" @click="resetDraft">撤销修改</button>
            <button type="button" class="button primary" :class="{end:!edits.length}" :disabled="busy || conflict || !edits.length || !!reason" @click="review()">核对发布 · {{ edits.length }}</button>
          </div>
          <div class="sheet">
            <table>
              <thead><tr><th>测点 / 标识</th><th>实时值</th><th>倍率</th><th>偏移</th><th>操作</th></tr></thead>
              <tbody>
                <tr v-for="p in rows" :key="p.pointId" :class="{edited:edits.some(e => e.pointId === p.pointId)}">
                  <td><SearchHit :text="p.name" :query="query"/><small><SearchHit :text="p.pointId" :query="query"/></small></td>
                  <td><b>{{ reading(p.pointId) }}</b> <span>{{ p.unit }}</span></td>
                  <template v-if="p.editable">
                    <td><input v-model.number="draft[p.pointId]!.scale" :aria-label="p.pointId+' 倍率'" type="number" step="any" min="0.5" max="2"
                      :aria-invalid="!validParameter(draft[p.pointId]?.scale,.5)" :disabled="busy" /></td>
                    <td><input v-model.number="draft[p.pointId]!.offset" :aria-label="p.pointId+' 偏移'" type="number" step="any" min="-2" max="2"
                      :aria-invalid="!validParameter(draft[p.pointId]?.offset,-2)" :disabled="busy" /></td>
                    <td><button type="button" class="reset" :aria-label="p.pointId+' 恢复原始系数'" title="恢复原始系数" :disabled="busy || (draft[p.pointId]?.scale===1 && draft[p.pointId]?.offset===0)"
                      @click="draft[p.pointId]=calibration([],p.pointId)"><RotateCcw :size="15" /></button></td>
                  </template>
                  <td v-else colspan="3"><span>只读</span></td>
                </tr>
                <tr v-if="!rows.length"><td colspan="5">没有匹配的测点</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
      <dialog ref="dialog" aria-labelledby="review-title" @cancel="busy && $event.preventDefault()">
        <h3 id="review-title">{{ restoring === undefined ? '核对点表变更' : '回退至 V'+restoring+' 的配置' }}</h3>
        <p>{{ data.gatewayId }} · V{{ data.version }} → V{{ data.version+1 }} · {{ impact }} 台设备 · {{ changes.length }} 项变更</p>
        <div v-for="change in changes" :key="change.pointId" class="change">
          <b>{{ names.get(change.pointId) }}</b> <span>{{ change.pointId }}</span>
          <div :class="{warning:change.from.scale!==change.to.scale}">倍率 {{ change.from.scale }} → {{ change.to.scale }}</div>
          <div :class="{warning:change.from.offset!==change.to.offset}">偏移 {{ change.from.offset }} → {{ change.to.offset }}</div>
        </div>
        <label for="model-note">变更原因</label>
        <input id="model-note" v-model="note" maxlength="120" :disabled="busy" autocomplete="off" />
        <p>仅作用于此网关后续采样，可能触发站端告警。</p>
        <footer>
          <button class="button outline" type="button" :disabled="busy" @click="dialog?.close()">取消</button>
          <button class="button primary" type="button" :disabled="busy || !note.trim()" @click="submit">{{ busy ? '网关确认中' : restoring === undefined ? '确认发布' : '确认回退' }}</button>
        </footer>
      </dialog>
    </template>
  </section>
</template>

<style scoped>
.point-config { container-type:inline-size; overflow:hidden; font-size:14px; color:var(--theme-text); font-variant-numeric:tabular-nums; line-height:1.5 }
h2,h3,p { margin:0 }
h2 { font-size:18px }
h3 { font-size:16px }
.titlebar,.mode,.toolbar,.line,.edit-bar,.message,footer,label,.mode button { display:flex; align-items:center; flex-wrap:wrap; gap:8px }
.titlebar,.toolbar,.edit-bar,.message,.versions article { padding:8px 16px }
.titlebar,.edit-bar,.mode,.versions article,.change { border-bottom:1px solid var(--business-rule) }
.titlebar,.toolbar,.line { gap:8px 16px }
.end,.find { margin-left:auto }
.titlebar span,.edit-bar span,small,.mode span,td span,dialog p,.line span,.change span { color:var(--theme-text-muted); font-size:13px }
small { display:block }
.ok,.titlebar .ok { color:var(--theme-success) }
.warning,.titlebar .warning { color:var(--theme-warning) }
.mode { padding:0 16px; gap:16px }
.mode button,.reset { background:none; border:0; padding:8px 0; font:inherit; color:var(--theme-text-muted) }
.mode button { border-bottom:2px solid transparent }
.mode button[aria-pressed=true] { color:var(--theme-link); font-weight:600; border-bottom-color:currentColor }
.layout { display:grid; grid-template-columns:clamp(168px,21%,240px) minmax(0,1fr) }
aside { padding:8px; border-right:1px solid var(--business-rule) }
aside button { display:flex; width:100%; justify-content:space-between; gap:8px; align-items:center; padding:8px; border:0; font:inherit }
aside b { font-size:12px }
button:enabled { cursor:pointer }
button:disabled { cursor:default; opacity:.55 }
svg { stroke-width:1.5 }
label { font-size:13px }
.find { position:relative; max-width:100% }
.find svg { position:absolute; left:8px; color:var(--theme-text-muted) }
input:not([type=checkbox]) { border-radius:var(--business-control-radius); border:1px solid var(--theme-input-border); background:var(--theme-surface); font:inherit; color:inherit; padding:4px 8px; min-height:32px }
.find input[type=search] { padding-left:32px; width:100% }
input[aria-invalid=true] { outline:1px solid var(--theme-warning) }
.sheet { overflow:auto; max-height:clamp(320px,calc(100dvh - 360px),880px) }
table { border-collapse:collapse; text-align:left; width:100%; white-space:nowrap }
th { position:sticky; top:0; z-index:1; background:var(--theme-surface-muted); color:var(--theme-text-muted); font-weight:500 }
th,td { padding:4px 8px }
th:first-child,td:first-child { padding-left:16px }
th:nth-child(2),td:nth-child(2) { text-align:right; padding-right:16px }
td { border-bottom:1px solid var(--business-rule) }
td input { width:104px }
tr.edited { background:var(--theme-accent-soft) }
.reset { color:var(--theme-link); min-width:32px; display:grid; place-items:center }
.versions article { overflow-wrap:anywhere; padding-block:16px }
.versions p,.versions details { margin-top:8px }
summary { cursor:pointer; color:var(--theme-link) }
dialog { margin:auto; width:min(480px,94vw); max-height:85dvh; overflow:auto; padding:24px; background:var(--theme-surface); color:inherit; border:1px solid var(--theme-input-border); border-radius:var(--business-control-radius) }
dialog::backdrop { background:rgb(0 0 0/.5) }
dialog p { margin:8px 0 }
dialog input { width:100% }
dialog label { margin:16px 0 8px }
.change { padding:8px 0 }
.change div { display:inline-block; margin-right:16px; margin-top:4px }
.change span { display:block }
footer { justify-content:flex-end; margin-top:16px }
@media screen and (min-width:1151px) {
  .point-config { min-height:100%; display:flex; flex-direction:column }
  .layout { flex:1 }
  .layout aside { overflow:auto; height:0; min-height:100% }
  .layout .body { display:flex; flex-direction:column; min-width:0 }
  .sheet { flex:1 0 200px; height:0; max-height:none }
}
@container (max-width:840px) {
  .layout { grid-template-columns:minmax(0,1fr) }
  aside { display:flex; overflow-x:auto; border:0; gap:8px }
  aside button { flex-shrink:0; width:auto }
  .find,.end { margin-left:0 }
  .toolbar>div { width:100% }
}
@container (max-width:580px) {
  .titlebar,.toolbar,.edit-bar,.mode { gap:8px; padding-inline:8px }
  .titlebar h2,.edit-bar span { width:100% }
  .sheet { max-height:none; overflow:visible }
  table,tbody { display:block; white-space:normal }
  thead { position:absolute; clip-path:inset(50%); width:1px; height:1px; overflow:hidden }
  tr { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr) 40px; padding:8px; gap:8px; border-bottom:1px solid var(--business-rule); align-items:center }
  td,td:first-child,td:nth-child(2) { border:0; padding:0; overflow-wrap:anywhere }
  td:nth-child(2) { grid-column:2/4 }
  td[colspan] { grid-column:1/-1 }
  td:not([colspan]):nth-child(3)::before { content:'倍率' }
  td:nth-child(4)::before { content:'偏移' }
  td::before { color:var(--theme-text-muted); font-size:12px }
  td input { width:100%; display:block }
  td:last-child { align-self:end }
  .sheet tr:has(td[colspan="3"]) td:nth-child(2) { grid-column:2/3 }
  td[colspan="3"] { grid-column:3; text-align:right; align-self:center }
}
</style>
