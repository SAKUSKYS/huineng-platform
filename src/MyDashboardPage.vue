<script setup lang="ts">
import './business-page.css'
import './workspace-reveal.css'
import { computed, nextTick, provide, ref, watch } from 'vue'
import { Calculator, ChevronLeft, ChevronRight, LayoutGrid, Pencil, Plus, RefreshCw, Save, Trash2 } from 'lucide-vue-next'
import CalculatedCards from './CalculatedCards.vue'
import { useCalculatedAccess } from './useCalculatedReadings'
import DashboardWidgetCard from './DashboardWidgetCard.vue'
import DashboardWidgetEditor from './DashboardWidgetEditor.vue'
import OpsDialog from './OpsDialog.vue'
import type { DashboardSample } from './dashboardSamples'
import { dutyBoard, widget, type DashboardWidget } from './dashboardWidgets'
import { useDashboardRecords } from './useDashboardRecords'
import { deviceCode } from './deviceData'
import { useMonitorQuery } from './navigation'
import { allows } from './permissions'
import { project } from './projectProfile'
import { session } from './session'
import { currentDeviceGroupScope, useDeviceGroups } from './useDeviceGroups'
import { formatTime } from './useWorkbench'
import { createWorkspaceReveal, dashboardReveal } from './useWorkspaceReveal'
import type { Point } from './model'

const props = defineProps<{ points: Point[]; timestamp?: number; telemetryError: boolean; samples: ReadonlyMap<string, readonly DashboardSample[]> }>()
const { preferences, owner, remote, readOnly, state, writable, warning, feedback, loaded, dirty, revision, localCandidate,
  update, selectBoard, discard, template: availableTemplate, save, reload } = useDashboardRecords(() => props.points)
const strip = ref<HTMLDivElement>()
const params = useMonitorQuery('my-dashboard')
const choosing = ref(params.value.get('view') === 'calculated')
const access = useCalculatedAccess()
watch(owner, () => { choosing.value = false })
const groupId = ref(params.value.get('group') ?? '')
const groupScope = computed(() => allows('devices.view') ? currentDeviceGroupScope(session.value) : undefined)
const { groups } = useDeviceGroups(groupScope)
const editing = ref(Boolean(groupId.value))
const nameMode = ref<'new' | 'rename' | ''>('')
const name = ref('')
const deleteId = ref('')
const search = ref('')
const selectedPoint = ref('')
const activeEditor = ref<{ initial: DashboardWidget; existing: boolean; boardId: string }>()
const active = computed(() => preferences.value.boards.find(board => board.id === preferences.value.selected) ?? preferences.value.boards[0]!)
const position = computed(() => preferences.value.boards.indexOf(active.value))
const status = computed(() => state.value === 'saving' ? '保存中' : state.value === 'reading' ? '读取中'
  : dirty.value ? '未保存' : state.value === 'stale' ? '待核对' : readOnly.value ? '只读'
  : revision.value ? '项目库 V' + revision.value : '默认布局')
const initialBoard = active.value.id
const initialWidgets = new Set(active.value.widgets.map(item => item.id))
provide(dashboardReveal, createWorkspaceReveal())
const pointNames = computed(() => new Map(props.points.map(point => [point.id, point])))
const selectedGroup = computed(() => groups.value.find(group => group.id === groupId.value))
const groupPoints = computed(() => {
  if (!selectedGroup.value) return props.points
  const devices = new Set(selectedGroup.value.members)
  return props.points.filter(point => devices.has(deviceCode(point)))
})
const choices = computed(() => {
  const keyword = search.value.trim().toLowerCase()
  const used = new Set(active.value.widgets.filter(component => component.kind === 'value').map(component => component.points[0]))
  return groupPoints.value.filter(point => !used.has(point.id) && `${point.id} ${point.device} ${point.name}`.toLowerCase().includes(keyword))
})
const editorPoints = computed(() => {
  const used = new Set(activeEditor.value?.initial.points ?? [])
  if (!selectedGroup.value || !used.size) return groupPoints.value
  return props.points.filter(point => used.has(point.id) || selectedGroup.value?.members.includes(deviceCode(point)))
})
const deleting = computed(() => preferences.value.boards.find(board => board.id === deleteId.value))

watch([search, groupId], () => { selectedPoint.value = '' })
watch(() => params.value.get('group'), id => { if (id) { groupId.value = id; editing.value = true } })
watch([() => active.value.id, loaded], () => {
  search.value = selectedPoint.value = nameMode.value = ''
  void nextTick(() => strip.value?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
})

function closeEditor() {
  editing.value = false
  name.value = nameMode.value = deleteId.value = search.value = selectedPoint.value = ''
  activeEditor.value = undefined
}
watch(owner, () => { closeEditor(); groupId.value = '' }, { flush: 'sync' })
watch(loaded, ready => { if (!ready) closeEditor() })

function newId() {
  return window.crypto.randomUUID?.() ?? `board-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

async function commit() {
  if (await save()) closeEditor()
}

function importLocal() {
  const layout = localCandidate.value
  if (!layout || dirty.value || !writable.value || revision.value) return
  update(() => layout)
  editing.value = true
}

function addTemplate() {
  const id = newId()
  update(value => {
    const names = new Set(value.boards.map(board => board.name))
    const board = availableTemplate(dutyBoard(id, undefined, project.profile))
    const label = board.name
    for (let suffix = 2; names.has(board.name); suffix += 1) board.name = `${label} ${suffix}`
    return { selected: id, boards: [...value.boards, board] }
  })
  editing.value = remote.value
}

function openName(mode: 'new' | 'rename') {
  nameMode.value = mode
  name.value = mode === 'rename' ? active.value.name : ''
  feedback.value = ''
}

function saveName() {
  const description = name.value.trim()
  if (!description) {
    feedback.value = '请输入看板名称。'
    return
  }
  if (nameMode.value === 'new') {
    const id = newId()
    update(value => ({ selected: id, boards: [...value.boards, { id, name: description, widgets: [] }] }))
    editing.value = true
  } else {
    const id = active.value.id
    update(value => ({ ...value, boards: value.boards.map(board => board.id === id ? { ...board, name: description } : board) }))
  }
  nameMode.value = ''
}

function removeBoard() {
  const id = deleteId.value
  update(value => {
    if (value.boards.length === 1) return value
    const boards = value.boards.filter(board => board.id !== id)
    return { boards, selected: value.selected === id ? boards[0]!.id : value.selected }
  })
  deleteId.value = ''
}

function changeWidgets(change: (components: DashboardWidget[]) => DashboardWidget[], id = active.value.id) {
  update(value => ({ ...value, boards: value.boards.map(board => board.id === id ? { ...board, widgets: change(board.widgets) } : board) }))
}

function addPoint() {
  const id = selectedPoint.value
  if (!id || !pointNames.value.has(id)) return
  const component = widget(newId(), [id])
  changeWidgets(components => components.some(item => item.kind === 'value' && item.points[0] === id) ? components : [...components, component])
  selectedPoint.value = ''
}

function openWidget(component?: DashboardWidget) {
  activeEditor.value = { existing: Boolean(component), initial: component ?? widget(newId(), selectedPoint.value ? [selectedPoint.value] : []), boardId: active.value.id }
}

function saveWidget(component: DashboardWidget) {
  const editor = activeEditor.value
  if (!editor) return
  changeWidgets(items => editor.existing ? items.map(item => item.id === component.id ? component : item) : [...items, component], editor.boardId)
  activeEditor.value = undefined
}

function removeWidget(id: string) {
  changeWidgets(items => items.filter(item => item.id !== id))
}

function moveWidget(id: string, direction: -1 | 1) {
  changeWidgets(items => {
    const from = items.findIndex(item => item.id === id)
    const index = from + direction
    if (from < 0 || index < 0 || index >= items.length) return items
    const next = [...items]
    next[from] = next[index]!
    next[index] = items[from]!
    return next
  })
}

</script>

<template>
  <main class="business-page my-dashboard" data-route-motion="off" aria-labelledby="my-dashboard-title">
    <header class="board-header">
      <div><h1 id="my-dashboard-title">我的看板</h1><span role="status">{{ telemetryError ? '采集连接中断' : timestamp ? `采集更新 ${formatTime(timestamp)}` : '等待采集' }}</span></div>
      <div v-if="remote" class="board-status">
        <span class="board-sync" :class="{ pending: dirty }" role="status">{{ status }}</span>
        <button v-if="remote && !dirty && !editing && state === 'ready'" class="button outline" type="button" aria-label="刷新布局" title="刷新布局" @click="reload()"><RefreshCw :size="15" /></button>
      </div>
      <div v-if="writable || (remote && editing && loaded && !readOnly)" class="board-actions">
        <template v-if="writable && !(remote && editing)">
          <button v-if="localCandidate && !dirty" type="button" class="button outline board-import" @click="importLocal">载入本机布局</button>
          <button class="button outline" type="button" aria-label="添加值班模板" @click="addTemplate"><LayoutGrid :size="15" /><span class="action-label"><span class="long-label">添加</span>值班模板</span></button>
          <button class="button outline" type="button" @click="openName('new')"><Plus :size="15" />新建看板</button>
          <button class="button primary" type="button" :aria-pressed="editing" @click="editing = !editing"><Pencil :size="15" />{{ editing ? '完成编辑' : '编辑看板' }}</button>
        </template>
        <template v-if="remote && editing && loaded && !readOnly">
          <button class="button outline" type="button" :disabled="state === 'saving'" @click="discard(); closeEditor()">{{ dirty ? '放弃更改' : '退出编辑' }}</button>
          <button class="button primary" type="button" :disabled="!writable || !dirty || !!nameMode" @click="commit"><Save :size="15" />保存布局</button>
        </template>
      </div>
    </header>

    <div v-if="warning" class="board-feedback board-actions" role="alert">
      {{ warning }}
      <button v-if="state === 'stale'" type="button" class="button outline" @click="closeEditor(); reload()">{{ dirty ? '放弃并重新读取' : '重新读取' }}</button>
    </div>
    <template v-if="loaded">
    <div class="board-strip">
      <div ref="strip" class="board-selector" role="group" aria-label="切换看板">
        <button v-for="board in preferences.boards" :key="board.id" class="business-option" type="button" :title="board.name" :aria-pressed="board.id === active.id" @click="selectBoard(board.id)">{{ board.name }}</button>
      </div>
      <button v-if="access" type="button" class="button outline board-calculated" :aria-pressed="choosing"
        @click="choosing = !choosing"><Calculator :size="15" />虚拟测点</button>
      <div v-if="preferences.boards.length > 2" class="board-stepper">
        <button class="business-option" type="button" aria-label="上一个看板" :disabled="position === 0" @click="selectBoard(preferences.boards[position - 1]!.id)"><ChevronLeft :size="16" /></button>
        <span>{{ position + 1 }} / {{ preferences.boards.length }}</span>
        <button class="business-option" type="button" aria-label="下一个看板" :disabled="position === preferences.boards.length - 1" @click="selectBoard(preferences.boards[position + 1]!.id)"><ChevronRight :size="16" /></button>
      </div>
    </div>

    <form v-if="nameMode && writable" class="business-surface board-form" @submit.prevent="saveName">
      <label>看板名称<input v-model="name" maxlength="40" required /></label>
      <button type="submit" class="button primary">{{ nameMode === 'new' ? '创建看板' : '保存名称' }}</button>
      <button type="button" class="button outline" @click="nameMode = ''">取消</button>
    </form>

    <div v-if="editing && writable" class="business-surface board-editor">
      <form class="board-form" @submit.prevent="addPoint">
        <label v-if="groups.length">设备分组<select v-model="groupId" aria-label="设备分组"><option value="">全部设备分组</option><option v-for="group in groups" :key="group.id" :value="group.id">{{ group.name }}</option></select></label>
        <label>搜索测点<input v-model="search" type="search" placeholder="设备、测点或编号" /></label>
        <label>选择测点<select v-model="selectedPoint" aria-label="选择测点"><option value="">{{ choices.length ? '选择一个测点' : '没有可添加的测点' }}</option><option v-for="point in choices" :key="point.id" :value="point.id">{{ point.device }} · {{ point.name }}（{{ point.id }}）</option></select></label>
        <button class="button primary" type="submit" :disabled="!selectedPoint"><Plus :size="14" />添加测点</button>
      </form>
      <div class="board-actions">
        <button class="button outline" type="button" @click="openWidget()"><Plus :size="14" />添加组件</button>
        <button class="button outline" type="button" @click="openName('rename')">重命名</button>
        <button v-if="preferences.boards.length > 1" class="button outline" type="button" @click="deleteId = active.id"><Trash2 :size="14" />删除看板</button>
      </div>
    </div>
    <p v-if="feedback" class="board-feedback" role="status">{{ feedback }}</p>
    <CalculatedCards v-if="access" :board-id="active.id" :choosing="choosing"
      :points="points" :telemetry-error="telemetryError" @close="choosing = false" />

    <section v-if="active.widgets.length" class="board-grid" :class="{ 'mixed-widgets': active.widgets.some(item => item.kind !== 'value') }" :aria-label="`${active.name}组件`">
      <DashboardWidgetCard v-for="(component, index) in active.widgets" :key="component.id"
        :widget="component" :points="pointNames" :samples="samples" :index="index" :count="active.widgets.length"
        :reveal-entry="active.id === initialBoard && initialWidgets.has(component.id)"
        :editing="editing && writable" :timestamp="timestamp" :telemetry-error="telemetryError"
        @edit="openWidget(component)" @move="moveWidget(component.id, $event)" @remove="removeWidget(component.id)" />
    </section>
    <div v-else class="business-surface board-empty">{{ editing ? '从上方添加测点或选择要展示的组件。' : '本看板暂无组件。' }}</div>

    <DashboardWidgetEditor v-if="activeEditor" :initial="activeEditor.initial" :points="editorPoints" :existing="activeEditor.existing"
      :can-read-history="allows('analysis.view')" @save="saveWidget" @close="activeEditor = undefined" />

    <OpsDialog v-if="deleting" title="删除看板" :subtitle="deleting.name" v-slot="{ close: dismissDialog }" @close="deleteId = ''">
      <p class="ops-muted">确认删除这个看板及其中的测点排列？</p>
      <div class="ops-form-actions"><button type="button" class="ops-button" @click="dismissDialog">取消</button><button type="button" class="ops-button ops-primary" @click="removeBoard">确认删除</button></div>
    </OpsDialog>
    </template>
  </main>
</template>

<style scoped src="./my-dashboard.css"></style>
