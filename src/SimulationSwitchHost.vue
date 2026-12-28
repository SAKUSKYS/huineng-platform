<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowReactive, shallowRef, watch, watchEffect } from 'vue'
import { ArrowRight, RefreshCw, ShieldCheck, Smartphone } from 'lucide-vue-next'
import OpsDialog from './OpsDialog.vue'
import { siteDateTime } from './energyCalendar'
import type { Point, Telemetry } from './model'
import { allows } from './permissions'
import { isEnergyProject, stationName } from './projectProfile'
import { readingReason, reasonLabel } from './readingEvidence'
import { accountDisplayName, session } from './session'
import { routeHref } from './navigation'
import { securityMessage, securityRequest, type Verification } from './operationSecurity'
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
const requestingCode = ref(false)
const credential = ref('')
const challengeId = ref('')
const expiresAt = ref(0)
const retryAt = ref(0)
const invalidated = ref(false)
const settingsHref = routeHref('settings', { tab: 'operation-security' })
const now = ref(Date.now())
// Allow the station's 5 s acknowledgement and 12 s readback windows, plus a final GET.
const lookupMs = 20_000
const unresolved = shallowReactive(new Map<string, Pick<SwitchRequest, 'requestId' | 'target'> & { until: number }>())
const uncertain = computed(() => unresolved.get(selected.value))
const lookupExpired = computed(() => !!uncertain.value && now.value >= uncertain.value.until)
const user = computed(() => session.value?.user)
const operator = computed(() => user.value ? accountDisplayName(user.value) + ' · ' + user.value.username : '本站运维')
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
const security = computed(() => state.value?.security)
const sms = computed(() => security.value?.method === 'sms')
const codeSeconds = computed(() => Math.max(0, Math.ceil((expiresAt.value - now.value) / 1000)))
const retrySeconds = computed(() => Math.max(0, Math.ceil((retryAt.value - now.value) / 1000)))
const credentialReady = computed(() => sms.value
  ? !!challengeId.value && codeSeconds.value > 0 && /^\d{6}$/.test(credential.value)
  : credential.value.length >= 8 && security.value?.method === 'password')
const accessIssue = computed(() => {
  if (!writable.value) return ''
  if (!security.value || !['password','sms'].includes(security.value.method)) return '操作验证服务暂不可用。'
  if (!security.value.passwordSet) return '请先设置操作密码。'
  if (sms.value && (!security.value.phone || !security.value.smsReady)) return '短信验证暂不可用。'
  return ''
})
const blocked = computed(() => {
  if (!writable.value) return '当前账号仅可查看开关状态与记录。'
  if (accessIssue.value) return accessIssue.value
  if (!point.value || !remote.value) return '当前开关未绑定。'
  if (readError.value) return readError.value
  if (remote.value.blocked) return remote.value.blocked
  const problem = readingReason(point.value, delivery.value, props.telemetryError)
  if (problem) return reasonLabel(problem) + '，暂不能操作。'
  if (props.telemetry?.scenario !== 'normal') return '当前运行状态不允许操作。'
  if (confirmation.value && invalidated.value) return '开关状态或验证方式已变化，请返回重新核对。'
  if (confirmation.value && remote.value.sampleTime && now.value - remote.value.sampleTime >= 8000) return '确认采样已过期，请刷新。'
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

function clearCredential() {
  credential.value = challengeId.value = ''
  expiresAt.value = 0
}
watch([() => delivery.value?.gatewayId, () => user.value?.id], () => { unresolved.clear(); retryAt.value = 0 })
watch(confirmation, () => { invalidated.value = false; clearCredential() }, { flush: 'sync' })
watch([() => remote.value?.value, () => point.value?.value, () => security.value?.method,
  () => security.value?.phone, () => security.value?.passwordSet, () => delivery.value?.connected],
  ([remoteValue, pointValue, method, phone, passwordSet, connected], old) => {
    const command = confirmation.value
    if (command && !submitting.value && (!connected || remoteValue !== command.expected || pointValue !== command.expected
        || method !== old[2] || phone !== old[3] || passwordSet !== old[4])) {
      invalidated.value = true
      clearCredential()
    }
  })
watch([supported, () => delivery.value?.gatewayId, () => user.value?.id], () => {
  ++version
  loading.value = submitting.value = confirming.value = requestingCode.value = false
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
  loading.value = submitting.value = confirming.value = requestingCode.value = false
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
onBeforeUnmount(() => { disposed = true; ++version; clearCredential(); window.clearInterval(timer) })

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

async function issueCode() {
  const command = confirmation.value
  if (!command || !sms.value || requestingCode.value || confirming.value || submitting.value || retrySeconds.value || blocked.value) return
  requestingCode.value = true
  clearCredential()
  failure.value = ''
  const current = version
  try {
    const { pointId, expected, target, reason, requestId } = command
    const data = await securityRequest({ action:'controlSend', pointId, expected, target, reason, requestId })
    if (current !== version || confirmation.value !== command || invalidated.value) return
    challengeId.value = data.challengeId!
    expiresAt.value = Date.now() + data.expiresIn! * 1000
    retryAt.value = Date.now() + 60_000
  } catch (err) {
    if (current === version) failure.value = securityMessage(err)
  } finally {
    if (current === version) requestingCode.value = false
  }
}

async function send() {
  const command = confirmation.value
  now.value = Date.now()
  if (!command || !credentialReady.value || blocked.value || loading.value || requestingCode.value || confirming.value
    || submitting.value || uncertain.value || command.pointId !== selected.value) return
  // A code can arrive after the original sample expires. Re-read immediately
  // before submission and keep the confirmed intent and operation ID intact.
  const preparing = version
  confirming.value = true
  const ok = await refresh()
  if (preparing !== version) return
  confirming.value = false
  now.value = Date.now()
  const sample = remote.value
  if (!ok || !sample?.sampleTime || sample.value !== command.expected || blocked.value || !credentialReady.value
    || record.value || confirmation.value !== command || uncertain.value) return
  const proof: Verification = sms.value
    ? { method: 'sms', challengeId: challengeId.value, code: credential.value }
    : { method: 'password', password: credential.value }
  credential.value = ''
  const until = now.value + lookupMs
  const current = ++version
  submitting.value = true
  failure.value = ''
  let retryProof = false
  try {
    const result = await sendControl({ ...command, sampleTime: sample.sampleTime }, proof)
    if (current !== version) return
    setRecord(result)
    reason.value = ''
  } catch (err) {
    if (current !== version) return
    if (err instanceof SwitchError && err.status < 500) {
      failure.value = err.message
      retryProof = err.status === 403
    } else {
      unresolved.set(command.pointId, { requestId: command.requestId, target: command.target, until })
    }
  } finally {
    if (current === version) {
      if (!retryProof) confirmation.value = undefined
      submitting.value = false
      void refresh()
    }
  }
}
</script>

<template>
  <OpsDialog v-if="selected" :title="selected === switchList ? '开关列表' : '开关操作'" :subtitle="stationName + ' · 网关 ' + delivery?.gatewayId"
    :busy="submitting || requestingCode" v-slot="{ close: dismissDialog }" @close="selected = ''">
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
      <div v-if="writable && !record && !uncertain" class="scope-note">
        <ShieldCheck :size="16" />仅作用于网关模型，不下发现场设备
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
          <button type="button" class="ops-button" @click="dismissDialog">关闭</button>
          <button v-if="!waiting && writable" type="button" class="ops-button" @click="record = undefined; reason = ''; failure = ''; refresh()">新操作</button>
        </div>
      </template>

      <template v-else-if="confirmation">
        <div class="sim-confirm">
          <strong>请核对操作</strong>
          <div>操作原因　{{ confirmation.reason }}</div>
        </div>
        <label v-if="!sms && security?.passwordSet && !invalidated" class="ops-field">
          <span>操作密码</span>
          <input v-model="credential" type="password" maxlength="128" autocomplete="off" aria-label="操作密码"
            placeholder="输入操作密码" :disabled="submitting || confirming" />
        </label>
        <section v-else-if="sms && !invalidated" class="sms-check">
          <header><strong>短信验证</strong><span><Smartphone :size="15" />{{ security?.phone }}</span></header>
          <div class="sms-row">
            <label class="ops-field"><input v-model="credential" type="text" inputmode="numeric" maxlength="6" autocomplete="one-time-code"
              aria-label="短信验证码" placeholder="6 位短信验证码" :disabled="!codeSeconds || submitting || confirming || requestingCode" /></label>
            <button type="button" class="ops-button" :disabled="!!blocked || submitting || confirming || requestingCode || !!retrySeconds" @click="issueCode">
              {{ requestingCode ? '发送中…' : retrySeconds ? retrySeconds + ' 秒后重发' : challengeId ? '重新发送' : '发送验证码' }}
            </button>
          </div>
          <small v-if="challengeId">{{ codeSeconds ? '验证码已发送 · 剩余 ' + codeSeconds + ' 秒' : '验证码已过期，请重新发送。' }}</small>
        </section>
        <p v-if="blocked" class="ops-error" role="alert">{{ blocked }}</p>
        <div class="ops-line-actions">
          <button type="button" class="ops-button" :disabled="submitting || requestingCode || confirming" @click="confirmation = undefined">返回修改</button>
          <button type="button" class="ops-button ops-primary" :disabled="!!blocked || !credentialReady || loading || submitting || confirming || requestingCode" @click="send">
            {{ submitting ? '正在提交' : '确认' + switchState(confirmation.target) }}
          </button>
        </div>
      </template>

      <template v-else-if="!uncertain">
        <p v-if="blocked" class="sim-blocked" role="status">{{ blocked }}
          <a v-if="accessIssue" :href="settingsHref" @click="selected = ''">前往操作验证</a>
        </p>
        <template v-if="writable">
          <label class="ops-field"><span>操作原因</span>
            <input v-model="reason" maxlength="120" required :disabled="!!blocked || confirming" autocomplete="off" placeholder="填写本次操作原因" />
          </label>
          <div class="ops-line-actions">
            <button class="ops-button" type="button" @click="dismissDialog">取消</button>
            <button class="ops-button ops-primary" type="button" :disabled="!reason.trim() || !!blocked || loading || confirming" @click="prepare">核对操作</button>
          </div>
        </template>
      </template>

      <section class="sim-records" aria-label="开关操作记录">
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
.scope-note, .sms-check header span { display: flex; align-items: center; gap: 6px; font-size: 13px; color: var(--theme-text-muted); }
.scope-note svg { color: var(--theme-link); flex-shrink: 0; }
.sms-check { display: grid; gap: 8px; }
.sms-row { display: grid; grid-template-columns: minmax(0,1fr) auto; gap: 8px; }
.sim-blocked a { color: var(--theme-link); font-weight: 600; white-space: nowrap; }
.sms-row :is(label,input) { width: 100%; min-width: 0; }
@media (max-width: 450px) {
  .sim-switch-dialog input { font-size: 16px; }
  .sim-switch-dialog .ops-button { min-height: 40px; }
  .sms-row { grid-template-columns: minmax(0,1fr); }
}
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
