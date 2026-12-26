<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowReactive, shallowRef, watch, watchEffect } from 'vue'
import { ArrowRight, RefreshCw } from 'lucide-vue-next'
import OpsDialog from './OpsDialog.vue'
import { siteDateTime } from './energyCalendar'
import type { Point, Telemetry } from './model'
import { allows } from './permissions'
import { isEnergyProject, stationName } from './projectProfile'
import { readingReason, reasonLabel } from './readingEvidence'
import { session } from './session'
import { controlLabel, fetchControls, pendingControl, sendControl, switchList, switchState, SwitchError,
  useSimulationSwitch, type ControlRecord, type StationControl, type SwitchRequest } from './simulationSwitch'

const props = defineProps<{ points: Point[]; telemetry?: Telemetry; telemetryError: boolean; enabled: boolean; route: string; diagramSwitches?: string[] }>()
const emit = defineEmits<{ refresh: [] }>()
const { selected, available, writable, open } = useSimulationSwitch()!
const delivery = computed(() => props.telemetry?.delivery)
const supported = computed(() => props.enabled && !isEnergyProject && ['live', 'twin', 'model-library', 'device', 'overview'].includes(props.route)
  && delivery.value?.mode === 'simulation' && !delivery.value.channels?.length && allows('devices.view'))
const state = shallowRef<StationControl>()
const record = shallowRef<ControlRecord>()
const confirmation = shallowRef<SwitchRequest>()
const reason = ref('')
const failure = ref('')
const readError = ref('')
const loading = ref(false)
const submitting = ref(false)
const confirming = ref(false)
const now = ref(Date.now())
// Allow the station's 5 s acknowledgement and 12 s readback windows, plus a final GET.
const lookupMs = 20_000
const unresolved = shallowReactive(new Map<string, Pick<SwitchRequest, 'requestId' | 'target'> & { until: number }>())
const uncertain = computed(() => unresolved.get(selected.value))
const lookupExpired = computed(() => !!uncertain.value && now.value >= uncertain.value.until)
const user = computed(() => session.value?.user)
const operator = computed(() => user.value ? user.value.name + ' · ' + user.value.username : '演示运维')
const point = computed(() => props.points.find(p => p.id === selected.value))
const candidates = computed(() => state.value?.points.filter(p => available.value.has(p.pointId)) ?? [])
const remote = computed(() => state.value?.points.find(p => p.pointId === selected.value))
const records = computed(() => state.value?.records.filter(r => r.pointId === selected.value) ?? [])
const waiting = computed(() => record.value && pendingControl(record.value))
const recent = computed(() => records.value.filter(r => r.requestId !== record.value?.requestId))
const actual = computed(() => {
  const sample = remote.value
  return sample?.sampleTime && now.value - sample.sampleTime < 8000 && !readError.value ? sample.value : null
})
const target = computed(() => record.value?.target ?? confirmation.value?.target ?? uncertain.value?.target ??
  (actual.value == null || !writable.value ? null : actual.value === 1 ? 0 : 1))
const remaining = computed(() => confirmation.value ? Math.max(0, Math.ceil((confirmation.value.sampleTime + 8000 - now.value) / 1000)) : 0)
const blocked = computed(() => {
  if (!writable.value) return '当前账号仅可查看开关状态与记录。'
  if (!point.value || !remote.value) return '当前开关未绑定。'
  if (readError.value) return readError.value
  if (remote.value.blocked) return remote.value.blocked
  const problem = readingReason(point.value, delivery.value, props.telemetryError)
  if (problem) return reasonLabel(problem) + '，暂不能操作。'
  if (props.telemetry?.scenario !== 'normal') return '请在正常仿真场景下操作。'
  if (confirmation.value && !remaining.value) return '确认采样已过期，请重新核对。'
  if (actual.value == null) return '暂无有效开关位置。'
  if (point.value.value !== remote.value.value) return '开关位置正在更新，请刷新核对。'
  if (records.value.some(pendingControl)) return '上一条操作仍在等待网关回读。'
  if (confirmation.value && confirmation.value.expected !== remote.value.value) return '开关位置已变化，请重新核对。'
  return ''
})

watchEffect(() => {
  if (!supported.value || !state.value) {
    writable.value = false
    available.value = new Set()
    return
  }
  writable.value = !!(supported.value && state.value?.canControl && allows('devices.control'))
  const bound = new Set(props.points.map(p => p.id))
  available.value = new Set(state.value.points.filter(p =>
    /^out[123]\.s$/.test(p.pointId) && bound.has(p.pointId)
    && (!props.diagramSwitches || props.diagramSwitches.includes(p.pointId))).map(p => p.pointId))
})

let version = 0
let timer: number | undefined
let disposed = false
function setRecord(result: ControlRecord) {
  const changed = record.value?.status !== result.status || record.value?.requestId !== result.requestId
  record.value = result
  if (changed && !pendingControl(result)) emit('refresh')
}

async function refresh() {
  if (!supported.value || submitting.value || loading.value || disposed) return false
  const current = version
  loading.value = true
  try {
    const next = await fetchControls()
    if (disposed || current !== version) return false
    state.value = next
    readError.value = ''
    if (selected.value) {
      const key = uncertain.value?.requestId || record.value?.requestId
      const match = key ? records.value.find(r => r.requestId === key) : records.value.find(pendingControl)
      if (match) {
        if (match.requestId === uncertain.value?.requestId) unresolved.delete(selected.value)
        setRecord(match)
      }
    }
    return true
  } catch (err) {
    if (disposed || current !== version) return false
    readError.value = err instanceof SwitchError ? err.message : '无法读取站端开关状态，请刷新。'
    if (err instanceof SwitchError && [401,403,404].includes(err.status)) {
      state.value = undefined
      selected.value = ''
    }
    return false
  } finally {
    if (current === version) loading.value = false
  }
}

watch([() => delivery.value?.gatewayId, () => user.value?.id], () => unresolved.clear())
watch([supported, () => delivery.value?.gatewayId, () => user.value?.id], () => {
  ++version
  loading.value = submitting.value = confirming.value = false
  selected.value = ''
  state.value = undefined
  if (supported.value) void refresh()
}, { immediate: true })
watch(() => props.route, () => { selected.value = '' })
watch(() => delivery.value?.connected, connected => {
  if (connected && supported.value && !state.value) void refresh()
})
watch(selected, id => {
  ++version
  loading.value = submitting.value = confirming.value = false
  reason.value = failure.value = readError.value = ''
  record.value = confirmation.value = undefined
  window.clearInterval(timer)
  if (!id) return
  now.value = Date.now()
  void refresh()
  let next = now.value + 1800
  timer = window.setInterval(() => {
    now.value = Date.now()
    if (!lookupExpired.value && !document.hidden && now.value >= next && !confirming.value && !submitting.value) {
      next = now.value + (waiting.value || uncertain.value ? 1000 : 2500)
      void refresh()
    }
  }, 250)
})
onBeforeUnmount(() => { disposed = true; ++version; window.clearInterval(timer) })

async function prepare() {
  if (!selected.value || !reason.value.trim() || blocked.value || submitting.value || confirming.value || loading.value || uncertain.value) return
  const current = version
  confirming.value = true
  failure.value = ''
  const ok = await refresh()
  if (current !== version) return
  confirming.value = false
  const sample = remote.value
  if (!ok || blocked.value || sample?.value == null || !sample.sampleTime) return
  now.value = Date.now()
  confirmation.value = {
    requestId: crypto.randomUUID().replaceAll('-', ''), pointId: selected.value,
    expected: sample.value, target: sample.value === 1 ? 0 : 1, sampleTime: sample.sampleTime, reason: reason.value.trim(),
  }
}

async function send() {
  const command = confirmation.value
  now.value = Date.now()
  if (!command || blocked.value || loading.value || submitting.value || uncertain.value || command.pointId !== selected.value) return
  const until = now.value + lookupMs
  const current = ++version
  submitting.value = true
  failure.value = ''
  try {
    const result = await sendControl(command)
    if (current !== version) return
    setRecord(result)
    reason.value = ''
  } catch (err) {
    if (current !== version) return
    if (err instanceof SwitchError && err.status < 500) {
      failure.value = err.message
    } else {
      unresolved.set(command.pointId, { requestId: command.requestId, target: command.target, until })
    }
  } finally {
    if (current === version) {
      confirmation.value = undefined
      submitting.value = false
      void refresh()
    }
  }
}
</script>

<template>
  <OpsDialog v-if="selected" :title="selected === switchList ? '仿真开关' : '仿真分合闸'" :subtitle="stationName + ' · 仿真网关 ' + delivery?.gatewayId"
    :busy="submitting" @close="selected = ''">
    <div v-if="selected === switchList" class="sim-switch-dialog">
      <p v-if="readError" class="ops-error" role="alert">{{ readError }}</p>
      <button v-for="p in candidates" :key="p.pointId" class="switch-option" type="button" :data-switch-option="p.pointId"
        @click="open(p.pointId)">
        <span><strong>{{ p.device }}</strong> <code>{{ p.pointId }}</code>
          <small>{{ p.blocked || (p.sampleTime ? siteDateTime(p.sampleTime, true) : '暂无有效采样') }}</small></span>
        <b>{{ p.sampleTime && now - p.sampleTime < 8000 && !readError ? switchState(p.value) : '未知' }}</b>
        <ArrowRight :size="16" />
      </button>
    </div>
    <div v-else class="sim-switch-dialog">
      <header>
        <div><strong>{{ point?.device || remote?.device }}</strong> <code>{{ selected }}</code></div>
        <button type="button" class="ops-button" :disabled="loading || submitting || confirming" @click="refresh">
          <RefreshCw :size="14" />刷新
        </button>
      </header>
      <div class="sim-comparison" :class="{ single: target == null }">
        <div><span>当前开关位置</span><b>{{ switchState(actual) }}</b></div>
        <template v-if="target != null">
          <ArrowRight :size="18" />
          <div><span>目标位置</span><b>{{ switchState(target) }}</b></div>
        </template>
      </div>
      <div class="sim-summary">
        <span>采样 {{ remote?.sampleTime ? siteDateTime(remote.sampleTime, true) : '—' }}</span>
        <span>操作人 {{ operator }}</span>
      </div>

      <p v-if="failure" class="ops-error" role="alert">{{ failure }}</p>
      <div v-if="uncertain" class="ops-error" role="alert" :data-control-lookup="lookupExpired ? 'expired' : 'pending'">
        <template v-if="lookupExpired">自动核对已截止，操作结果仍未知。请手动刷新并核对开关位置和站端记录，勿重复下发。</template>
        <template v-else>提交结果未知，正在按请求编号核对记录。请勿重复操作。</template>
        <small>核对截止 {{ siteDateTime(uncertain.until, true) }} · 请求编号 {{ uncertain.requestId }}</small>
        <small v-if="readError">{{ readError }}</small>
      </div>
      <template v-if="record">
        <section class="sim-result" :data-switch-result="record.status" role="status">
          <div><strong>{{ controlLabel(record) }}</strong> · {{ switchState(record.expected) }} → {{ switchState(record.target) }}</div>
          <div>{{ record.detail }}</div>
          <div v-if="record.readAt">网关回读 {{ switchState(record.readValue) }} · {{ siteDateTime(record.readAt, true) }}</div>
          <div v-else-if="waiting">{{ record.acceptedAt == null ? '应答期限' : '回读期限' }} {{ siteDateTime(record.deadline, true) }}</div>
          <small>{{ record.actor }} · {{ siteDateTime(record.requestedAt,true) }} · {{ record.reason }}</small>
          <small>请求编号 {{ record.requestId }}</small>
        </section>
        <p v-if="readError" class="ops-error" role="alert">{{ readError }}</p>
        <div class="ops-line-actions">
          <button type="button" class="ops-button" @click="selected = ''">关闭</button>
          <button v-if="!waiting && writable" type="button" class="ops-button" @click="record = undefined; reason = ''; failure = ''; refresh()">新操作</button>
        </div>
      </template>

      <template v-else-if="confirmation">
        <div class="sim-confirm">
          <strong>请核对仿真操作</strong>
          <div>{{ stationName }} · {{ point?.device }} · {{ selected }}</div>
          <div>{{ switchState(confirmation.expected) }} → {{ switchState(confirmation.target) }} · {{ operator }}</div>
          <div>操作原因 · {{ confirmation.reason }}</div>
          <small>确认采样 {{ siteDateTime(confirmation.sampleTime,true) }} · <span>剩余 {{ remaining }} 秒</span></small>
        </div>
        <p v-if="blocked" class="ops-error" role="alert">{{ blocked }}</p>
        <div class="ops-line-actions">
          <button type="button" class="ops-button" :disabled="submitting" @click="confirmation = undefined">返回修改</button>
          <button type="button" class="ops-button ops-primary" :disabled="!!blocked || loading || submitting" @click="send">
            {{ submitting ? '正在提交' : '确认仿真' + switchState(confirmation.target) }}
          </button>
        </div>
      </template>

      <template v-else-if="!uncertain">
        <p v-if="blocked" class="sim-blocked" role="status">{{ blocked }}</p>
        <template v-if="writable">
          <label class="ops-field"><span>操作原因</span>
            <input v-model="reason" maxlength="120" required :disabled="!!blocked || confirming" autocomplete="off" placeholder="填写本次仿真操作原因" />
          </label>
          <div class="ops-line-actions">
            <button class="ops-button" type="button" @click="selected = ''">取消</button>
            <button class="ops-button ops-primary" type="button" :disabled="!reason.trim() || !!blocked || loading || confirming" @click="prepare">核对操作</button>
          </div>
        </template>
      </template>

      <section class="sim-records" aria-label="仿真操作记录">
        <h3>近期操作记录</h3>
        <p v-if="!recent.length">{{ readError || (loading ? '正在读取记录…' : '暂无其他记录') }}</p>
        <article v-for="item in recent" :key="item.requestId" :data-control-record="item.status">
          <header><strong>{{ switchState(item.expected) }} → {{ switchState(item.target) }}</strong>
            <span>{{ controlLabel(item) }}</span></header>
          <div>{{ siteDateTime(item.requestedAt, true) }} · {{ item.actor }} · {{ item.reason }}</div>
          <small>{{ item.detail }}<template v-if="item.readAt"> · 回读 {{ switchState(item.readValue) }} · {{ siteDateTime(item.readAt,true) }}</template></small>
        </article>
      </section>
    </div>
  </OpsDialog>
</template>

<style scoped>
.sim-switch-dialog {
  display: grid;
  gap: 12px;
  grid-template-columns: minmax(0,1fr);
  font-size: 14px;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.sim-switch-dialog header, .sim-summary {
  display: flex;
  gap: 6px 12px;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
}
.sim-switch-dialog p, .sim-switch-dialog h3 { margin: 0; }
.sim-switch-dialog small, .sim-summary, .sim-switch-dialog code, .sim-records p { color: var(--theme-text-muted); font-size: 12px; }
.sim-switch-dialog small { display: block; }
.switch-option {
  display: grid;
  align-items: center;
  grid-template-columns: minmax(0,1fr) auto auto;
  gap: 10px;
  padding: 12px;
  text-align: start;
  color: var(--theme-text);
  border: 1px solid var(--theme-border);
  background: var(--theme-row);
  border-radius: var(--business-control-radius, 5px);
}
.switch-option:hover { background: var(--theme-accent-soft); border-color: var(--theme-accent-border); }
.switch-option small { margin-top: 5px; }
.switch-option svg { color: var(--theme-link); }
.sim-comparison {
  display: grid;
  gap: 8px;
  grid-template-columns: minmax(0,1fr) auto minmax(0,1fr);
  align-items: center;
  padding: 12px;
  text-align: center;
  color: var(--theme-text-muted);
  background: var(--theme-row);
}
.sim-comparison b { display: block; font-size: 22px; margin-top: 4px; color: var(--theme-text); }
.sim-comparison.single { grid-template-columns: minmax(0,1fr); }
.sim-confirm small span { white-space: nowrap; }
.sim-comparison > div:last-child b { color: var(--theme-link); }
.sim-switch-dialog .ops-line-actions { justify-content: flex-end; }
.sim-confirm, .sim-blocked, .sim-result {
  padding: 10px 12px;
  border-inline-start: 3px solid var(--theme-warning);
  background: var(--theme-warning-soft);
  line-height: 1.65;
}
.sim-result[data-switch-result="verified"] { border-color: var(--theme-success); background: var(--theme-success-soft); }
.sim-result:is([data-switch-result="timeout"],[data-switch-result="mismatch"],[data-switch-result="rejected"]) {
  border-color: var(--theme-danger); background: var(--theme-danger-soft);
}
.sim-records { display: grid; gap: 7px; max-height: 190px; overflow: auto; font-size: 13px; }
.sim-records h3 { font-size: 14px; }
.sim-records article { padding-top: 6px; border-top: 1px solid var(--theme-border); line-height: 1.6; }
</style>
