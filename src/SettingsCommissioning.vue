<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import { computed, inject, onBeforeUnmount, onMounted, ref, shallowRef, watch, type Ref } from 'vue'
import { Download, RefreshCw, Save } from 'lucide-vue-next'
import { checkResults, checkStation, decodeExceptions, decodeMappings, mappingIssues, maxMappings, newMapping,
  topicFor, trial, type CheckException, type CheckResult, type CheckStatus, type Mapping } from './commissioning'
import OpsDialog from './OpsDialog.vue'
import { deviceCode } from './deviceData'
import { downloadReportCsv } from './energy'
import { siteDateTime } from './energyCalendar'
import type { Point, Telemetry } from './model'
import { routeHref, useMonitorQuery, updateRouteQuery } from './navigation'
import { canOpen } from './permissions'
import { isValidPoint } from './pointDisplay'
import { currentStation, demoStation, liveStationName, projectName, stationName } from './projectProfile'
import { session } from './session'

const props = defineProps<{ view: 'commissioning' | 'checks' }>()
const telemetry = inject<Readonly<Ref<Telemetry | undefined>>>('receivedTelemetry')
const query = useMonitorQuery('settings')
const allowed = computed(() => canOpen('points'))
const frame = computed(() => allowed.value ? telemetry?.value : undefined)
const delivery = computed(() => frame.value?.delivery)
const gateway = computed(() => delivery.value?.gatewayId ?? '')
const points = computed(() => frame.value?.points ?? [])
const devices = computed(() => [...new Map(points.value.map(item => [deviceCode(item), item.device]))])
const selected = computed(() => points.value.find(item => item.id === draft.value.point))
const device = computed(() => draft.value.point.split('.')[0])
const available = computed(() => points.value.filter(item => deviceCode(item) === device.value))
const connection = computed(() => !frame.value ? '暂无快照' : !delivery.value ? '未提供网关信息' :
  !delivery.value.connected ? (delivery.value.sentAt ? '网关断联' : '等待首次上报') : frame.value.scenario === 'offline' ? '数据失效' : '网关在线')
const stamp = (time?: number | null) => time && Number.isFinite(time) && Math.abs(time) < 8e15 ? siteDateTime(time, true) : '—'

const key = computed(() => allowed.value ? ['huineng.mqtt.v1', projectName, session.value?.mode, session.value?.user?.id].map(value => encodeURIComponent(value ?? '')).join('/') : '')
const mappings = shallowRef<Mapping[]>([])
const draft = ref(newMapping())
const sampleTopic = ref('')
const payload = ref('')
const result = ref<ReturnType<typeof trial>>()
const message = ref('')
const storageError = ref('')
const file = ref<HTMLInputElement>()
const importStatus = ref('')
const removing = ref('')
const editing = computed(() => mappings.value.some(rule => rule.id === draft.value.id))
const issues = computed(() => mappingIssues(draft.value, mappings.value, points.value, gateway.value))
const snapshot = shallowRef<Telemetry>()
const checked = ref(0)
const station = computed(() => session.value?.mode === 'demo' ? stationName : liveStationName)
const exceptionKey = computed(() => {
  const owner = session.value?.mode === 'demo' ? 'demo' : session.value?.user?.id
  if (!owner || !key.value) return ''
  const site = session.value?.mode === 'demo' ? demoStation : currentStation
  return 'huineng.check-exceptions.v1/' + encodeURIComponent(site) + '/' + key.value
})
const exceptions = shallowRef<CheckException[]>([])
const exceptionError = ref('')
const exceptionMessage = ref('')
const editError = ref('')
const detail = shallowRef<CheckResult>()
const managing = ref(false)
const reason = ref('')
const category = ref('')
const level = ref('')
const status = ref<CheckStatus | ''>('')
const problemsOnly = computed({
  get: () => status.value === '需核对',
  set: value => { status.value = value ? '需核对' : '' },
})
const search = ref('')
const checks = computed(() => checkResults(checkStation(snapshot.value, mappings.value, !!storageError.value), exceptions.value))
const problems = computed(() => checks.value.filter(item => item.status === '需核对'))
const critical = computed(() => problems.value.filter(item => item.level === '关键').length)
const activeExceptions = computed(() => new Set(checks.value.flatMap(item => item.exception ? [item.exception.key] : [])))
const priority = (item: CheckResult) => item.level === '关键' ? 0 : item.status === '需核对' ? 1 : item.status === '已例外' ? 2 : 3
const ordered = computed(() => {
  const term = search.value.trim().toLowerCase()
  return checks.value.filter(item => (!status.value || item.status === status.value)
    && (!category.value || category.value === item.category) && (!level.value || item.level === level.value)
    && (!term || [item.name, item.detail, item.reason, item.exception?.reason, item.point].join(' ').toLowerCase().includes(term)))
    .sort((a, b) => priority(a) - priority(b))
})
function clearFilters() {
  level.value = category.value = search.value = status.value = ''
}

function readExceptions() {
  exceptionError.value = ''
  exceptions.value = []
  if (!exceptionKey.value) return
  try {
    exceptions.value = decodeExceptions(JSON.parse(localStorage.getItem(exceptionKey.value) ?? '[]'))
  } catch { exceptionError.value = '本机例外记录无法读取，已按原始结果显示，未应用例外。' }
}
function showDetail(item: CheckResult) {
  editError.value = reason.value = ''
  detail.value = item
}
function closeDialog() {
  detail.value = undefined
  managing.value = false
  editError.value = reason.value = ''
}
function updateException(cancel?: CheckException) {
  if (exceptionError.value || !exceptionKey.value) return
  const item = detail.value
  const text = reason.value.trim()
  let next: CheckException[]
  if (cancel) {
    if (!exceptions.value.includes(cancel)) return
    next = exceptions.value.filter(entry => entry.key !== cancel.key)
  } else {
    if (!item?.exceptionKey || item.level !== '提示' || item.status !== '需核对' || !checks.value.includes(item)) return
    if (!text || text.length > 200) { editError.value = '请填写例外原因，最多 200 个字。'; return }
    next = [...exceptions.value, { key: item.exceptionKey, title: item.name + (item.point ? ' · ' + item.point : '') + ' · ' + item.reason,
      reason: text, created: Date.now() }]
  }
  try {
    const stored = decodeExceptions(JSON.parse(localStorage.getItem(exceptionKey.value) ?? '[]'))
    if (JSON.stringify(stored) !== JSON.stringify(exceptions.value)) {
      exceptions.value = stored
      closeDialog()
      exceptionMessage.value = '例外记录已变更，请核对最新结果后重试。'
      return
    }
    localStorage.setItem(exceptionKey.value, JSON.stringify(next))
    exceptions.value = next
    exceptionMessage.value = cancel ? '已取消本机例外。' : '已记录本机例外，检查结果仍保留原始提示。'
    if (!managing.value || !next.length) closeDialog()
    editError.value = ''
  } catch { editError.value = '无法保存本机例外，请检查浏览器存储设置。' }
}

function inspect() {
  closeDialog()
  exceptionMessage.value = ''
  readExceptions()
  snapshot.value = frame.value
  checked.value = Date.now()
}
function sample() {
  sampleTopic.value = draft.value.topic
  const point = selected.value
  let field: unknown = point && isValidPoint(point) ? point.value : null
  for (const key of draft.value.field.split('.').reverse()) field = { [key]: field }
  payload.value = JSON.stringify(field, null, 2)
}
function choose(point?: Point) {
  if (!point) return
  const previous = selected.value
  draft.value = { ...draft.value, point: point.id, unit: point.unit, gateway: gateway.value,
    topic: !previous || draft.value.topic === topicFor(previous) ? topicFor(point) : draft.value.topic }
  sample()
}
function load(rule?: Mapping) {
  removing.value = ''
  const free = points.value.find(point => !mappings.value.some(item => item.point === point.id))
  draft.value = rule ? { ...rule } : newMapping(free ?? points.value[0], gateway.value)
  sample()
}
function read() {
  storageError.value = ''
  try {
    mappings.value = key.value ? decodeMappings(JSON.parse(localStorage.getItem(key.value) ?? '[]')) : []
  } catch {
    mappings.value = []
    storageError.value = '无法读取本机映射，已停止保存，请检查浏览器存储。'
  }
}
function persist(next: Mapping[]) {
  if (!key.value || storageError.value) return false
  try {
    localStorage.setItem(key.value, JSON.stringify(next))
    mappings.value = next
    return true
  } catch {
    message.value = '保存失败，请检查浏览器存储空间或权限。'
    return false
  }
}
function save() {
  if (issues.value.length) return
  if (!editing.value && mappings.value.length >= maxMappings) { message.value = '本机映射已达上限。'; return }
  const value = { ...draft.value, id: draft.value.id || crypto.randomUUID() }
  const next = editing.value ? mappings.value.map(item => item.id === value.id ? value : item) : [...mappings.value, value]
  if (persist(next)) {
    draft.value.id = value.id
    message.value = '已保存至本机。'
  }
}
function remove(rule: Mapping) {
  if (removing.value !== rule.id) { removing.value = rule.id; return }
  if (persist(mappings.value.filter(item => item.id !== rule.id))) {
    if (draft.value.id === rule.id) load()
    removing.value = ''
    message.value = '已移除本机映射。'
  }
}
function exportRules() {
  const url = URL.createObjectURL(new Blob([JSON.stringify(mappings.value, null, 2)], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'MQTT测点映射.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
async function importRules() {
  const upload = file.value?.files?.[0]
  if (!upload || !file.value) return
  file.value.value = ''
  const owner = key.value
  importStatus.value = ''
  try {
    if (upload.size > 1_000_000) throw new Error('文件不能超过 1 MB。')
    const rows = decodeMappings(JSON.parse(await upload.text()))
    if (!owner || owner !== key.value) return
    if (!rows.length || rows.length + mappings.value.length > maxMappings) throw new Error('文件为空或合并后超过 250 条。')
    const next = [...mappings.value]
    for (const [index, item] of rows.entries()) {
      const issues = mappingIssues({ ...item, id: '' }, next, points.value, gateway.value)
      if (issues.length) throw new Error('第 ' + (index + 1) + ' 条 ' + issues.join('；'))
      next.push({ ...item, id: crypto.randomUUID() })
    }
    if (persist(next)) {
      load(next[mappings.value.length - rows.length])
      importStatus.value = '已追加 ' + rows.length + ' 条本机映射。'
    }
  } catch (error) {
    importStatus.value = '未导入。' + (error instanceof SyntaxError ? 'JSON 格式错误。' : error instanceof Error ? error.message : '文件读取失败。')
  }
}
function exportChecks() {
  downloadReportCsv([['站点', '网关', '检查时间（北京）', '采样时间（北京）', '类别', '名称', '对象', '级别', '状态', '结果', '配置说明', '处理建议', '本机例外原因', '例外登记时间（北京）'],
    ...ordered.value.map(item => [station.value, snapshot.value?.delivery?.gatewayId ?? null, stamp(checked.value), stamp(snapshot.value?.timestamp),
      item.category, item.name, item.detail, item.level, item.status, item.reason || '未发现异常', item.description, item.advice,
      item.exception?.reason ?? null, item.exception ? stamp(item.exception.created) : null])],
    '配置检查.csv')
}
function openRule(id?: string) {
  updateRouteQuery({ tab: 'commissioning', mapping: id ?? null }, { replace: false })
}
function sync(event: StorageEvent) {
  if (props.view === 'checks' && (event.key === exceptionKey.value || !event.key)) {
    closeDialog()
    readExceptions()
    exceptionMessage.value = '已同步其他页面的例外记录。'
  }
  if (event.key === key.value || !event.key) {
    read()
    load()
    if (props.view === 'checks') inspect()
    message.value = '本机映射已在其他页面变更，已重新读取。'
  }
}
watch([draft, payload, sampleTopic], () => { result.value = undefined; message.value = '' }, { deep: true, flush: 'sync' })
watch(key, () => { read(); load(); closeDialog(); clearFilters(); snapshot.value = undefined; importStatus.value = '' }, { immediate: true })
watch([() => props.view, () => query.value.get('mapping'), () => points.value.length > 0, key, gateway, () => delivery.value?.connected,
  () => frame.value?.scenario === 'offline'], ([view, id, ready]) => {
  if (view === 'checks') { inspect(); return }
  closeDialog()
  if (ready) {
    const rule = mappings.value.find(item => item.id === id)
    if (rule || !draft.value.point) load(rule)
  }
}, { immediate: true })
onMounted(() => window.addEventListener('storage', sync))
onBeforeUnmount(() => window.removeEventListener('storage', sync))
</script>

<template>
  <div v-if="allowed" class="commission" :class="{ checks: view === 'checks' }">
    <p v-if="storageError" class="warning" role="alert">{{ storageError }}</p>
    <template v-if="view === 'commissioning'">
      <section class="business-surface">
        <header><h2>采集通道</h2><span :class="{ warning: connection !== '网关在线' }">{{ connection }}</span></header>
        <dl class="channel-data">
          <div><dt>网关标识</dt><dd>{{ gateway || '—' }}</dd></div>
          <div><dt>数据来源</dt><dd>{{ delivery?.mode === 'simulation' ? '网关生成' : delivery?.mode === 'ingest' ? '设备上报' : '未提供' }}</dd></div>
          <div><dt>周期 / 超时</dt><dd>{{ delivery ? delivery.intervalMs + ' / ' + delivery.staleMs + ' ms' : '—' }}</dd></div>
          <div><dt>最近接收 · 北京时间</dt><dd>{{ stamp(delivery?.lastReceivedAt) }}</dd></div>
          <div><dt>接收帧数</dt><dd>{{ delivery?.frames ?? '—' }}</dd></div>
          <div><dt>设备 / 测点</dt><dd>{{ devices.length }} / {{ points.length }}</dd></div>
        </dl>
      </section>
      <div class="commission-grid">
        <section class="business-surface">
          <header><h2>MQTT 测点映射</h2><button type="button" class="link" :disabled="!points.length" @click="load()">新建映射</button></header>
          <form class="edit" @submit.prevent="save">
            <label>目标设备<select :value="device" aria-label="目标设备" @change="choose(points.find(item => deviceCode(item) === ($event.target as HTMLSelectElement).value))">
              <option v-if="!available.length" :value="device">{{ device || '暂无设备' }}</option>
              <option v-for="[id, name] in devices" :key="id" :value="id">{{ name }} · {{ id }}</option>
            </select></label>
            <label>目标测点<select :value="draft.point" aria-label="目标测点" @change="choose(points.find(item => item.id === ($event.target as HTMLSelectElement).value))">
              <option v-if="!selected" :value="draft.point">{{ draft.point || '暂无测点' }}</option>
              <option v-for="item in available" :key="item.id" :value="item.id">{{ item.name }} · {{ item.id }}</option>
            </select></label>
            <label>映射主题<input v-model="draft.topic" maxlength="256" required /></label>
            <label>JSON 字段路径<input v-model.trim="draft.field" maxlength="128" placeholder="data.power" required /></label>
            <label>倍率<input v-model.number="draft.factor" type="number" step="any" required /></label>
            <label>偏移<input v-model.number="draft.offset" type="number" step="any" required /></label>
            <div class="wide line"><span>换算值 = 原值 × 倍率 + 偏移 · {{ draft.unit || '无单位' }}</span>
              <button class="button primary" type="submit" :disabled="!!issues.length || !!storageError"><Save :size="15" />{{ editing ? '更新映射' : '保存映射' }}</button>
            </div>
            <p v-if="issues.length" class="wide warning" role="status">{{ issues.join('；') }}
              <button v-if="selected && (draft.gateway !== gateway || draft.unit !== selected.unit)" type="button" class="link" @click="draft.gateway = gateway; draft.unit = selected.unit">按当前点表重新绑定</button>
            </p>
            <p v-if="message" class="wide" role="status">{{ message }}</p>
          </form>
        </section>
        <section class="business-surface">
          <header><h2>样报文解析</h2><button type="button" class="link" :disabled="!selected || !isValidPoint(selected) || !!issues.length" @click="sample">用当前读数作原值</button></header>
          <form class="edit" @submit.prevent="result = trial(draft, sampleTopic, payload)">
            <label class="wide">发布主题<input v-model="sampleTopic" maxlength="256" /></label>
            <label class="wide">JSON 样报文<textarea v-model="payload" rows="5" maxlength="65536" spellcheck="false" placeholder="请输入 JSON 对象"></textarea></label>
            <div class="wide line"><span>本机校验 · 无连接及下发</span>
              <button class="button outline" type="submit" :disabled="!!issues.length">解析报文</button>
            </div>
            <p v-if="result" class="wide result" :class="{ warning: result.error }" role="status">
              <template v-if="result.error">{{ result.error }}</template>
              <template v-else>原值 {{ result.raw }} → {{ draft.point }} <strong>{{ result.value }} {{ draft.unit }}</strong></template>
            </p>
          </form>
        </section>
      </div>
      <section class="business-surface">
        <header><h2>本机映射 · {{ mappings.length }}</h2>
          <div class="actions">
            <a class="link" :href="routeHref('settings', { tab: 'checks' })">配置检查</a>
            <input ref="file" type="file" hidden accept=".json,application/json" aria-label="选择映射文件" @change="importRules" />
            <button type="button" class="button outline" :disabled="!!storageError || !points.length" @click="file?.click()">导入 JSON</button>
            <button type="button" class="button outline" :disabled="!mappings.length" @click="exportRules"><Download :size="15" />导出 JSON</button>
          </div>
        </header>
        <p v-if="importStatus" class="notice" role="status">{{ importStatus }}</p>
        <div v-if="mappings.length" class="scroll">
          <table class="technical-table"><thead><tr><th>主题</th><th>字段</th><th>目标测点</th><th>单位</th><th>倍率 / 偏移</th><th>操作</th></tr></thead>
            <tbody><tr v-for="rule in mappings" :key="rule.id">
              <td data-label="主题">{{ rule.topic }}</td><td data-label="字段">{{ rule.field }}</td><td data-label="目标测点">{{ rule.point }}</td><td data-label="单位">{{ rule.unit || '无' }}</td>
              <td data-label="倍率 / 偏移">{{ rule.factor }} / {{ rule.offset }}</td>
              <td><div class="actions">
                <button type="button" class="link" @click="load(rule)">载入</button>
                <button type="button" class="link" @click="load({ ...rule, id: '' })">复制</button>
                <button type="button" class="link" @click="remove(rule)">{{ removing === rule.id ? '确认移除' : '移除' }}</button>
                <button v-if="removing === rule.id" type="button" class="link" @click="removing = ''">取消</button>
              </div></td>
            </tr></tbody>
          </table>
        </div>
        <p v-else class="notice">映射未保存 · 本机按站点和账号保存规则，不留样报文</p>
      </section>
    </template>
    <template v-else>
      <section class="business-surface">
        <header><h2>配置检查 · {{ station }}</h2>
          <div class="actions">
            <span>检查于 {{ stamp(checked) }}</span>
            <button type="button" class="button outline" :disabled="!exceptions.length" @click="managing = true">例外管理 ({{ exceptions.length }})</button>
            <button type="button" class="button outline" @click="inspect"><RefreshCw :size="15" />重新检查</button>
            <button type="button" class="button outline" :disabled="!ordered.length" @click="exportChecks"><Download :size="15" />导出筛选结果</button>
          </div>
        </header>
        <dl class="channel-data">
          <div><dt>点表快照 · 北京时间</dt><dd>{{ stamp(snapshot?.timestamp) }}</dd></div>
          <div><dt>测点 / 本机映射</dt><dd>{{ snapshot?.points.length ?? 0 }} / {{ storageError ? '—' : mappings.length }}</dd></div>
          <div><dt>需核对</dt><dd :class="{ warning: problems.length }">{{ problems.length }} 项 · 关键 {{ critical }} 项</dd></div>
          <div><dt>通过 / 已例外</dt><dd>{{ checks.length - problems.length - activeExceptions.size }} / {{ activeExceptions.size }}</dd></div>
        </dl>
        <p v-if="exceptionError || exceptionMessage" class="check-message" :class="{ warning: exceptionError }"
          :role="exceptionError ? 'alert' : 'status'">{{ exceptionError || exceptionMessage }}</p>
      </section>
      <section class="business-surface">
        <header>
          <div class="actions check-filters">
            <select v-model="status" aria-label="检查状态"><option value="">全部状态</option><option>需核对</option><option>已例外</option><option>通过</option></select>
            <select v-model="level" aria-label="检查级别"><option value="">全部级别</option><option>关键</option><option>提示</option><option>正常</option></select>
            <select v-model="category" aria-label="检查类别"><option value="">全部类别</option><option>通道</option><option>点表</option><option>映射</option></select>
            <input v-model="search" type="search" aria-label="搜索检查结果" placeholder="名称、编号、问题或例外原因" />
            <label><input v-model="problemsOnly" type="checkbox" />仅看需核对</label>
            <button v-if="level || status || category || search" type="button" class="link" @click="clearFilters">重置筛选</button>
          </div>
          <span>{{ ordered.length }} / {{ checks.length }} 项 · 关键优先</span>
        </header>
        <div class="scroll check-scroll" tabindex="0" role="region" aria-label="配置检查结果">
          <table class="check-table"><thead><tr><th>级别</th><th>类别</th><th>检查项</th><th>对象与快照值</th><th>状态</th><th>检查结果</th><th>操作</th></tr></thead>
            <tbody><tr v-for="(item, index) in ordered" :key="index">
              <td :class="{ critical: item.level === '关键', warning: item.level === '提示' }">{{ item.level }}</td>
              <td>{{ item.category }}</td><td><SearchHit :text="item.name" :query="search" /></td><td><SearchHit :text="item.detail" :query="search" /></td>
              <td :class="{ warning: item.status === '需核对' }">{{ item.status }}</td>
              <td><SearchHit :text="item.reason || '未发现异常'" :query="search" /><small v-if="item.exception">例外原因　<SearchHit :text="item.exception.reason" :query="search" /></small></td>
              <td><div class="actions">
                <button type="button" class="link" @click="showDetail(item)">详情</button>
                <a v-if="item.category === '点表'" class="link" :href="routeHref('points', { point: item.point })">看测点</a>
                <button v-else type="button" class="link" @click="openRule(item.mapping)">{{ item.category === '通道' ? '看通道' : '调试映射' }}</button>
              </div></td>
            </tr></tbody>
          </table>
          <p v-if="!ordered.length" class="notice">没有符合筛选条件的检查项。</p>
        </div>
        <p class="foot check-note">离线检查 · MQTT 连通性未核验 · 例外按站点和账号保存在本机</p>
      </section>
      <OpsDialog v-if="detail" title="检查详情" :subtitle="station + ' · ' + detail.category + ' · ' + detail.level + ' · ' + detail.status" @close="closeDialog">
        <div class="check-detail">
          <h3>{{ detail.name }}</h3>
          <dl><dt>检查对象</dt><dd>{{ detail.detail }}</dd>
            <dt>快照时间</dt><dd>{{ stamp(snapshot?.timestamp) }} · 北京时间</dd>
            <dt>检查结果</dt><dd :class="{ critical: detail.level === '关键' }">{{ detail.reason || '未发现异常' }}</dd>
            <dt>配置说明</dt><dd>{{ detail.description }}</dd>
            <dt>处理建议</dt><dd>{{ detail.advice }}</dd>
          </dl>
          <p v-if="detail.level === '关键'" class="warning">关键项不可设为例外</p>
          <template v-else-if="detail.exception">
            <p>例外原因　{{ detail.exception.reason }}</p>
            <p class="foot">记录于 {{ stamp(detail.exception.created) }}，仅对当前浏览器、站点和账号生效。</p>
            <div class="ops-form-actions">
              <button type="button" class="ops-button" @click="updateException(detail.exception)">取消例外</button>
            </div>
          </template>
          <form v-else-if="detail.exceptionKey && exceptionKey && !exceptionError" class="ops-form" @submit.prevent="updateException()">
            <label class="ops-field ops-full"><span>例外原因</span>
              <textarea v-model="reason" rows="2" maxlength="200" required placeholder="说明该提示不适用的原因，勿填写密码或密钥"></textarea>
            </label>
            <p class="foot ops-full">仅本机记录 · CSV 包含原始问题及原因</p>
            <div class="ops-form-actions ops-full"><button type="submit" class="ops-button ops-primary">设为例外</button></div>
          </form>
          <p v-if="editError" role="alert" class="ops-error">{{ editError }}</p>
        </div>
      </OpsDialog>
      <OpsDialog v-else-if="managing" title="例外管理" :subtitle="station + ' · 当前浏览器与账号'" @close="closeDialog">
        <p class="foot">例外仅适用于同一网关的同一非关键问题。</p>
        <article v-for="entry in exceptions" :key="entry.key" class="check-exception">
          <div class="line"><strong>{{ entry.title }}</strong>
            <button type="button" class="link" @click="updateException(entry)">取消例外</button>
          </div>
          <p>{{ entry.reason }}</p>
          <span class="foot">{{ stamp(entry.created) }} · {{ activeExceptions.has(entry.key) ? '已生效' : '当前不适用' }}</span>
        </article>
        <p v-if="editError" role="alert" class="ops-error">{{ editError }}</p>
      </OpsDialog>
    </template>
  </div>
  <p v-else role="status">当前账号无权查看站点点表。</p>
</template>

<style scoped src="./settings-commissioning.css"></style>
