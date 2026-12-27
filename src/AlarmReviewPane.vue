<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { ArrowRight, ClipboardPlus, RotateCw } from 'lucide-vue-next'
import CompareChart from './CompareChart.vue'
import AlarmCapture from './AlarmCapture.vue'
import { alarmLevelNames } from './alarmLevels'
import { alarmDuration, alarmTime, alarmTimeline, alarmType, alarmTypeNames, analyseAlarm, readingsAround, replayRequestEnd,
  replaySamples, replayWindow, type ReplaySize } from './alarmAnalysis'
import { queryStep } from './dataQuery'
import { primaryPower } from './stationDefaults'
import { followLink, routeHref } from './navigation'
import { allows, canOpen, canReadHistory } from './permissions'
import { apiFetch } from './session'
import { useMonitoringFeed, type AlarmEvent } from './useMonitoringFeed'
import { workOrderHref, type AlarmDetails, type WorkDetails } from './useOperations'
import type { Point } from './model'

const props = defineProps<{ mode: 'replay' | 'faults'; events: AlarmEvent[]; points: Point[]; caseId?: string; now: number;
  chooseHref: (id: string) => string; dispositionHref: (id: string, makeOrder?: boolean) => string }>()
const emit = defineEmits<{ choose: [id: string]; disposition: [event: MouseEvent, id: string, makeOrder?: boolean] }>()

const openId = computed(() => props.caseId || props.events[0]?.id || '')
const summary = computed(() => props.events.find(event => event.id === openId.value))
const detailURL = computed(() => openId.value && allows('alarms.view') ? `/api/alarm?id=${encodeURIComponent(openId.value)}` : '')
const { data: detail, error: detailError, pending: detailPending } = useMonitoringFeed<AlarmDetails>(detailURL)
const currentDetail = computed(() => detail.value?.id === openId.value ? detail.value : undefined)
const selected = computed(() => currentDetail.value ?? summary.value)
const canReadWork = computed(() => allows('workorders.view'))
const orderURL = computed(() => {
  const orderId = selected.value?.workOrderId
  return props.mode === 'replay' && canReadWork.value && orderId ? `/api/workorders?id=${encodeURIComponent(orderId)}` : ''
})
const { data: linkedOrder, error: orderError } = useMonitoringFeed<WorkDetails>(orderURL)
const currentWork = computed(() => linkedOrder.value?.alarmId === selected.value?.id && linkedOrder.value?.id === selected.value?.workOrderId ? linkedOrder.value : undefined)
const facts = computed(() => selected.value ? analyseAlarm(selected.value, props.events, props.now) : undefined)
const timeline = computed(() => selected.value ? alarmTimeline(selected.value, currentDetail.value, currentWork.value) : [])

const hours = ref<ReplaySize>(1)
const selectedPoint = ref('')
const revision = ref(0)
const history = shallowRef<ReturnType<typeof replaySamples>>()
const historyState = ref<'idle' | 'loading' | 'ready' | 'empty' | 'outside' | 'unavailable'>('idle')
const historySource = ref('')
const analogAccess = computed(canReadHistory)
const eventTime = computed(() => selected.value?.start)
const relatedPoints = computed(() => {
  if (!selected.value || !analogAccess.value) return []
  if (selected.value.pointId === null) return props.points.filter(point => point.unit && !point.id.endsWith('.s'))
  const target = selected.value
  return props.points.filter(point => point.id === target.pointId || (point.device === target.device && point.unit))
})
const point = computed(() => relatedPoints.value.find(item => item.id === selectedPoint.value) ??
  relatedPoints.value.find(item => item.id === selected.value?.pointId) ??
  relatedPoints.value.find(item => item.id === primaryPower) ?? relatedPoints.value[0])
const chartWindow = computed(() => eventTime.value !== undefined ? replayWindow(eventTime.value, hours.value) : undefined)
const series = computed(() => point.value && history.value ? [{ id: point.value.id, name: point.value.name, color: 'var(--theme-chart-primary)', dash: '',
  samples: history.value.display }] : [])
const sampleReadings = computed(() => eventTime.value !== undefined && history.value ? readingsAround(history.value.samples, eventTime.value, hours.value) : [])
const markers = computed(() => {
  const event = selected.value
  return event ? [{ time: event.start, label: '发生' }, ...(event.end !== null ? [{ time: event.end, label: event.closedManually ? '人工结束' : '恢复' }] : [])] : []
})
const chartNotice = computed(() => {
  if (!analogAccess.value) return '当前账号没有历史测点查看权限。'
  if (!point.value) return selected.value?.pointId ? '此告警没有可查询的相关测点。' : '暂无站级参考测点。'
  if (historyState.value === 'outside') return '事发时段超出当前历史保留范围。'
  if (historyState.value === 'unavailable') return '暂时无法读取事发时段的历史数据。'
  if (historyState.value === 'empty') return '事发时段没有有效采样。'
  return ''
})

watch(openId, () => { selectedPoint.value = '' })
watch([() => props.mode, eventTime, () => point.value?.id, hours, analogAccess, revision], async ([mode, time, pointId, width, permitted], _, cleanup) => {
  history.value = undefined
  historySource.value = ''
  historyState.value = 'idle'
  const chosen = point.value
  if (mode !== 'replay' || time === undefined || !permitted || !pointId || !chosen) return
  const range = replayWindow(time, width)
  const end = replayRequestEnd(range, width, Date.now() - 1000)
  if (end === undefined) { historyState.value = 'outside'; return }
  const controller = new AbortController()
  cleanup(() => controller.abort())
  historyState.value = 'loading'
  const params = new URLSearchParams({ point: pointId, hours: String(width), end: String(end) })
  try {
    const response = await apiFetch('/api/history?' + params, { cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8500)]) })
    if (!response.ok) throw new Error()
    const payload = await response.json() as { point: string; unit: string; source?: string; samples?: unknown; stepMs?: number; transport?: string }
    if (controller.signal.aborted) return
    if (payload.point !== pointId || payload.unit !== chosen.unit || !Array.isArray(payload.samples)) throw new Error()
    const read = replaySamples(payload.samples, range, width, payload)
    history.value = read
    historySource.value = payload.source === 'simulation' ? '网关历史' : payload.source ? '站点历史' : '来源未标注'
    historyState.value = read.valid ? 'ready' : 'empty'
  } catch {
    if (!controller.signal.aborted) historyState.value = 'unavailable'
  }
}, { immediate: true })

const formatValue = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 })
const pickLabel = (event: AlarmEvent) => `${event.device} · ${event.message} · ${alarmTime(event.start).slice(0, 11)}`
const readLabel = (input?: number | null) => input == null ? '缺测' : point.value?.id.endsWith('.s') ? (input === 0 ? '分位' : input === 1 ? '合位' : formatValue.format(input)) :
  `${formatValue.format(input)}${point.value?.unit ? ' ' + point.value.unit : ''}`
const linkToOrder = (event: AlarmEvent) => event.workOrderId ? workOrderHref(event.workOrderId, event.device) : ''
const deviceHistory = (event: AlarmEvent) => routeHref('alarms', { device: event.device })
</script>

<template>
  <div class="alarm-analysis-content">
    <div class="business-surface alarm-analysis-select">
      <label>告警<select :value="openId" :disabled="!openId && !events.length" @change="emit('choose', ($event.target as HTMLSelectElement).value)">
        <option v-if="!openId" value="">暂无告警</option>
        <option v-if="openId && !summary" :value="openId">{{ selected ? pickLabel(selected) : openId }}</option>
        <option v-for="event in events" :key="event.id" :value="event.id">{{ pickLabel(event) }}</option>
      </select></label>
    </div>
    <div v-if="!selected" class="business-surface alarm-analysis-empty" role="status">
      {{ detailPending ? '正在读取告警…' : detailError ? '无法读取该告警。' : '暂无可分析的告警。' }}
    </div>
    <template v-else>
      <section class="business-surface alarm-analysis-surface" aria-labelledby="alarm-case-title">
        <header class="alarm-analysis-head alarm-case-header">
          <div><span class="alarm-level-tag" :data-alarm-level="selected.level">{{ alarmLevelNames[selected.level] }}</span>
            <h2 id="alarm-case-title">{{ selected.message }}</h2></div>
          <div class="alarm-case-actions">
            <a class="button outline" :href="dispositionHref(selected.id)" @click="emit('disposition', $event, selected.id)">处置详情</a>
            <a v-if="selected.workOrderId && canReadWork" class="button outline" :href="linkToOrder(selected)" @click="followLink($event, linkToOrder(selected))">查看工单<ArrowRight :size="15" aria-hidden="true" /></a>
            <a v-else-if="!selected.workOrderId && allows('workorders.manage')" class="button outline" :href="dispositionHref(selected.id, true)"
              @click="emit('disposition', $event, selected.id, true)"><ClipboardPlus :size="15" aria-hidden="true" />创建工单</a>
          </div>
        </header>
        <dl class="alarm-case-meta">
          <div><dt>设备 / 测点</dt><dd>{{ selected.device }}<span v-if="selected.pointId"> · {{ selected.pointId }}</span></dd></div>
          <div><dt>发生时刻</dt><dd>{{ alarmTime(selected.start) }}</dd></div>
          <div><dt>{{ selected.closedManually ? '人工结束' : '恢复时刻' }}</dt><dd>{{ selected.end === null ? '未恢复' : alarmTime(selected.end) }}</dd></div>
          <div><dt>持续时间</dt><dd>{{ alarmDuration(facts?.duration ?? null) }}</dd></div>
        </dl>
      </section>
      <template v-if="mode === 'replay'">
        <AlarmCapture v-if="selected.pointId && analogAccess && allows('alarms.view') && allows('analysis.view') && canOpen('history')"
          :key="[selected.id, selected.pointId, selected.start].join(':')" :alarm-id="selected.id"
          :point="selected.pointId" :trigger-at="selected.start" />
        <section class="business-surface alarm-analysis-surface alarm-replay-chart" aria-labelledby="alarm-replay-chart-title">
          <header class="alarm-analysis-head"><h2 id="alarm-replay-chart-title">事发前后读数</h2>
            <div v-if="analogAccess" class="alarm-case-actions">
              <label v-if="relatedPoints.length">{{ selected.pointId ? '相关测点' : '站级参考' }}<select :value="point?.id ?? ''" @change="selectedPoint = ($event.target as HTMLSelectElement).value">
                <option v-for="item in relatedPoints" :key="item.id" :value="item.id">{{ item.name }} · {{ item.id }}</option>
              </select></label>
              <div v-if="point" class="business-segments" role="group" aria-label="追忆时窗">
                <button type="button" :aria-pressed="hours === 1" @click="hours = 1">前后 30 分钟</button>
                <button type="button" :aria-pressed="hours === 6" @click="hours = 6">前后 3 小时</button>
              </div>
              <button v-if="point" type="button" class="button outline" aria-label="刷新历史读数" :disabled="historyState === 'loading'" @click="revision++"><RotateCw :size="14" aria-hidden="true" /></button>
            </div>
          </header>
          <p v-if="chartNotice" class="alarm-analysis-notice" role="status">{{ chartNotice }}</p>
          <template v-else-if="point && chartWindow">
            <CompareChart :series="series" :hours="hours" :unit="point.unit || '状态'" :window="chartWindow" :sample-interval="queryStep(hours)" :markers="markers"
              time-zone="Asia/Shanghai" label="事发前后读数" empty="事发时段没有有效采样" :loading-message="historyState === 'loading' ? '正在读取事发历史' : undefined" />
            <footer v-if="history" class="alarm-replay-footer">
              <span>{{ historySource }} · 北京时间</span><span>有效样本 {{ history.valid }}</span><span v-if="history.gaps">缺测段 {{ history.gaps }}</span>
              <span v-for="(reading, index) in sampleReadings" :key="index">发生{{ index ? '后' : '前' }} <strong>{{ readLabel(reading?.value) }}</strong>
                <time v-if="reading" :datetime="new Date(reading.time).toISOString()">{{ alarmTime(reading.time) }}</time></span>
            </footer>
          </template>
        </section>
        <section class="business-surface alarm-analysis-surface" aria-labelledby="alarm-timeline-title">
          <header class="alarm-analysis-head"><h2 id="alarm-timeline-title">事件时序</h2><span>北京时间</span></header>
          <ol class="alarm-timeline">
            <li v-for="(item, index) in timeline" :key="`${item.type}-${item.time}-${index}`" :data-event="item.type">
              <time :datetime="new Date(item.time).toISOString()">{{ alarmTime(item.time) }}</time>
              <div><strong>{{ item.label }}</strong><small v-if="item.actor">{{ item.actor }}</small><p v-if="item.text">{{ item.text }}</p></div>
            </li>
          </ol>
          <p v-if="detailError || orderError" class="alarm-analysis-notice" role="status">{{ orderError ? '关联工单记录暂时不可用。' : '人工处置记录暂时不可用。' }}</p>
        </section>
      </template>
      <template v-else-if="facts">
        <dl class="alarm-analysis-metrics" aria-label="故障关联指标">
          <div><dt>前后 15 分钟告警</dt><dd><strong>{{ facts.nearby.length }}</strong></dd></div>
          <div><dt>时段重叠</dt><dd><strong>{{ facts.overlap }}</strong></dd></div>
          <div><dt>同测点复发</dt><dd><strong>{{ facts.repeated.length }}</strong></dd></div>
          <div><dt>同期其他设备</dt><dd><strong>{{ facts.associatedDevices.length }}</strong></dd></div>
        </dl>
        <div class="alarm-fault-grid">
          <section class="business-surface alarm-analysis-surface" aria-labelledby="alarm-nearby-title">
            <header class="alarm-analysis-head"><h2 id="alarm-nearby-title">同期告警</h2><span>前后 15 分钟</span></header>
            <ul v-if="facts.nearby.length" class="alarm-related-list">
              <li v-for="event in facts.nearby" :key="event.id"><a class="detail-link" data-quiet :href="chooseHref(event.id)" @click="followLink($event, chooseHref(event.id))">{{ event.message }}</a>
                <span>{{ event.device }} · <time :datetime="new Date(event.start).toISOString()">{{ alarmTime(event.start) }}</time></span></li>
            </ul>
            <p v-else class="alarm-analysis-notice">此时段无其他告警。</p>
          </section>
          <section class="business-surface alarm-analysis-surface" aria-labelledby="alarm-repeat-title">
            <header class="alarm-analysis-head"><h2 id="alarm-repeat-title">重复发生</h2><span>同设备 · 同测点 · {{ alarmTypeNames[alarmType(selected)] }}</span></header>
            <ul v-if="facts.repeated.length" class="alarm-related-list">
              <li v-for="event in facts.repeated" :key="event.id"><a class="detail-link" data-quiet :href="chooseHref(event.id)" @click="followLink($event, chooseHref(event.id))">{{ event.message }}</a>
                <span>{{ event.end === null ? '未恢复' : alarmDuration(event.end - event.start) }} · <time :datetime="new Date(event.start).toISOString()">{{ alarmTime(event.start) }}</time></span></li>
            </ul>
            <p v-else class="alarm-analysis-notice">当前记录内无重复告警。</p>
          </section>
        </div>
        <section v-if="facts.associatedDevices.length" class="business-surface alarm-analysis-surface" aria-labelledby="alarm-devices-title">
          <header class="alarm-analysis-head"><h2 id="alarm-devices-title">同期相关设备</h2></header>
          <ul class="alarm-related-devices"><li v-for="item in facts.associatedDevices" :key="item.key">
            <a class="detail-link" :href="deviceHistory({ ...selected, device: item.key })">{{ item.label }}</a><span>{{ item.count }} 条</span>
          </li></ul>
        </section>
      </template>
    </template>
  </div>
</template>
