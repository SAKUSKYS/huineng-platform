<script setup lang="ts">
import './business-page.css'
import './workspace-reveal.css'
import { computed, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue'
import { LayoutGrid, Pencil, Plus, Trash2 } from 'lucide-vue-next'
import DashboardWidgetCard from './DashboardWidgetCard.vue'
import DashboardWidgetEditor from './DashboardWidgetEditor.vue'
import OpsDialog from './OpsDialog.vue'
import type { DashboardSample } from './dashboardSamples'
import { dutyBoard, parseDashboards, startingBoards, widget, type DashboardPreferences, type DashboardWidget } from './dashboardWidgets'
import { deviceCode } from './deviceData'
import { useMonitorQuery } from './navigation'
import { allows } from './permissions'
import { isEnergyProject, project } from './projectProfile'
import { session } from './session'
import { currentDeviceGroupScope, useDeviceGroups } from './useDeviceGroups'
import { formatTime } from './useWorkbench'
import { createWorkspaceReveal, dashboardReveal } from './useWorkspaceReveal'
import type { Point } from './model'

const props = defineProps<{ points: Point[]; timestamp?: number; telemetryError: boolean; samples: ReadonlyMap<string, readonly DashboardSample[]> }>()
const account = session.value?.user?.id ?? 'demo'
const key = `huineng.my-dashboards.v1.${isEnergyProject ? project.profile + '.' : ''}${account}`
const preferences = ref<DashboardPreferences>(read() ?? startingBoards(project.profile))
const params = useMonitorQuery('my-dashboard')
const groupId = ref(params.value.get('group') ?? '')
const groupScope = computed(() => allows('devices.view') ? currentDeviceGroupScope(session.value) : undefined)
const { groups } = useDeviceGroups(groupScope)
const editing = ref(Boolean(groupId.value))
const nameMode = ref<'new' | 'rename' | ''>('')
const name = ref('')
const deleteId = ref('')
const search = ref('')
const selectedPoint = ref('')
const feedback = ref('')
const activeEditor = ref<{ initial: DashboardWidget; existing: boolean; boardId: string }>()
const active = computed(() => preferences.value.boards.find(board => board.id === preferences.value.selected) ?? preferences.value.boards[0]!)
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
watch(() => active.value.id, () => { search.value = ''; selectedPoint.value = ''; nameMode.value = '' })

function read() {
  try {
    return parseDashboards(JSON.parse(localStorage.getItem(key) ?? 'null'))
  } catch { /* The dashboard can run in this tab without browser storage. */ }
}

function update(change: (value: DashboardPreferences) => DashboardPreferences) {
  const next = change(read() ?? preferences.value)
  feedback.value = ''
  try {
    localStorage.setItem(key, JSON.stringify(next))
  } catch {
    feedback.value = '浏览器无法保存设置，本次修改仅在当前页面生效。'
  }
  preferences.value = next
}

function newId() {
  return window.crypto.randomUUID?.() ?? `board-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function selectBoard(id: string) {
  update(value => ({ ...value, selected: id }))
}

function addTemplate() {
  const id = newId()
  update(value => {
    const names = new Set(value.boards.map(board => board.name))
    const board = dutyBoard(id, undefined, project.profile)
    const label = board.name
    for (let suffix = 2; names.has(board.name); suffix += 1) board.name = `${label} ${suffix}`
    return { selected: id, boards: [...value.boards, board] }
  })
  editing.value = false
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

function sync(event: StorageEvent) {
  if (event.key !== key) return
  const updated = read()
  if (updated) preferences.value = updated
}

onMounted(() => window.addEventListener('storage', sync))
onBeforeUnmount(() => window.removeEventListener('storage', sync))
</script>

<template>
  <main class="business-page my-dashboard" data-route-motion="off" aria-labelledby="my-dashboard-title">
    <header class="board-header">
      <div><h1 id="my-dashboard-title">我的看板</h1><span role="status">{{ telemetryError ? '采集连接中断' : timestamp ? `采集更新 ${formatTime(timestamp)}` : '等待采集' }}</span></div>
      <div class="board-actions">
        <button class="button outline" type="button" @click="addTemplate"><LayoutGrid :size="15" />添加值班模板</button>
        <button class="button outline" type="button" @click="openName('new')"><Plus :size="15" />新建看板</button>
        <button class="button primary" type="button" :aria-pressed="editing" @click="editing = !editing"><Pencil :size="15" />{{ editing ? '完成编辑' : '编辑看板' }}</button>
      </div>
    </header>

    <div class="board-selector" role="group" aria-label="切换看板">
      <button v-for="board in preferences.boards" :key="board.id" class="business-option" type="button" :aria-pressed="board.id === active.id" @click="selectBoard(board.id)">{{ board.name }}</button>
    </div>

    <form v-if="nameMode" class="business-surface board-form" @submit.prevent="saveName">
      <label>看板名称<input v-model="name" maxlength="32" required /></label>
      <button type="submit" class="button primary">{{ nameMode === 'new' ? '创建看板' : '保存名称' }}</button>
      <button type="button" class="button outline" @click="nameMode = ''">取消</button>
    </form>

    <div v-if="editing" class="business-surface board-editor">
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

    <section v-if="active.widgets.length" class="board-grid" :class="{ 'mixed-widgets': active.widgets.some(item => item.kind !== 'value') }" :aria-label="`${active.name}组件`">
      <DashboardWidgetCard v-for="(component, index) in active.widgets" :key="component.id"
        :widget="component" :points="pointNames" :samples="samples" :index="index" :count="active.widgets.length"
        :reveal-entry="active.id === initialBoard && initialWidgets.has(component.id)"
        :editing="editing" :timestamp="timestamp" :telemetry-error="telemetryError"
        @edit="openWidget(component)" @move="moveWidget(component.id, $event)" @remove="removeWidget(component.id)" />
    </section>
    <div v-else class="business-surface board-empty">{{ editing ? '从上方添加测点或选择要展示的组件。' : '本看板暂无组件。' }}</div>

    <DashboardWidgetEditor v-if="activeEditor" :initial="activeEditor.initial" :points="editorPoints" :existing="activeEditor.existing"
      :can-read-history="allows('analysis.view')" @save="saveWidget" @close="activeEditor = undefined" />

    <OpsDialog v-if="deleting" title="删除看板" :subtitle="deleting.name" @close="deleteId = ''">
      <p class="ops-muted">确认删除这个看板及其中的测点排列？</p>
      <div class="ops-form-actions"><button type="button" class="ops-button" @click="deleteId = ''">取消</button><button type="button" class="ops-button ops-primary" @click="removeBoard">确认删除</button></div>
    </OpsDialog>
  </main>
</template>

<style scoped src="./my-dashboard.css"></style>
