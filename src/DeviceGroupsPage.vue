<script setup lang="ts">
import { dismissModal } from './dialogMotion'
import { vRowSelection } from './rowSelection'
import SearchHit from './SearchHit.vue'
import './business-page.css'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { ArrowLeft, Building2, Folder, FolderPlus, Layers, Pencil, Plus, Radio, Search, Trash2, X } from 'lucide-vue-next'
import CompareChart from './CompareChart.vue'
import OpsDialog from './OpsDialog.vue'
import { deviceStatusLabel } from './deviceData'
import { alarmStateLabel } from './alarmLevels'
import { groupKinds, isReadable, monitorDevices, summarizeGroup, unresolvedDevice, type GroupKind, type MonitoredDevice } from './deviceGroups'
import type { Point } from './model'
import { followLink, routeHref, updateRouteQuery, useMonitorQuery } from './navigation'
import { allows, canReadHistory } from './permissions'
import { isEnergyProject, isSolarProject } from './projectProfile'
import { primaryDevice } from './stationDefaults'
import { session } from './session'
import { currentDeviceGroupScope, useDeviceGroups } from './useDeviceGroups'
import { stamp, useAlarmFeed, useMonitoringFeed, type HistoryFeed } from './useMonitoringFeed'
import { formatTime, formatValue, qualityText } from './useWorkbench'

const props = defineProps<{ points: Point[]; timestamp?: number; telemetryError: boolean }>()
const query = useMonitorQuery()
const scope = computed(() => currentDeviceGroupScope(session.value))
const { groups, error, revision, temporary, save } = useDeviceGroups(scope)
const catalogue = computed(() => monitorDevices(props.points, props.telemetryError))
const devicesByCode = computed(() => new Map(catalogue.value.map(device => [device.code, device])))
const assigned = computed(() => new Set(groups.value.flatMap(group => [...group.members])))
const groupId = computed(() => query.value.get('group') || '')
const activeGroup = computed(() => groups.value.find(group => group.id === groupId.value))
const groupLabel = computed(() => activeGroup.value?.name ?? (groupId.value === 'ungrouped' ? '未分组' : '全部设备'))
const groupDevices = computed(() => activeGroup.value
  ? activeGroup.value.members.map(code => devicesByCode.value.get(code) ?? unresolvedDevice(code))
  : groupId.value === 'ungrouped' ? catalogue.value.filter(device => !assigned.value.has(device.code)) : catalogue.value)
const summary = computed(() => summarizeGroup(groupDevices.value, props.telemetryError, isSolarProject ? 'solar' : isEnergyProject ? primaryDevice : undefined))
const powerLabel = isEnergyProject ? (isSolarProject ? '光伏出力' : '充放电功率') : '组内支路功率'
const kinds: GroupKind[] = ['area', 'purpose']
const filters = { all: '全部状态', online: '在线', offline: '离线', alarm: '异常', unknown: '未知' } as const
type StatusFilter = keyof typeof filters
const status = computed<StatusFilter>({
  get: () => Object.hasOwn(filters, query.value.get('status') ?? 'all') ? (query.value.get('status') ?? 'all') as StatusFilter : 'all',
  set: value => updateRouteQuery({ status: value === 'all' ? null : value }),
})
const search = computed({
  get: () => query.value.get('q') ?? '',
  set: value => updateRouteQuery({ q: value || null }),
})
const displayed = computed(() => {
  const keyword = search.value.trim().toLocaleLowerCase('zh-CN')
  return groupDevices.value.filter(device =>
    (!keyword || (device.name + ' ' + device.code).toLocaleLowerCase('zh-CN').includes(keyword)) &&
    (status.value === 'all' || (status.value === 'alarm' ? device.alarms.length > 0 : device.status === status.value)),
  )
})
const emptyGroupMessage = computed(() => {
  if (groupDevices.value.length) return '没有符合筛选条件的设备。'
  if (activeGroup.value) return '此分组尚未添加设备。'
  if (props.telemetryError) return '采集连接中断，暂时无法读取设备。'
  if (!props.timestamp) return '正在读取设备…'
  if (groupId.value === 'ungrouped' && catalogue.value.length) return '台账设备均已分组。'
  return '暂无设备数据。'
})
const selected = ref(new Set<string>())
const displayedSelected = computed(() => displayed.value.filter(device => selected.value.has(device.code)).length)
const allSelected = computed(() => !!displayed.value.length && displayedSelected.value === displayed.value.length)
const selectionMode = computed(() => selected.value.size > 0)
const otherGroups = computed(() => groups.value.filter(group => group.id !== activeGroup.value?.id))
const storedHref = () => routeHref('device-groups', query.value)
const detailsHref = (device: MonitoredDevice) => routeHref('device', { device: device.code, from: storedHref() })
const canSeeAlarms = computed(() => allows('alarms.view'))
const canConfigureRules = computed(() => allows('alarms.manage'))
const canOpenDashboard = computed(() => allows('monitor.view'))
const rulesHref = (device: MonitoredDevice) => routeHref('automation', {
  new: '1', device: device.name, point: inspectorTab.value === 'trend' ? selectedTrendPoint.value?.id : preferredPoint(device)?.id,
})
const { data: alarmFeed, error: alarmError } = useAlarmFeed()

const inspectedCode = ref('')
const narrow = matchMedia('(max-width: 1480px)')
const compact = ref(narrow.matches)
const inspector = ref<HTMLElement>()
const lastViewed = ref('')
let opener: HTMLButtonElement | undefined
const changeWidth = () => { compact.value = narrow.matches }
narrow.addEventListener('change', changeWidth)
onBeforeUnmount(() => narrow.removeEventListener('change', changeWidth))
const inspectorHeading = ref<HTMLElement>()
const inspectorTab = ref<'live' | 'trend' | 'alarms'>('live')
const inspected = computed(() => groupDevices.value.find(device => device.code === inspectedCode.value))
const trendHours = ref<6 | 24>(6)
const trendPoint = ref('')
const trendPoints = computed(() => inspected.value?.points.filter(point => Boolean(point.unit)) ?? [])
const selectedTrendPoint = computed(() => trendPoints.value.find(point => point.id === trendPoint.value) ??
  (inspected.value ? preferredPoint(inspected.value) : undefined))
const historyAllowed = computed(canReadHistory)
const historyUrl = computed(() => historyAllowed.value && inspectorTab.value === 'trend' && selectedTrendPoint.value
  ? '/api/history?' + new URLSearchParams({ point: selectedTrendPoint.value.id, hours: String(trendHours.value) }) : '')
const trend = useMonitoringFeed<HistoryFeed>(historyUrl)
const historySeries = computed(() => {
  const feed = trend.data.value
  const point = selectedTrendPoint.value
  return feed && point?.id === feed.point ? [{ id: point.id, name: point.name, color: 'var(--theme-chart-primary)', dash: '', samples: feed.samples }] : []
})
const deviceEvents = computed(() => !canSeeAlarms.value || !inspected.value ? [] :
  (alarmFeed.value?.events ?? []).filter(event => event.device === inspected.value?.name).slice(0, 6))
const alertLevels = { 1: '普通', 2: '严重', 3: '紧急' }

function preferredPoint(device: MonitoredDevice) {
  return device.power ?? device.current ?? device.voltage ?? device.points.find(point => point.unit)
}

function readout(point: Point | undefined) {
  if (!point) return '—'
  return props.telemetryError || !isReadable(point) ? '缺测' : formatValue(point)
}

function switchGroup(id: string) {
  updateRouteQuery({ group: id || null, status: null, q: null })
}

function toggleDevice(code: string) {
  const chosen = new Set(selected.value)
  if (chosen.has(code)) chosen.delete(code)
  else chosen.add(code)
  selected.value = chosen
}

function toggleVisible() {
  const chosen = new Set(selected.value)
  for (const device of displayed.value) {
    if (allSelected.value) chosen.delete(device.code)
    else chosen.add(device.code)
  }
  selected.value = chosen
}

function inspect(device: MonitoredDevice, event: MouseEvent) {
  opener = event.currentTarget as HTMLButtonElement
  inspectedCode.value = device.code
  trendPoint.value = preferredPoint(device)?.id ?? ''
}

watch([inspector, inspectedCode], ([element, code]) => {
  if (!element || !code) return
  if (element instanceof HTMLDialogElement && !element.open) element.showModal()
  inspectorHeading.value?.focus({ preventScroll: true })
}, { flush: 'post' })

async function closeInspector() {
  lastViewed.value = compact.value ? inspectedCode.value : ''
  if (inspector.value instanceof HTMLDialogElement) {
    const code = inspectedCode.value
    if (!await dismissModal(inspector.value) || inspectedCode.value !== code) return
  }
  inspectedCode.value = ''
  await nextTick()
  opener?.focus({ preventScroll: true })
}

function dismissBackdrop(event: MouseEvent) {
  if (!(event.target instanceof HTMLDialogElement)) return
  const bounds = event.target.getBoundingClientRect()
  if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) {
    void closeInspector()
  }
}

watch([groupId, scope], () => {
  inspectedCode.value = ''
  lastViewed.value = ''
  inspectorTab.value = 'live'
  selected.value = new Set()
  dialog.value = undefined
})
watch(canSeeAlarms, permitted => { if (!permitted && inspectorTab.value === 'alarms') inspectorTab.value = 'live' })
watch(groupDevices, devices => {
  const allowed = new Set(devices.map(device => device.code))
  if (inspectedCode.value && !allowed.has(inspectedCode.value)) inspectedCode.value = ''
  if ([...selected.value].some(code => !allowed.has(code))) selected.value = new Set([...selected.value].filter(code => allowed.has(code)))
})

type DialogMode = 'create' | 'edit' | 'delete' | 'add' | 'transfer' | 'remove'
const dialog = ref<DialogMode>()
const cleanName = ref('')
const cleanKind = ref<GroupKind>('area')
const groupTarget = ref('')
const moveSelection = ref(false)
const memberSearch = ref('')
const selectedMembers = ref(new Set<string>())
const editRevision = ref(0)
const saving = ref(false)
const notice = ref('')
const dialogTitle = computed(() => dialog.value ? ({
  create: '新建分组', edit: '编辑分组', delete: '删除分组', add: '添加设备', transfer: '批量加入或移至分组', remove: '移除分组成员',
})[dialog.value] : '')
const candidateMembers = computed(() => {
  const keyword = memberSearch.value.trim().toLocaleLowerCase('zh-CN')
  return catalogue.value.filter(device => !activeGroup.value?.members.includes(device.code) &&
    (!keyword || (device.name + ' ' + device.code).toLocaleLowerCase('zh-CN').includes(keyword)))
})
const memberAllSelected = computed(() => candidateMembers.value.length > 0 && candidateMembers.value.every(item => selectedMembers.value.has(item.code)))

function openDialog(mode: DialogMode) {
  editRevision.value = revision.value
  error.value = ''
  cleanName.value = mode === 'edit' ? activeGroup.value?.name ?? '' : ''
  cleanKind.value = mode === 'edit' ? activeGroup.value?.kind ?? 'area' : 'area'
  groupTarget.value = otherGroups.value[0]?.id ?? ''
  moveSelection.value = false
  memberSearch.value = ''
  selectedMembers.value = new Set()
  dialog.value = mode
}

function toggleMembers(codes: string[]) {
  const chosen = new Set(selectedMembers.value)
  const remove = codes.every(code => chosen.has(code))
  for (const code of codes) {
    if (remove) chosen.delete(code)
    else chosen.add(code)
  }
  selectedMembers.value = chosen
}

async function submit() {
  const mode = dialog.value
  const id = activeGroup.value?.id
  if (saving.value || !mode) return
  if (['edit', 'delete', 'add', 'remove'].includes(mode) && !id) {
    error.value = '当前分组已删除，请返回分组视图。'
    return
  }
  saving.value = true
  const expected = editRevision.value
  try {
    if (mode === 'create' || mode === 'edit') {
      const target = id && mode === 'edit' ? id : crypto.randomUUID()
      if (!await save({ type: mode, id: target, name: cleanName.value, kind: cleanKind.value }, expected)) return
      switchGroup(target)
      notice.value = mode === 'create' ? '分组已创建。' : '分组已更新。'
    } else if (mode === 'delete') {
      if (!await save({ type: 'delete', id: id! }, expected)) return
      switchGroup('')
      notice.value = '分组已删除，设备仍在台账中。'
    } else {
      const members = [...(mode === 'add' ? selectedMembers.value : selected.value)]
      const addTo = mode === 'add' ? id : mode === 'transfer' ? groupTarget.value : undefined
      const removeFrom = mode === 'remove' || (mode === 'transfer' && moveSelection.value) ? id : undefined
      if (!await save({ type: 'membership', members, addTo, removeFrom }, expected)) return
      selected.value = new Set()
      notice.value = '已更新 ' + members.length + ' 台设备的分组归属。'
    }
    dialog.value = undefined
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <main class="business-page dg-page" aria-labelledby="dg-title">
    <header class="dg-heading">
      <h1 id="dg-title">设备分组</h1>
      <button class="dg-button dg-primary" type="button" :disabled="!scope" @click="openDialog('create')"><FolderPlus :size="16" />新建分组</button>
    </header>
    <p v-if="temporary" class="dg-message warning" role="status">浏览器无法持久保存，分组暂存在当前页面。</p>
    <p v-if="notice" class="dg-message" role="status">{{ notice }}</p>

    <div class="dg-layout">
      <aside class="business-surface dg-nav" aria-label="设备分组列表">
        <h2><Layers :size="16" />本机分组</h2>
        <nav class="dg-group-list">
          <button type="button" :aria-current="!groupId || (!activeGroup && groupId !== 'ungrouped') ? 'true' : undefined" @click="switchGroup('')"><Radio :size="15" />全部设备 <b>{{ catalogue.length }}</b></button>
          <button type="button" :aria-current="groupId === 'ungrouped' ? 'true' : undefined" @click="switchGroup('ungrouped')"><Folder :size="15" />未分组 <b>{{ catalogue.filter(device => !assigned.has(device.code)).length }}</b></button>
          <template v-for="kind in kinds.filter(key => groups.some(group => group.kind === key))" :key="kind">
            <h3>{{ groupKinds[kind] }}</h3>
            <button v-for="group in groups.filter(item => item.kind === kind)" :key="group.id" type="button"
              :aria-current="group.id === groupId ? 'true' : undefined" @click="switchGroup(group.id)"><component :is="kind === 'area' ? Building2 : Folder" :size="15" />
              <span>{{ group.name }}</span><b>{{ group.members.length }}</b>
            </button>
          </template>
        </nav>
      </aside>

      <section class="dg-content" aria-label="分组监测">
        <header class="business-surface dg-content-head">
          <div><h2>{{ groupLabel }} <small>{{ groupDevices.length }} 台</small></h2>
            <p>{{ telemetryError ? '采集连接中断' : timestamp ? '最近采集 ' + formatTime(timestamp) : '正在读取设备' }}</p></div>
          <div v-if="activeGroup" class="dg-actions">
            <a v-if="canOpenDashboard" class="dg-button" :href="routeHref('my-dashboard', { group: activeGroup.id })">看板选点</a>
            <button class="dg-button" type="button" @click="openDialog('edit')"><Pencil :size="14" />编辑分组</button>
            <button class="dg-button" type="button" @click="openDialog('delete')"><Trash2 :size="14" />删除分组</button>
            <button class="dg-button dg-primary" type="button" @click="openDialog('add')"><Plus :size="15" />添加设备</button>
          </div>
        </header>

        <section class="business-surface dg-metrics" aria-label="组内监测汇总">
          <button type="button" :aria-pressed="status === 'online'" @click="status = status === 'online' ? 'all' : 'online'">
            <span>在线设备</span><strong>{{ summary.online }}</strong></button>
          <button type="button" :aria-pressed="status === 'offline'" @click="status = status === 'offline' ? 'all' : 'offline'">
            <span>离线设备</span><strong :class="{ warning: summary.offline }">{{ summary.offline }}</strong><small v-if="summary.unknown">状态未知 {{ summary.unknown }} 台</small></button>
          <button type="button" :aria-pressed="status === 'alarm'" @click="status = status === 'alarm' ? 'all' : 'alarm'">
            <span>异常设备</span><strong :class="{ danger: summary.alarms }">{{ summary.alarms }}</strong></button>
          <div><span>{{ powerLabel }}{{ isSolarProject && summary.branchesRead < summary.branches ? '（有效小计）' : '' }}</span><strong>{{ summary.branchPower === null ? '—' : summary.branchPower.toLocaleString('zh-CN', { maximumFractionDigits: 1 }) }}
            <small v-if="summary.branchPower !== null">kW</small></strong><small v-if="summary.branchesRead < summary.branches">可读 {{ summary.branchesRead }}/{{ summary.branches }} {{ isEnergyProject ? '台设备' : '条独立支路' }}</small></div>
        </section>

        <div class="dg-monitor" :class="{ 'with-inspector': inspected }">
          <section class="business-surface dg-list" aria-label="组内设备列表">
            <header class="dg-list-head">
              <label class="dg-search"><Search :size="16" /><input v-model="search" type="search" maxlength="80" aria-label="搜索设备" placeholder="搜索设备名称或编号"></label>
              <label class="dg-filter"><span class="sr-only">设备状态</span><select v-model="status">
                <option v-for="(label, key) in filters" :key="key" :value="key">{{ label }}</option></select></label>
              <small>{{ displayed.length }} / {{ groupDevices.length }} 台</small>
            </header>
            <div v-if="selectionMode" class="dg-selected">
              <span>已选 {{ selected.size }} 台</span><button class="dg-button" type="button" :disabled="!otherGroups.length" @click="openDialog('transfer')">加入或移至分组</button>
              <button v-if="activeGroup" class="dg-button" type="button" @click="openDialog('remove')">从当前组移除</button>
              <button class="dg-button" type="button" @click="selected = new Set()">清空选中</button>
            </div>
            <div v-if="displayed.length" class="dg-table-scroll" role="region" tabindex="0" aria-label="组内监测设备">
              <table class="dg-table">
                <thead><tr><th scope="col"><input type="checkbox" class="dg-check" aria-label="全选筛选结果" :checked="allSelected" :indeterminate="displayedSelected > 0 && !allSelected" @change="toggleVisible"></th>
                  <th scope="col">设备</th><th scope="col">采集 / 开关</th><th scope="col">有功功率</th><th scope="col">电流</th><th scope="col">电压</th>
                  <th scope="col">最近有效采样</th></tr></thead>
                <tbody><tr v-row-selection v-for="device in displayed" :key="device.code" :class="{ 'dg-row-active': (inspectedCode || lastViewed) === device.code }" :data-device="device.code">
                  <td><input type="checkbox" class="dg-check" :aria-label="'选择' + device.name" :checked="selected.has(device.code)" @change="toggleDevice(device.code)"></td>
                  <th scope="row"><button type="button" data-row-select class="dg-device" :aria-haspopup="compact ? 'dialog' : undefined" @click="inspect(device, $event)"><span><SearchHit :text="device.name" :query="search" /></span></button>
                    <small><SearchHit :text="device.code" :query="search" /><template v-if="device.alarms.length"> · <span class="danger">越限 {{ device.alarms.length }}</span></template></small></th>
                  <td><span class="dg-online" :class="device.status"><i />{{ deviceStatusLabel[device.status] }}</span><small v-if="device.switchPoint">{{ readout(device.switchPoint) }}</small></td>
                  <td :class="{ danger: device.power?.quality === 'alarm' && !telemetryError }">{{ readout(device.power) }}</td>
                  <td :class="{ danger: device.current?.quality === 'alarm' && !telemetryError }">{{ readout(device.current) }}<small v-if="device.current && device.current.name !== '电流'">{{ device.current.name }}</small></td>
                  <td :class="{ danger: device.voltage?.quality === 'alarm' && !telemetryError }">{{ readout(device.voltage) }}<small v-if="device.voltage">{{ device.voltage.name }}</small></td>
                  <td>{{ device.lastValid ? formatTime(device.lastValid) : '—' }}</td>
                </tr></tbody>
              </table>
            </div>
            <p v-else class="dg-empty" role="status">{{ emptyGroupMessage }}</p>
          </section>

          <component :is="compact ? 'dialog' : 'section'" v-if="inspected" ref="inspector" class="business-surface dg-inspector"
            aria-label="设备监测" @cancel.prevent="closeInspector" @click.self="dismissBackdrop">
            <header><div><h3 ref="inspectorHeading" tabindex="-1">{{ inspected.name }}</h3><span>{{ inspected.code }} · {{ deviceStatusLabel[inspected.status] }}</span></div>
              <div class="dg-actions">
                <a v-if="inspected.points.length" class="dg-link detail-link" :href="detailsHref(inspected)"
                  @click="followLink($event, detailsHref(inspected), { returnTo: storedHref() })">设备详情</a>
                <button v-if="compact" type="button" class="dg-button" @click="closeInspector"><ArrowLeft :size="15" />返回列表</button>
                <button v-else type="button" class="dg-button dg-icon" aria-label="关闭设备监测" @click="closeInspector"><X :size="16" /></button>
              </div></header>
            <div class="dg-inspector-tabs" aria-label="监测内容">
              <button type="button" :aria-pressed="inspectorTab === 'live'" @click="inspectorTab = 'live'">实时属性</button>
              <button type="button" :aria-pressed="inspectorTab === 'trend'" @click="inspectorTab = 'trend'">趋势</button>
              <button v-if="canSeeAlarms" type="button" :aria-pressed="inspectorTab === 'alarms'" @click="inspectorTab = 'alarms'">告警</button>
            </div>
            <dl v-if="inspectorTab === 'live' && inspected.points.length" class="dg-attributes">
              <div v-for="point in inspected.points" :key="point.id"><dt>{{ point.name }} <small>{{ point.id }}</small></dt>
                <dd :class="{ danger: !telemetryError && point.quality === 'alarm' }">{{ readout(point) }} <small>{{ telemetryError ? '采集不可用' : qualityText(point) }}</small></dd></div>
            </dl>
            <p v-else-if="inspectorTab === 'live'" class="dg-empty">当前台账没有该设备的实时测点。</p>
            <p v-if="inspectorTab === 'trend' && !historyAllowed" class="dg-empty" role="status">当前账号没有历史测点查看权限。</p>
            <template v-else-if="inspectorTab === 'trend'">
              <div v-if="trendPoints.length" class="dg-trend-controls">
                <label class="dg-filter"><span class="sr-only">趋势测点</span><select :value="selectedTrendPoint?.id" @change="trendPoint = ($event.target as HTMLSelectElement).value">
                  <option v-for="point in trendPoints" :key="point.id" :value="point.id">{{ point.name }} · {{ point.unit }}</option></select></label>
                <label class="dg-filter"><span class="sr-only">趋势时间范围</span><select v-model="trendHours"><option :value="6">近 6 小时</option><option :value="24">近 24 小时</option></select></label>
              </div>
              <CompareChart v-if="selectedTrendPoint" :series="historySeries" :hours="trendHours" :unit="selectedTrendPoint.unit"
                :loading-message="trend.pending.value && !trend.data.value ? '正在读取趋势' : undefined"
                :empty="trend.error.value ? '趋势暂不可用' : '当前范围暂无趋势数据'" :error="trend.error.value" />
              <p v-else class="dg-empty">该设备暂无模拟量趋势。</p>
            </template>
            <ul v-if="inspectorTab === 'alarms' && deviceEvents.length" class="dg-events">
              <li v-for="event in deviceEvents" :key="event.id"><a :href="routeHref('alarms', { alarm: event.id })">
                <strong :class="{ danger: event.level === 3 && event.end === null, warning: event.level === 2 && event.end === null }">{{ alertLevels[event.level] }} · {{ event.message }}</strong>
                <small>{{ stamp(event.start) }} · {{ alarmStateLabel(event) }}</small></a></li>
            </ul>
            <p v-else-if="inspectorTab === 'alarms'" class="dg-empty">{{ alarmError ? '告警暂不可用。' : alarmFeed ? '暂无此设备的告警记录。' : '正在读取告警。' }}</p>
            <footer v-if="canConfigureRules && preferredPoint(inspected)" class="dg-actions">
              <a class="dg-link" :href="rulesHref(inspected)">建联动规则</a>
            </footer>
          </component>
        </div>
      </section>
    </div>

    <OpsDialog v-if="dialog" v-slot="{ close: dismissDialog }" :busy="saving" :title="dialogTitle" :subtitle="activeGroup?.name" @close="dialog = undefined">
      <form class="dg-modal" @submit.prevent="submit">
        <template v-if="dialog === 'create' || dialog === 'edit'">
          <label>分组名称<input v-model="cleanName" required maxlength="32" autocomplete="off" autofocus placeholder="例如：东区设备"></label>
          <label>分组方式<select v-model="cleanKind"><option v-for="kind in kinds" :key="kind" :value="kind">{{ groupKinds[kind] }}</option></select></label>
        </template>
        <p v-else-if="dialog === 'delete'">删除这个分组后，{{ activeGroup?.members.length }} 台成员设备仍保留在台账和其余分组中。</p>
        <template v-else-if="dialog === 'add'">
          <label>筛选成员<input v-model="memberSearch" type="search" placeholder="搜索设备名称或编号"></label>
          <button v-if="candidateMembers.length" type="button" class="dg-button" @click="toggleMembers(candidateMembers.map(device => device.code))">
            {{ memberAllSelected ? '取消选择筛选结果' : '选择全部筛选结果' }}</button>
          <div class="dg-member-list">
            <label v-for="device in candidateMembers" :key="device.code"><input type="checkbox" class="dg-check" :checked="selectedMembers.has(device.code)" @change="toggleMembers([device.code])">
              <span><SearchHit :text="device.name" :query="memberSearch" /> <small><SearchHit :text="device.code" :query="memberSearch" /></small></span></label>
          </div>
          <p v-if="!candidateMembers.length">没有可添加的设备。</p><p v-else>已选择 {{ selectedMembers.size }} 台</p>
        </template>
        <template v-else-if="dialog === 'transfer'">
          <label>目标分组<select v-model="groupTarget" required><option v-for="item in otherGroups" :key="item.id" :value="item.id">{{ item.name }}</option></select></label>
          <label v-if="activeGroup" class="dg-move"><input v-model="moveSelection" class="dg-check" type="checkbox">移至目标分组，同时从当前组移除</label>
          <p>此操作适用于所选 {{ selected.size }} 台设备。</p>
        </template>
        <p v-else>所选 {{ selected.size }} 台设备将从当前组移除，设备及其他分组归属仍保留。</p>
        <p v-if="error" class="danger" role="alert">{{ error }}</p>
        <footer class="dg-actions"><button type="button" class="dg-button" :disabled="saving" @click="dismissDialog">取消</button>
          <button class="dg-button" :class="dialog === 'delete' ? 'dg-danger' : 'dg-primary'" type="submit"
            :disabled="saving || (dialog === 'add' && !selectedMembers.size) || (dialog === 'transfer' && !groupTarget)">{{ dialog === 'delete' ? '确认删除' : '保存' }}</button></footer>
      </form>
    </OpsDialog>
  </main>
</template>

<style scoped>
.dg-page { min-width: 0; min-height: 0; overflow: auto; color: var(--business-ink); background: var(--business-bg); }
.dg-page :is(h2,h3,p,dl,dd) { margin: 0; }
.dg-page :is(button, a, input, select, [tabindex]):focus-visible { outline: 2px solid var(--theme-focus); outline-offset: 2px; }
.dg-heading, .dg-content-head, .dg-list-head, .dg-inspector header { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
.dg-heading { margin-bottom: var(--business-section-gap); }
.dg-heading p, .dg-content-head p, .dg-inspector header span { margin-top: 4px; color: var(--business-muted); font-size: 12px; }
.dg-actions { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.dg-button { min-height: 34px; display: inline-flex; justify-content: center; align-items: center; gap: 6px; padding: 4px 8px; white-space: nowrap;
  border: 1px solid var(--business-line); border-radius: var(--business-control-radius); color: var(--business-ink); background: var(--theme-row); font: inherit; cursor: pointer; }
.dg-button:hover:not(:disabled) { border-color: var(--theme-focus); background: var(--business-hover); }
.dg-button.dg-primary { border-color: var(--theme-accent); background: var(--theme-accent); color: var(--theme-on-accent); }
.dg-button.dg-primary:hover:not(:disabled) { background: var(--theme-accent-hover); }
.dg-button.dg-danger { border-color: var(--theme-danger); color: var(--theme-danger); }
.dg-button:disabled { opacity: .5; cursor: default; }
.dg-button.dg-icon { width: 34px; padding: 0; }
.dg-layout { display: grid; grid-template-columns: 188px minmax(0,1fr); gap: var(--business-section-gap); align-items: start; }
.dg-nav { min-width: 0; }
.dg-nav h2 { padding: var(--business-header-space); font-size: 15px; display: flex; align-items: center; gap: 8px; border-bottom: 1px solid var(--business-rule); }
.dg-group-list { display: grid; gap: 4px; padding: 8px; }
.dg-group-list h3 { padding: 8px 8px 2px; color: var(--business-muted); font-size: 11px; font-weight: 650; }
.dg-group-list button { display: flex; align-items: center; gap: 6px; width: 100%; min-width: 0; min-height: 35px; padding: 4px 8px;
  border: 0; border-left: 2px solid transparent; background: transparent; color: var(--business-ink); text-align: left; cursor: pointer; }
.dg-group-list button:hover, .dg-group-list button[aria-current] { background: var(--business-hover); }
.dg-group-list button[aria-current] { border-left-color: var(--theme-accent); color: var(--business-blue); }
.dg-group-list button span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dg-group-list button b { margin-left: auto; color: var(--business-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.dg-group-list svg { flex: none; }
.dg-none { padding: 4px 8px; font-size: 12px; color: var(--business-muted); }
.dg-content { display: grid; min-width: 0; gap: var(--business-section-gap); }
.dg-content-head { padding: var(--business-header-space); }
.dg-content-head h2 { font-size: 16px; }
.dg-content-head h2 small { margin-left: 4px; color: var(--business-muted); font-size: 12px; font-weight: 400; }
.dg-metrics { display: grid; grid-template-columns: repeat(4,minmax(0,1fr)); }
.dg-metrics :is(button, div) { display: grid; min-width: 0; align-content: start; justify-items: start; text-align: left; gap: 5px; padding: 12px; border: 0;
  color: var(--business-ink); background: transparent; font: inherit; }
.dg-metrics :is(button,div) + :is(button,div) { border-left: 1px solid var(--business-rule); }
.dg-metrics button { cursor: pointer; }
.dg-metrics button:hover, .dg-metrics button[aria-pressed="true"] { background: var(--business-hover); }
.dg-metrics span, .dg-metrics small { color: var(--business-muted); font-size: 12px; }
.dg-metrics strong { font-size: clamp(22px, 2vw, 33px); font-weight: 650; letter-spacing: -.025em; font-variant-numeric: tabular-nums; }
.dg-page .danger { color: var(--business-error); }
.dg-page .warning { color: var(--business-warn, var(--theme-warning)); }
.dg-message { margin-bottom: var(--business-section-gap) !important; padding: 6px 8px; color: var(--business-good); background: var(--theme-row); font-size: 12px; }
.dg-monitor { display: grid; min-width: 0; gap: var(--business-section-gap); align-items: start; }
.dg-list { min-width: 0; }
.dg-list-head, .dg-selected { padding: var(--business-header-space); }
.dg-list-head { justify-content: flex-start; }
.dg-list-head > small { margin-left: auto; color: var(--business-muted); }
.dg-search { display: flex; align-items: center; gap: 6px; min-height: 34px; padding: 0 8px; border: 1px solid var(--business-line); border-radius: var(--business-control-radius); background: var(--theme-row); color: var(--business-muted); }
.dg-search:focus-within { border-color: var(--theme-focus); }
.dg-search input { min-width: 0; width: clamp(130px, 17vw, 210px); border: 0; color: var(--business-ink); background: transparent; font: inherit; }
.dg-search input:focus-visible { outline: 0; }
.dg-filter select, .dg-modal :is(input:not([type="checkbox"]),select) { min-height: 34px; padding: 4px 7px; border: 1px solid var(--business-line);
  border-radius: var(--business-control-radius); background: var(--theme-row); color: var(--business-ink); font: inherit; }
.dg-selected { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; border-top: 1px solid var(--business-rule); background: var(--business-hover); }
.dg-selected span { color: var(--business-blue); margin-right: 4px; }
.dg-table-scroll { max-width: 100%; overflow-x: auto; }
.dg-table { min-width: 630px; width: 100%; border-collapse: collapse; text-align: left; font-size: 13px; font-variant-numeric: tabular-nums; }
.dg-table :is(th,td) { padding: 7px 9px; border-bottom: 1px solid var(--business-rule); vertical-align: top; white-space: nowrap; }
.dg-table thead { background: var(--theme-surface-muted); color: var(--business-muted); font-size: 12px; }
.dg-table tbody tr:hover, .dg-table tr.dg-row-active { background: var(--business-hover); }
.dg-table tbody tr:last-child :is(td,th) { border-bottom: 0; }
.dg-table small { display: block; color: var(--business-muted); font-size: 11px; font-weight: 400; margin-top: 3px; }
.dg-online { display: inline-flex; gap: 5px; align-items: center; color: var(--business-muted); }
.dg-online.online { color: var(--business-good); }
.dg-online.offline { color: var(--theme-warning); }
.dg-online i { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.dg-link, .dg-device { display: inline-flex; align-items: center; gap: 3px; padding: 0; border: 0; color: var(--business-blue); background: transparent; font: inherit; cursor: pointer; }
.dg-device { color: var(--business-ink); font-weight: 650; }
.dg-link:hover { text-decoration: underline; text-underline-offset: 3px; color: var(--business-blue); }
.dg-empty { margin: 0; padding: 16px; min-height: 68px; display: flex; gap: 8px; align-items: center; color: var(--business-muted); font-size: 13px; }
.dg-inspector { min-width: 0; }
dialog.dg-inspector {
  position: fixed; inset: 0; margin: auto 14px auto auto; padding: 0;
  width: clamp(420px, 36vw, 530px); max-width: calc(100vw - 28px); max-height: calc(100dvh - 32px);
  color: var(--business-ink); background: var(--theme-surface); overflow: auto; overscroll-behavior: contain;
  box-shadow: 0 12px 48px rgb(0 0 0 / .25);
}
dialog.dg-inspector::backdrop { background: rgb(0 0 0 / .32); }
dialog.dg-inspector .dg-attributes { max-height: min(58dvh, 600px); }
dialog.dg-inspector header { background: var(--theme-surface-muted); position: sticky; top: 0; z-index: 1; }
dialog.dg-inspector header h3 { overflow-wrap: anywhere; }
dialog.dg-inspector .dg-filter { min-width: 0; max-width: 100%; }
.dg-inspector header, .dg-inspector footer, .dg-inspector-tabs, .dg-trend-controls { padding: 8px 12px; }
.dg-inspector header h3 { font-size: 15px; }
.dg-inspector-tabs { display: flex; gap: 8px; border-block: 1px solid var(--business-rule); }
.dg-inspector-tabs button { min-height: 30px; border: 0; border-bottom: 1px solid transparent; padding: 4px 8px; color: var(--business-muted); background: transparent; cursor: pointer; }
.dg-inspector-tabs button[aria-pressed="true"] { color: var(--business-blue); border-color: var(--theme-accent); }
.dg-inspector footer { border-top: 1px solid var(--business-rule); }
.dg-attributes { padding: 4px 12px; max-height: 280px; overflow: auto; font-size: 13px; }
.dg-attributes div { display: flex; align-items: baseline; justify-content: space-between; gap: 6px; padding: 6px 0; border-bottom: 1px solid var(--business-rule); }
.dg-attributes small, .dg-events small { display: block; margin-top: 3px; font-size: 11px; color: var(--business-muted); }
.dg-attributes dd { text-align: right; font-variant-numeric: tabular-nums; }
.dg-trend-controls { display: flex; gap: 8px; flex-wrap: wrap; }
.dg-inspector :deep(.comparison-plot) { height: 208px; }
.dg-events { margin: 0; padding: 0 12px; list-style: none; }
.dg-events li { padding: 8px 0; border-bottom: 1px solid var(--business-rule); }
.dg-events a { display: block; color: var(--business-ink); font-size: 13px; }
.dg-events a:hover { color: var(--business-blue); }
.dg-modal { display: grid; gap: 12px; }
.dg-modal label { display: grid; gap: 6px; color: var(--business-muted); }
.dg-modal footer { justify-content: flex-end; }
.dg-modal p { margin: 0; line-height: 1.5; }
.dg-modal .dg-move, .dg-member-list label { display: flex; align-items: center; gap: 8px; }
.dg-member-list { max-height: 230px; overflow: auto; }
.dg-member-list label { min-height: 34px; border-bottom: 1px solid var(--business-rule); padding: 4px 6px; }
.dg-member-list span { color: var(--business-ink); }
.dg-member-list small { color: var(--business-muted); }
@media (min-width: 901px) {
  .dg-page, .dg-nav, .dg-list { display: flex; flex-direction: column; }
  .dg-layout { flex: 1; min-height: 440px; grid-template-rows: minmax(0, 1fr); align-items: stretch; }
  .dg-group-list { overflow: auto; }
  .dg-content { grid-template-rows: auto auto minmax(0, 1fr); }
  .dg-monitor { grid-template-rows: minmax(0, 1fr); align-items: stretch; }
  .dg-table thead { position: sticky; top: 0; z-index: 1; }
}
@media (min-width: 1481px) {
  .dg-monitor.with-inspector { grid-template-columns: minmax(0,1fr) minmax(286px,31%); }
  .dg-monitor .dg-inspector { overflow: auto; }
  .dg-monitor .dg-attributes { max-height: none; }
}
@media (max-width: 900px) {
  .dg-layout { grid-template-columns: minmax(0,1fr); }
  .dg-group-list { display: flex; flex-wrap: wrap; align-items: center; gap: 3px; }
  .dg-group-list :is(button,h3,p) { width: auto; max-width: min(100%, 240px); }
  .dg-group-list h3 { align-self: center; padding: 4px; }
}
@media (max-width: 550px) {
  .dg-metrics { grid-template-columns: repeat(2,minmax(0,1fr)); }
  .dg-metrics :is(button,div):nth-child(3) { border-left: 0; }
  .dg-metrics :is(button,div):nth-child(n+3) { border-top: 1px solid var(--business-rule); }
}
</style>
