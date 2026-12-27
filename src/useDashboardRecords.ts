import { computed, inject, onBeforeUnmount, onMounted, ref, shallowRef, watch, type Ref } from 'vue'
import { AnalysisRecordError, request } from './analysisRecords'
import { parseDashboards, startingBoards, type Dashboard, type DashboardPreferences } from './dashboardWidgets'
import type { Point, Telemetry } from './model'
import { allows } from './permissions'
import { isEnergyProject, project } from './projectProfile'
import { session } from './session'

type Preferences = DashboardPreferences

function limit(value: Preferences) {
  if (value.boards.length > 20) return '最多 20 个看板'
  if (value.boards.some(board => board.widgets.length > 60)) return '每个看板最多 60 个组件'
  if (value.boards.reduce((total, board) => total + board.widgets.length, 0) > 240) return '组件总数上限为 240'
  return ''
}

// The local parser also migrates old point arrays. A partial migration must
// never become a successful full replacement of an account's project record.
function decode(raw: unknown, legacy = false) {
  if (raw === null) return null
  const value = parseDashboards(raw)
  const source = raw as Preferences
  if (!value || limit(value) || value.boards.length !== source.boards.length || (!legacy && source.selected !== value.selected)) throw new Error()
  value.boards.forEach((board, i) => {
    const entry = source.boards[i] as Dashboard & { points?: string[] }
    if (!board.id || board.id.length > 128 || !board.name.trim() || board.name.length > 40 ||
      board.widgets.length !== (entry.widgets ?? (legacy ? entry.points : undefined))?.length ||
      new Set(board.widgets.map(w => w.id)).size !== board.widgets.length) throw new Error()
    board.widgets.forEach((w, j) => {
      const row = entry.widgets?.[j]
      if (w.id.length > 128 || w.title.length > 80 || w.min < -1e9 || w.max > 1e9 ||
        w.points.some(id => id.length > 128) || (w.kind === 'ranking' && w.points.length < 2) ||
        (row && (JSON.stringify(row.points) !== JSON.stringify(w.points) || row.kind !== w.kind ||
        row.width !== w.width || row.title !== w.title || row.min !== w.min || row.max !== w.max || row.hours !== w.hours))) throw new Error()
    })
  })
  return value
}

export function useDashboardRecords(points: () => Point[]) {
  const received = inject<Ref<Telemetry | undefined>>('receivedTelemetry')
  const remote = computed(() => session.value?.mode !== 'demo')
  const allowed = computed(() => session.value?.mode === 'authenticated' && !!session.value.user?.id && allows('monitor.view'))
  const readOnly = computed(() => remote.value && (!allowed.value || !!session.value?.user?.sso))
  // The first telemetry frame can arrive after the project layout. A first
  // frame or an interrupted feed must not reset the active edit session.
  const stationVersion = ref(0)
  let lastStation = ''
  watch(() => received?.value?.site, site => {
    if (!site) return
    const next = JSON.stringify([site.instanceId, site.projectId, site.id])
    if (lastStation && lastStation !== next) stationVersion.value++
    lastStation = next
  }, { immediate: true, flush: 'sync' })
  const owner = computed(() => JSON.stringify([
    session.value?.mode, session.value?.user?.id, allowed.value, readOnly.value, remote.value && stationVersion.value,
  ]))
  const key = computed(() => 'huineng.my-dashboards.v1.' + (isEnergyProject ? project.profile + '.' : '') + (session.value?.user?.id ?? 'demo'))
  const preferences = shallowRef<Preferences>(startingBoards(project.profile))
  const saved = shallowRef<Preferences>()
  const revision = ref(0)
  const state = ref<'reading' | 'saving' | 'ready' | 'stale'>('reading')
  const warning = ref('')
  const feedback = ref('')
  const localCandidate = shallowRef<Preferences>()
  const writable = computed(() => !readOnly.value && state.value === 'ready')
  const dirty = computed(() => remote.value && !!saved.value && saved.value.boards !== preferences.value.boards)
  const loaded = computed(() => !remote.value || !!saved.value)
  let pending: AbortController | undefined

  function readLocal(migrate = false) {
    try {
      const raw = JSON.parse(localStorage.getItem(key.value) ?? 'null')
      return migrate ? decode(raw, true) ?? undefined : parseDashboards(raw)
    } catch {
      if (migrate) feedback.value = '本机布局不完整或超出上限，原记录已保留'
    }
  }

  function template(board: Dashboard) {
    if (!remote.value || !points().length) return board
    const ids = new Set(points().map(p => p.id))
    return { ...board, widgets: board.widgets.filter(w => w.points.every(id => ids.has(id))) }
  }

  watch(() => points().length > 0, ready => {
    if (!ready || !remote.value || !saved.value || revision.value || dirty.value || state.value !== 'ready') return
    // Adapt only the initial unsaved defaults, never edit a saved layout.
    preferences.value = saved.value = { ...preferences.value, boards: preferences.value.boards.map(template) }
  })

  function replace(next: Preferences) {
    if (!remote.value) {
      try { localStorage.setItem(key.value, JSON.stringify(next)) }
      catch { feedback.value = '本次修改仅在当前页面生效' }
    }
    preferences.value = next
  }

  function update(change: (value: Preferences) => Preferences) {
    if (!writable.value) return
    const next = change((!remote.value && readLocal()) || preferences.value)
    feedback.value = remote.value ? limit(next) : ''
    if (!feedback.value) replace(next)
  }

  function selectBoard(id: string) {
    if (state.value === 'saving') return
    if (remote.value) preferences.value = { ...preferences.value, selected: id }
    else update(value => ({ ...value, selected: id }))
  }

  function discard() {
    if (!saved.value || state.value === 'saving') return
    const selected = preferences.value.selected
    preferences.value = saved.value.boards.some(board => board.id === selected) ? { ...saved.value, selected } : saved.value
    feedback.value = ''
    if (state.value === 'ready') warning.value = ''
  }

  async function exchange(write = false) {
    if (!allowed.value || state.value === 'saving' || (write && (!dirty.value || !writable.value))) return false
    pending?.abort()
    const task = pending = new AbortController()
    state.value = write ? 'saving' : 'reading'
    warning.value = feedback.value = ''
    try {
      const result = await request('dashboards', {}, task.signal, decode, write ? { revision: revision.value, value: preferences.value } : undefined)
      if (task.signal.aborted) return false
      revision.value = result.revision
      const layout = result.value ?? startingBoards(project.profile)
      if (!result.value) layout.boards = layout.boards.map(template)
      const selected = preferences.value.selected
      preferences.value = saved.value && layout.boards.some(board => board.id === selected) ? { ...layout, selected } : layout
      saved.value = layout
      localCandidate.value = !readOnly.value && !result.revision && !result.value ? readLocal(true) : undefined
      state.value = 'ready'
      return true
    } catch (e) {
      if (task.signal.aborted) return false
      const status = e instanceof AnalysisRecordError ? e.status : 0
      if (status === 401 || status === 403 || (!write && (status === 404 || status === 409))) clear()
      // Retrying the original revision is safe even if a previous response
      // was lost after commit. A 409 always requires an explicit reload.
      state.value = write && (status === 0 || status >= 500 || status === 400 || status === 404) ? 'ready' : 'stale'
      warning.value = status === 409 && write ? '其他终端已更新，当前修改未保存'
        : status >= 400 && status < 500 && e instanceof AnalysisRecordError ? e.message
        : write ? '保存结果待核对，可重试保存' : '无法读取最新布局'
      return false
    }
  }

  function clear() {
    pending?.abort()
    preferences.value = startingBoards(project.profile)
    saved.value = localCandidate.value = undefined
    revision.value = 0
    warning.value = feedback.value = ''
  }

  watch(owner, () => {
    clear()
    if (!remote.value) {
      preferences.value = readLocal() ?? preferences.value
      state.value = 'ready'
    } else if (allowed.value) void exchange()
    else { warning.value = '当前账号无看板权限'; state.value = 'stale' }
  }, { immediate: true, flush: 'sync' })

  function sync(event: StorageEvent) {
    if (remote.value || event.key !== key.value) return
    preferences.value = readLocal() ?? preferences.value
  }
  onMounted(() => window.addEventListener('storage', sync))
  onBeforeUnmount(() => { pending?.abort(); window.removeEventListener('storage', sync) })
  return { owner, preferences, remote, readOnly, state, writable, warning, feedback, loaded, dirty, revision, localCandidate,
    update, selectBoard, discard, template, save: () => exchange(true), reload: () => exchange() }
}
