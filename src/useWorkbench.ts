import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { accepts, labels, makeItem } from './model'
import type { Doc, Item, Kind, Point, Scenario, Telemetry } from './model'
import { navigateTo, routeHref, useNavigation } from './navigation'
import { provideAlarmFeed } from './useMonitoringFeed'
import { allows, canOpen, canReadTelemetry } from './permissions'
import { apiFetch } from './session'
import type { TelemetryCheck } from './eventNoticeTracker'
import { pointNumber } from './pointDisplay'
import { expireReadings, invalidateFrame, nextDeadline } from './readingEvidence'

type Draft = { revision: number; doc: Doc; version: number; publishedRevision: number }
type Live = { version: number; doc: Doc }
type Frame = { doc: Doc; selected: string[] }
type Feedback = { text: string; error?: boolean }
type Reader = { doc: Doc; version: number }
const readerMode = (route: string) => route === 'example' ? 'example' : route === 'live' || route === 'points' ? 'live' : undefined

const emptyDoc: Doc = { name: '低压配电一次图', items: [], wires: [] }
const bindable = new Set<Kind>(['meter', 'breaker', 'switch', 'lamp'])

class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

// Keep the station's clock separate from the public snapshot and the browser's wall clock.
const stationEpoch = new WeakMap<Telemetry, number>()

async function request<T>(url: string, method = 'GET', body?: object): Promise<T> {
  const headers: Record<string, string> = {}
  if (['/api/draft', '/api/publish', '/api/scenario'].includes(url)) headers['X-Role'] = 'editor'
  if (body) headers['Content-Type'] = 'application/json'
  const response = await apiFetch(url, { method, headers, cache: 'no-store', signal: AbortSignal.timeout(6000), body: body && JSON.stringify(body) })
  const data = await response.json().catch(() => null)
  if (!response.ok) throw new ApiError(data?.error || `请求失败（${response.status}）`, response.status)
  if (!data) throw new Error('服务返回了无效数据，请重试。')
  const serverTime = Number(response.headers.get('X-Huineng-Server-Time'))
  if (Number.isSafeInteger(serverTime) && serverTime > 0 && data.delivery) {
    stationEpoch.set(data, serverTime - performance.now())
  }
  return data as T
}

function errorText(error: unknown) {
  if (error instanceof DOMException && error.name === 'TimeoutError') return '本地服务响应超时，请重试。'
  if (error instanceof TypeError) return '无法连接本地服务，请确认服务已启动后重试。'
  return error instanceof Error ? error.message : '操作失败，请重试。'
}

export function needsPoint(kind: Kind) { return bindable.has(kind) }

export function formatValue(point: Point) {
  if (point.quality === 'stale' || point.value === null) return '失效'
  if (point.id.endsWith('.s')) return point.value ? '合闸' : '分闸'
  return `${pointNumber(point.id, point.value)}${point.unit ? ` ${point.unit}` : ''}`
}

export const qualityText = (point: Point) => ({ good: '正常', alarm: '越限', stale: '失效' })[point.quality]
const clockFormat = new Intl.DateTimeFormat('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
export const formatTime = (time?: number) => time ? clockFormat.format(time) : '—'

export function findPointItem(doc: Doc, pointId: string) {
  const matches = doc.items.filter(item => item.pointId === pointId)
  return matches.find(item => item.kind === 'meter') ?? matches.find(item => item.kind === 'breaker' || item.kind === 'switch') ?? matches[0]
}

export function useWorkbench() {
  const location = useNavigation()
  const route = computed(() => location.value.route)
  const requestedPoint = computed(() => location.value.query.get('point'))
  const editor = computed(() => route.value === 'editor' && canOpen('editor'))
  const live = computed(() => route.value === 'live' && canOpen('live'))
  const example = computed(() => route.value === 'example' && canOpen('example'))
  const pointsPage = computed(() => route.value === 'points' && canOpen('points'))
  const preview = ref(false)
  const draftDoc = shallowRef<Doc>(emptyDoc)
  const draftSelection = ref<string[]>([])
  const viewerSelection = ref<string[]>([])
  const reader = shallowRef<Reader>()
  const readerError = ref('')
  const readerPending = ref(false)
  const doc = computed(() => editor.value ? draftDoc.value : reader.value?.doc ?? emptyDoc)
  const selected = computed(() => editor.value ? draftSelection.value : viewerSelection.value)
  const past = shallowRef<Frame[]>([])
  const future = shallowRef<Frame[]>([])
  const saved = shallowRef<Doc>(emptyDoc)
  const revision = ref(0)
  const publishedRevision = ref(0)
  const draftVersion = ref(0)
  const draftLoaded = ref(false)
  const draftLoadError = ref('')
  const version = computed(() => editor.value ? draftVersion.value : reader.value?.version ?? 0)
  const loaded = computed(() => editor.value ? draftLoaded.value : Boolean(reader.value))
  const loadError = computed(() => editor.value ? draftLoadError.value : readerError.value)
  const saveError = ref('')
  const failedPublish = ref(false)
  const conflict = ref(false)
  const busy = ref<'reload' | 'save' | 'publish' | ''>('')
  const feedback = ref<Feedback>()
  const telemetry = shallowRef<Telemetry>()
  // Use one deadline for the header, the 3D view and all reading panels. A slow
  // poll must not leave a green connection indicator after a gateway timeout.
  watch(telemetry, (frame, _, cleanup) => {
    if (!frame) return
    const deadline = nextDeadline(frame)
    if (!Number.isFinite(deadline)) return
    const epoch = stationEpoch.get(frame) ?? Date.now() - performance.now()
    let timer: number | undefined
    const check = () => {
      if (telemetry.value !== frame) return
      const now = epoch + performance.now()
      if (now < deadline) {
        timer = window.setTimeout(check, Math.min(2_147_483_647, Math.ceil(deadline - now)))
        return
      }
      const next = expireReadings(frame, now)
      stationEpoch.set(next, epoch)
      telemetry.value = next
    }
    check()
    cleanup(() => window.clearTimeout(timer))
  })
  const telemetryCheck = shallowRef<TelemetryCheck>()
  const telemetryError = ref(false)
  const scenarioPending = ref(false)
  const alarmFeed = provideAlarmFeed()
  let feedbackTimeout: number | undefined
  let timer: number | undefined
  let routeToken = 0
  let readerToken = 0
  let readerCheckedAt = -Infinity
  let draftRequest: Promise<void> | undefined
  let telemetryToken = 0
  let telemetryPending = false

  const dirty = computed(() => draftDoc.value !== saved.value && JSON.stringify(draftDoc.value) !== JSON.stringify(saved.value))
  const readonly = computed(() => !editor.value || preview.value || !allows('drawings.edit'))
  const locked = computed(() => readonly.value || !loaded.value || busy.value === 'reload' || busy.value === 'publish')
  const points = computed(() => telemetry.value?.points ?? [])
  const pointById = computed(() => new Map(points.value.map(point => [point.id, point])))
  const itemById = computed(() => new Map(doc.value.items.map(item => [item.id, item])))
  const selectedItems = computed(() => selected.value.flatMap(id => {
    const item = itemById.value.get(id)
    return item ? [item] : []
  }))
  const alarms = computed(() => points.value.filter(point => point.quality === 'alarm'))
  const issues = computed(() => doc.value.items.flatMap(item => {
    let reason = ''
    if (item.pointId) {
      const point = pointById.value.get(item.pointId)
      if (!needsPoint(item.kind)) reason = '此图元类型不支持绑定'
      else if (!point) reason = '找不到绑定的测点'
      else if (!accepts(item.kind, point)) reason = '测点类型不匹配'
    } else if (needsPoint(item.kind)) reason = '缺少测点绑定'
    return reason ? [{ id: item.id, label: item.label || labels[item.kind], reason }] : []
  }))

  function notify(text: string, error = false) {
    feedback.value = { text, error }
    window.clearTimeout(feedbackTimeout)
    feedbackTimeout = window.setTimeout(() => { feedback.value = undefined }, error ? 6500 : 3500)
  }

  function select(ids: string[]) {
    if (ids.length === selected.value.length && ids.every((id, index) => id === selected.value[index])) return
    const selection = editor.value ? draftSelection : viewerSelection
    selection.value = ids
  }

  function apply(next: Doc, selection = selected.value) {
    if (locked.value || JSON.stringify(next) === JSON.stringify(doc.value)) return false
    past.value = [...past.value.slice(-99), { doc: doc.value, selected: selected.value }]
    future.value = []
    draftDoc.value = next
    select(selection)
    if (!conflict.value) saveError.value = ''
    return true
  }

  function undo() {
    const frame = past.value.at(-1)
    if (locked.value || !frame) return
    future.value = [...future.value, { doc: doc.value, selected: selected.value }]
    past.value = past.value.slice(0, -1)
    draftDoc.value = frame.doc
    select(frame.selected)
  }

  function redo() {
    const frame = future.value.at(-1)
    if (locked.value || !frame) return
    past.value = [...past.value, { doc: doc.value, selected: selected.value }]
    future.value = future.value.slice(0, -1)
    draftDoc.value = frame.doc
    select(frame.selected)
  }

  function addItem(kind: Kind, x?: number, y?: number) {
    if (locked.value) return
    const offset = (doc.value.items.length % 5) * 18
    const item = makeItem(kind, x ?? 930 + offset, y ?? 150 + offset)
    apply({ ...doc.value, items: [...doc.value.items, item] }, [item.id])
    return item
  }

  function updateItem(id: string, change: Partial<Item>) {
    apply({ ...doc.value, items: doc.value.items.map(item => item.id === id ? { ...item, ...change } : item) })
  }

  function bindPoint(id: string, pointId: string) {
    if (locked.value) return
    const item = itemById.value.get(id)
    const point = pointById.value.get(pointId)
    if (!item || !point || !accepts(item.kind, point)) {
      notify('此图元与所选测点的类型不匹配。', true)
      return
    }
    if (item.pointId === pointId) return
    updateItem(id, item.kind === 'meter' ? { pointId, label: point.name } : { pointId })
    select([id])
  }

  function dropPoint(pointId: string, x: number, y: number, targetId?: string) {
    if (locked.value) return
    if (targetId) return bindPoint(targetId, pointId)
    const point = pointById.value.get(pointId)
    if (!point) return
    const item = { ...makeItem(point.id.endsWith('.s') ? 'lamp' : 'meter', x, y), label: point.name, pointId }
    apply({ ...doc.value, items: [...doc.value.items, item] }, [item.id])
  }

  function remove() {
    const ids = new Set(selected.value)
    if (!ids.size) return
    apply({ ...doc.value, items: doc.value.items.filter(item => !ids.has(item.id)), wires: doc.value.wires.filter(wire => !ids.has(wire.id) && !ids.has(wire.from.id) && !ids.has(wire.to.id)) }, [])
  }

  function duplicate() {
    if (locked.value || !selectedItems.value.length) return
    const copies = new Map(selectedItems.value.map(item => [item.id, { ...item, id: makeItem(item.kind, item.x, item.y).id, x: Math.min(item.x + 24, 1120 - item.w / 2), y: Math.min(item.y + 24, 720 - item.h / 2) }]))
    const wires = doc.value.wires.flatMap(wire => {
      const from = copies.get(wire.from.id)
      const to = copies.get(wire.to.id)
      if (!from || !to) return []
      return [{ id: `wire-${crypto.randomUUID()}`, from: { ...wire.from, id: from.id }, to: { ...wire.to, id: to.id } }]
    })
    const nextItems = [...copies.values()]
    apply({ ...doc.value, items: [...doc.value.items, ...nextItems], wires: [...doc.value.wires, ...wires] }, nextItems.map(item => item.id))
    const bindings = new Set(nextItems.flatMap(item => item.pointId ? [item.pointId] : []))
    if (bindings.size) notify(`已复制 ${nextItems.length} 个图元，沿用 ${bindings.size} 个测点绑定。`)
  }

  function align(axis: 'x' | 'y') {
    if (locked.value || selectedItems.value.length < 2) return
    const ids = new Set(selectedItems.value.map(item => item.id))
    const coordinate = selectedItems.value[0][axis]
    apply({ ...doc.value, items: doc.value.items.map(item => ids.has(item.id) ? { ...item, [axis]: coordinate } : item) })
  }

  function acceptDraft(result: Draft, replace: boolean) {
    revision.value = result.revision
    draftVersion.value = result.version
    publishedRevision.value = result.publishedRevision
    saved.value = result.doc
    saveError.value = ''
    failedPublish.value = false
    conflict.value = false
    if (!replace) return
    draftDoc.value = result.doc
    past.value = []
    future.value = []
    draftSelection.value = []
  }

  async function loadReader() {
    if (!allows('drawings.view') || readerPending.value || (pointsPage.value && !canOpen('live'))) return
    const token = readerToken
    readerPending.value = true
    try {
      const result = example.value
        ? { doc: await request<Doc>('/api/example'), version: 0 }
        : await request<Live>('/api/live')
      if (token !== readerToken) return
      readerCheckedAt = performance.now()
      readerError.value = ''
      const previous = reader.value
      if (previous?.version === result.version && !example.value) return
      reader.value = result
      const ids = new Set([...result.doc.items, ...result.doc.wires].map(object => object.id))
      viewerSelection.value = viewerSelection.value.filter(id => ids.has(id))
      if (previous && live.value && previous.version !== result.version) notify(`已切换到发布版本 V${result.version}。`)
    } catch (error) {
      if (token === readerToken) readerError.value = errorText(error)
    } finally {
      if (token === readerToken) readerPending.value = false
    }
  }

  async function reload() {
    if (editor.value) return loadDraft()
    if (live.value || pointsPage.value || example.value) return loadReader()
  }

  function loadDraft() {
    if (draftRequest) return draftRequest
    if (busy.value) return
    busy.value = 'reload'
    draftLoadError.value = ''
    draftRequest = request<Draft>('/api/draft').then(result => {
      acceptDraft(result, true)
      draftLoaded.value = true
    }).catch(error => {
      draftLoadError.value = errorText(error)
    }).finally(() => {
      draftRequest = undefined
      busy.value = ''
    })
    return draftRequest
  }

  async function save(publish = false) {
    if (!editor.value || preview.value || !loaded.value || busy.value || !allows(publish ? 'drawings.publish' : 'drawings.edit')) return
    const snapshot = draftDoc.value
    busy.value = publish ? 'publish' : 'save'
    saveError.value = ''
    failedPublish.value = false
    try {
      if (dirty.value && allows('drawings.edit')) {
        const result = await request<Draft>('/api/draft', 'PUT', { revision: revision.value, doc: snapshot })
        acceptDraft(result, false)
      }
      if (publish) {
        const result = await request<Draft>('/api/publish', 'POST', { revision: revision.value })
        acceptDraft(result, false)
        notify(`已发布 V${result.version}，运行页将自动更新。`)
      } else {
        notify('草稿已保存。')
      }
    } catch (error) {
      conflict.value = error instanceof ApiError && error.status === 409
      failedPublish.value = publish
      saveError.value = conflict.value ? '服务器上的草稿有更新。本地修改仍保留，请先核对后重新加载。' : errorText(error)
      notify(saveError.value, true)
    } finally {
      busy.value = ''
    }
  }

  function acceptTelemetry(result: Telemetry, refreshAlarms = false) {
    const previousScenario = telemetry.value?.scenario
    telemetry.value = result
    telemetryError.value = false
    telemetryCheck.value = { connected: true, time: result.timestamp }
    if (refreshAlarms || (previousScenario && previousScenario !== result.scenario)) alarmFeed.invalidate()
  }

  async function refreshTelemetry() {
    if (!canReadTelemetry() || telemetryPending || scenarioPending.value) return
    telemetryPending = true
    const pointToken = telemetryToken
    try {
      const result = await request<Telemetry>('/api/telemetry')
      if (pointToken !== telemetryToken) return
      acceptTelemetry(result)
    } catch (error) {
      if (pointToken !== telemetryToken) return
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return
      telemetryError.value = true
      telemetryCheck.value = { connected: false, time: Date.now() }
      if (telemetry.value) telemetry.value = invalidateFrame(telemetry.value, 'requestFailed')
    } finally {
      telemetryPending = false
    }
  }

  function poll() {
    void refreshTelemetry()
    if ((live.value || pointsPage.value) && performance.now() - readerCheckedAt >= 500) void loadReader()
  }

  async function setScenario(scenario: Scenario) {
    if (!editor.value || !allows('drawings.edit') || scenarioPending.value) return
    scenarioPending.value = true
    telemetryToken += 1
    try {
      acceptTelemetry(await request<Telemetry>('/api/scenario', 'POST', { scenario }), true)
    } catch (error) {
      notify(errorText(error), true)
    } finally {
      scenarioPending.value = false
    }
  }

  watch(route, (next, previous) => {
    routeToken += 1
    preview.value = false
    viewerSelection.value = []
    feedback.value = undefined
    if (readerMode(next) !== readerMode(previous)) {
      readerToken += 1
      readerCheckedAt = -Infinity
      reader.value = undefined
      readerError.value = ''
      readerPending.value = false
    }
    if (!editor.value || !draftLoaded.value) void reload()
  }, { flush: 'sync' })

  async function useExample() {
    if (!allows('drawings.edit') || !example.value || !reader.value || busy.value) return
    const sample = reader.value.doc
    navigateTo(routeHref('editor'))
    const token = routeToken
    await draftRequest
    if (token !== routeToken || !draftLoaded.value) return
    const changed = apply(sample, [])
    notify(changed ? '模板已载入编辑区，可撤销。请手动保存或发布。' : '当前编辑区已使用此模板。')
  }

  function beforeUnload(event: BeforeUnloadEvent) {
    if (dirty.value) event.preventDefault()
  }

  onMounted(() => {
    if (editor.value || example.value) void reload()
    poll()
    timer = window.setInterval(poll, 1800)
    window.addEventListener('beforeunload', beforeUnload)
  })

  onBeforeUnmount(() => {
    window.clearInterval(timer)
    window.clearTimeout(feedbackTimeout)
    window.removeEventListener('beforeunload', beforeUnload)
  })

  return { location, route, editor, live, example, pointsPage, requestedPoint, draftLoaded, useExample, preview, doc, selected, selectedItems, past, future, revision, publishedRevision, version, loaded, loadError, saveError, failedPublish, conflict, busy, feedback, telemetry, telemetryCheck, telemetryError, alarmFeed, scenarioPending, dirty, readonly, locked, points, pointById, alarms, issues, notify, select, apply, undo, redo, addItem, updateItem, bindPoint, dropPoint, remove, duplicate, align, reload, save, setScenario, refreshTelemetry }
}

