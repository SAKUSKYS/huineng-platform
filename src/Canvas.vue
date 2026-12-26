<script setup lang="ts">
import { computed, ref, shallowRef, useId, watch } from 'vue'
import ElectricalGlyph from './ElectricalGlyph.vue'
import { useSimulationSwitch } from './simulationSwitch'
import { accepts, kinds, type Doc, type Item, type Kind, type Point, type Port, type Voltage, type Wire } from './model'

type Position = { x: number; y: number }
type Endpoint = Wire['from']
type Gesture =
  | { mode: 'pan'; pointer: number; client: Position; origin: Position; scale: number }
  | { mode: 'move'; pointer: number; start: Position; client: Position; ids: string[]; anchor: Item; collapse: boolean; delta: Position | null }
  | { mode: 'box'; pointer: number; start: Position; end: Position; ids: string[] }
  | { mode: 'connect'; pointer: number; from: Endpoint; client: Position; start: Position; end: Position; target: Endpoint | null }

const props = defineProps<{ doc: Doc; points: Point[]; selected: string[]; readonly: boolean }>()
const emit = defineEmits<{
  select: [ids: string[]]
  change: [doc: Doc]
  zoom: [percent: number]
  dropItem: [kind: Kind, x: number, y: number]
  dropPoint: [pointId: string, x: number, y: number, targetId?: string]
}>()

const paper = { w: 1120, h: 720 }
const ports: Port[] = ['top', 'right', 'bottom', 'left']
const direction: Record<Port, Position> = {
  top: { x: 0, y: -1 }, right: { x: 1, y: 0 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 },
}
const kindType = 'application/x-yd-kind'
const pointType = 'application/x-yd-point'
const bindingKinds: Kind[] = ['meter', 'breaker', 'switch', 'lamp']
const svg = ref<SVGSVGElement | null>(null)
const camera = ref({ x: 0, y: 0, zoom: 1 })
const panMode = ref(false)
const gesture = shallowRef<Gesture | null>(null)
const hovered = ref('')
const dropTarget = ref('')
const patternId = useId()
const numberFormat = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false })

const viewBox = computed(() => `${camera.value.x} ${camera.value.y} ${paper.w / camera.value.zoom} ${paper.h / camera.value.zoom}`)
const points = computed(() => new Map(props.points.map(point => [point.id, point])))
const selected = computed(() => new Set(props.selected))
const offline = computed(() => props.points.length > 0 && props.points.every(point => point.quality === 'stale'))
const items = computed(() => {
  const move = gesture.value
  if (move?.mode !== 'move' || !move.delta) return props.doc.items
  const { x, y } = move.delta
  return props.doc.items.map(item => move.ids.includes(item.id) ? { ...item, x: item.x + x, y: item.y + y } : item)
})
const itemIndex = computed(() => new Map(items.value.map(item => [item.id, item])))
const control = useSimulationSwitch()
function switchBinding(item?: Item) {
  if (props.readonly && item?.pointId && (item.kind === 'breaker' || item.kind === 'switch') && control?.has(item.pointId))
    return item.pointId
}
const geometry = computed(() => props.doc.wires.flatMap(wire => {
  const from = itemIndex.value.get(wire.from.id)
  const to = itemIndex.value.get(wire.to.id)
  if (!from || !to) return []
  const start = portPosition(from, wire.from.port, to)
  const end = portPosition(to, wire.to.port, from)
  const vertices = orthogonal(start, wire.from.port, end, wire.to.port)
  const voltage = voltageAt(from, wire.from.port) ?? voltageAt(to, wire.to.port)
  return [{ wire, vertices, points: polyline(vertices), voltage, junctions: [
    ...(from.kind === 'bus' ? [start] : []), ...(to.kind === 'bus' ? [end] : []),
  ] }]
}))
const connectedVoltages = computed(() => {
  const voltages = new Map<string, Voltage>()
  for (const { wire, voltage } of geometry.value) {
    if (voltage === undefined) continue
    voltages.set(wire.from.id, voltage)
    voltages.set(wire.to.id, voltage)
  }
  return voltages
})
const box = computed(() => gesture.value?.mode === 'box' ? boxBounds(gesture.value.start, gesture.value.end) : null)
const preview = computed(() => {
  const connect = gesture.value
  if (connect?.mode !== 'connect') return ''
  const item = itemIndex.value.get(connect.from.id)
  const target = connect.target && itemIndex.value.get(connect.target.id)
  if (!item) return ''
  const start = item.kind === 'bus' && target ? portPosition(item, connect.from.port, target) : connect.start
  if (target && connect.target) {
    const end = portPosition(target, connect.target.port, item)
    return polyline(orthogonal(start, connect.from.port, end, connect.target.port))
  }
  const vector = direction[connect.from.port]
  const stub = { x: start.x + vector.x * 14, y: start.y + vector.y * 14 }
  const bend = vector.x ? { x: stub.x, y: connect.end.y } : { x: connect.end.x, y: stub.y }
  return polyline([start, stub, bend, connect.end])
})

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

function voltageAt(item: Item, port?: Port): Voltage | undefined {
  if (item.voltage === 0.4) return item.voltage
  const high = item.voltage === 10 || /^10\s*kV\b/i.test(item.label)
    || (item.kind === 'transformer' && /10\s*\/\s*0\.4\s*kV/i.test(item.label))
  if (high) return item.kind === 'transformer' && port === 'bottom' ? 0.4 : 10
  if (/^0\.4\s*kV\b/i.test(item.label) || /^(in1|out[1-4])\./.test(item.pointId ?? '')) return 0.4
}

function voltageClass(voltage?: Voltage) {
  return voltage === 10 ? 'voltage-high' : voltage === 0.4 ? 'voltage-low' : ''
}

function feederOrientation(item: Item) {
  return item.orientation ?? (item.id === 'incoming' && item.kind === 'load' && voltageAt(item) === 10 ? 'up' : undefined)
}

function equipmentLabel(item: Item) {
  const position = item.labelPosition ?? (item.kind === 'load' ? 'below' : item.kind === 'transformer' || item.kind === 'breaker' ? 'left' : 'right')
  if (position === 'above' || position === 'below') {
    return { x: 0, y: position === 'below' ? item.h / 2 + 16 : -item.h / 2 - 10, anchor: 'middle' as const }
  }
  if (position === 'left') return { x: -item.w / 2 - 9, y: -2, anchor: 'end' as const }
  return { x: item.w / 2 + 9, y: -2, anchor: 'start' as const }
}

function phaseClass(item: Item) {
  const match = /\.(?:i([abc])|u([abc])[abc])$/.exec(item.pointId ?? '')
  return match ? `phase-${match[1] ?? match[2]}` : ''
}

function snap(value: number) {
  return Math.round(value / 8) * 8
}

function toCanvas(event: { clientX: number; clientY: number }): Position {
  const transform = svg.value?.getScreenCTM()
  if (!transform) return { x: 0, y: 0 }
  const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(transform.inverse())
  return { x: point.x, y: point.y }
}

function boxBounds(a: Position, b: Position) {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) }
}

function portPosition(item: Item, port: Port, near: Position = item): Position {
  if (item.kind === 'bus') {
    const edge = item.w / 2
    const inset = Math.min(8, edge)
    const x = port === 'left' ? item.x - edge : port === 'right' ? item.x + edge : clamp(near.x, item.x - edge + inset, item.x + edge - inset)
    return { x, y: item.y }
  }
  const vector = direction[port]
  return { x: item.x + vector.x * item.w / 2, y: item.y + vector.y * item.h / 2 }
}

function handlePosition(item: Item, port: Port, near: Position = item): Position {
  const anchor = portPosition(item, port, near)
  if (item.kind !== 'bus') return anchor
  return { x: anchor.x, y: anchor.y + 10 * direction[port].y }
}

function orthogonal(start: Position, from: Port, end: Position, to: Port): Position[] {
  const aDirection = direction[from]
  const bDirection = direction[to]
  const faceEachOther = (end.x - start.x) * aDirection.x + (end.y - start.y) * aDirection.y > 0
    && (start.x - end.x) * bDirection.x + (start.y - end.y) * bDirection.y > 0
  if (faceEachOther && ((start.x === end.x && aDirection.y && bDirection.y) || (start.y === end.y && aDirection.x && bDirection.x))) {
    return [start, end]
  }

  const gap = Math.min(14, Math.max(4, Math.hypot(end.x - start.x, end.y - start.y) / 4))
  const a = { x: start.x + aDirection.x * gap, y: start.y + aDirection.y * gap }
  const b = { x: end.x + bDirection.x * gap, y: end.y + bDirection.y * gap }
  if (aDirection.y && bDirection.y) {
    if (faceEachOther) {
      const middle = (a.y + b.y) / 2
      return [start, { x: a.x, y: middle }, { x: b.x, y: middle }, end]
    }
    if (aDirection.y === bDirection.y && a.x !== b.x) {
      const lane = aDirection.y > 0 ? Math.max(a.y, b.y) : Math.min(a.y, b.y)
      return [start, { x: a.x, y: lane }, { x: b.x, y: lane }, end]
    }
    const lane = Math.max(a.x, b.x) + gap * 2
    return [start, a, { x: lane, y: a.y }, { x: lane, y: b.y }, b, end]
  }
  if (aDirection.x && bDirection.x) {
    if (faceEachOther) {
      const middle = (a.x + b.x) / 2
      return [start, { x: middle, y: a.y }, { x: middle, y: b.y }, end]
    }
    if (aDirection.x === bDirection.x && a.y !== b.y) {
      const lane = aDirection.x > 0 ? Math.max(a.x, b.x) : Math.min(a.x, b.x)
      return [start, { x: lane, y: a.y }, { x: lane, y: b.y }, end]
    }
    const lane = Math.max(a.y, b.y) + gap * 2
    return [start, a, { x: a.x, y: lane }, { x: b.x, y: lane }, b, end]
  }
  if (aDirection.y) {
    if ((b.y - a.y) * aDirection.y >= 0 && (a.x - b.x) * bDirection.x >= 0) {
      return [start, { x: a.x, y: b.y }, end]
    }
    return [start, a, { x: b.x, y: a.y }, b, end]
  }
  if ((b.x - a.x) * aDirection.x >= 0 && (a.y - b.y) * bDirection.y >= 0) {
    return [start, { x: b.x, y: a.y }, end]
  }
  return [start, a, { x: a.x, y: b.y }, b, end]
}

function polyline(vertices: Position[]) {
  return vertices.map(({ x, y }) => `${x},${y}`).join(' ')
}

function nearestPort(position: Position, source: string): Endpoint | null {
  let target: Endpoint | null = null
  let distance = 14 / (svg.value?.getScreenCTM()?.a || 1)
  for (const item of items.value) {
    if (item.id === source) continue
    for (const port of ports) {
      const handle = handlePosition(item, port, position)
      const next = Math.hypot(handle.x - position.x, handle.y - position.y)
      if (next < distance) {
        distance = next
        target = { id: item.id, port }
      }
    }
  }
  return target
}

function boundPoint(item: Item) {
  const point = item.pointId && points.value.get(item.pointId)
  return point && accepts(item.kind, point) ? point : undefined
}

function quality(item: Item) {
  if (!bindingKinds.includes(item.kind)) return offline.value ? 'stale' : 'static'
  if (!item.pointId) return 'unbound'
  const point = boundPoint(item)
  if (!point) return 'missing'
  if (point.quality === 'stale') return 'stale'
  if (point.value === null) return 'missing'
  return point.quality
}

function hasValue(item: Item) {
  const state = quality(item)
  return state === 'good' || state === 'alarm'
}

function isOpen(item: Item) {
  return (item.kind === 'breaker' || item.kind === 'switch') && hasValue(item) && boundPoint(item)?.value === 0
}

function status(item: Item) {
  const state = quality(item)
  if (state === 'unbound') return '未绑定'
  if (state === 'missing') return '无数据'
  if (state === 'stale') return '数据失效'
  if (state === 'alarm') return '越限'
  if (item.kind === 'meter') return ''
  if (item.kind === 'lamp') return isOn(item) ? '点亮' : '熄灭'
  return isOn(item) ? '合闸' : '分闸'
}

function isOn(item: Item) {
  return hasValue(item) && boundPoint(item)?.value === 1
}

function meterValue(item: Item) {
  const value = boundPoint(item)?.value
  return hasValue(item) && value != null ? numberFormat.format(value) : '—'
}

function title(item: Item) {
  const point = boundPoint(item)
  const summary = [item.label.replace(/\n/g, ' ')]
  if (point) summary.push(`${point.device} · ${point.name} (${point.id})`)
  if (bindingKinds.includes(item.kind)) {
    const detail = item.kind === 'meter' && hasValue(item) ? `${meterValue(item)} ${point?.unit ?? ''}`.trim() : status(item)
    if (detail) summary.push(detail)
    if (point?.quality === 'stale' && point.time > 0) summary.push(`最近有效 ${new Date(point.time).toLocaleTimeString('zh-CN', { hour12: false })}`)
  }
  if (switchBinding(item)) summary.push(control?.writable.value ? '查看仿真分合闸' : '查看仿真开关记录')
  return summary.join('\n')
}

function setZoom(zoom: number, anchor?: Position) {
  const previous = camera.value
  const next = clamp(zoom, 0.35, props.readonly && (svg.value?.clientWidth ?? 0) < 640 ? 5 : 3)
  if (next === previous.zoom) return
  const center = anchor ?? { x: previous.x + paper.w / (2 * previous.zoom), y: previous.y + paper.h / (2 * previous.zoom) }
  const ratio = previous.zoom / next
  camera.value = {
    x: center.x - (center.x - previous.x) * ratio,
    y: center.y - (center.y - previous.y) * ratio,
    zoom: next,
  }
  emit('zoom', Math.round(next * 100))
}

function fit() {
  camera.value = { x: 0, y: 0, zoom: 1 }
  emit('zoom', 100)
}

function zoomIn() {
  setZoom(camera.value.zoom * 1.2)
}

function zoomOut() {
  setZoom(camera.value.zoom / 1.2)
}

function focusItem(id: string) {
  const item = itemIndex.value.get(id)
  const wire = geometry.value.find(entry => entry.wire.id === id)
  const center = item ?? (wire && wire.vertices[Math.floor(wire.vertices.length / 2)])
  if (!center) return
  const zoom = Math.max(1, camera.value.zoom)
  camera.value = { x: center.x - paper.w / (2 * zoom), y: center.y - paper.h / (2 * zoom), zoom }
  emit('zoom', Math.round(zoom * 100))
}

function setPanMode(enabled: boolean) {
  panMode.value = enabled
}

defineExpose({ fit, zoomIn, zoomOut, focusItem, setPanMode })

function onWheel(event: WheelEvent) {
  const step = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 16 : event.deltaY
  setZoom(camera.value.zoom * Math.exp(-clamp(step, -160, 160) * 0.002), toCanvas(event))
}

function choose(id: string, shift: boolean) {
  const binding = !shift && switchBinding(itemIndex.value.get(id))
  if (binding) return control?.open(binding)
  if (!shift) return emit('select', [id])
  emit('select', selected.value.has(id) ? props.selected.filter(current => current !== id) : [...props.selected, id])
}

function capture(transaction: Gesture, event: PointerEvent) {
  event.preventDefault()
  gesture.value = transaction
  svg.value?.setPointerCapture(event.pointerId)
}

// Read-only drawings use one finger to pan and two to zoom. Defer selection
// until release so moving over a device doesn't open its inspector mid-drag.
const touches = new Map<number, Position>()
let tap: { start: Position; id?: string } | undefined

function startTouch(event: PointerEvent) {
  if (event.pointerType !== 'touch' || !props.readonly || gesture.value) return
  event.stopPropagation()
  event.preventDefault()
  const start = { x: event.clientX, y: event.clientY }
  const target = event.target instanceof Element
    ? event.target.closest<SVGElement>('[data-item-id], [data-wire-id]') : null
  tap = !touches.size && !panMode.value
    ? { start, id: target?.dataset.itemId ?? target?.dataset.wireId } : undefined
  touches.set(event.pointerId, start)
  svg.value?.setPointerCapture(event.pointerId)
}

function moveTouch(event: PointerEvent, previous: Position) {
  const current = { x: event.clientX, y: event.clientY }
  if (tap && Math.hypot(current.x - tap.start.x, current.y - tap.start.y) < 6) return
  tap = undefined
  touches.set(event.pointerId, current)
  if (touches.size > 2) return
  const other = touches.size === 2 ? [...touches.values()].find(point => point !== current) : undefined
  if (other) {
    const distance = (point: Position) => Math.hypot(point.x - other.x, point.y - other.y)
    setZoom(camera.value.zoom * distance(current) / Math.max(1, distance(previous)),
      toCanvas({ clientX: other.x, clientY: other.y }))
  } else {
    const scale = svg.value?.getScreenCTM()?.a || 1
    camera.value.x -= (current.x - previous.x) / scale
    camera.value.y -= (current.y - previous.y) / scale
  }
}

function onBackgroundDown(event: PointerEvent) {
  if (gesture.value) return
  if (event.button === 1 || (event.button === 0 && panMode.value)) {
    capture({
      mode: 'pan', pointer: event.pointerId, client: { x: event.clientX, y: event.clientY }, origin: { x: camera.value.x, y: camera.value.y },
      scale: svg.value?.getScreenCTM()?.a || 1,
    }, event)
  } else if (event.button === 0 && !props.readonly) {
    const position = toCanvas(event)
    capture({ mode: 'box', pointer: event.pointerId, start: position, end: position, ids: event.shiftKey ? [...props.selected] : [] }, event)
  } else if (event.button === 0 && !event.shiftKey) {
    emit('select', [])
  }
}

function onItemDown(event: PointerEvent, item: Item) {
  if (event.button !== 0 || panMode.value || gesture.value) return
  event.stopPropagation()
  if (props.readonly) return choose(item.id, event.shiftKey)
  if (event.shiftKey && selected.value.has(item.id)) return choose(item.id, true)

  const ids = selected.value.has(item.id) ? [...props.selected] : event.shiftKey ? [...props.selected, item.id] : [item.id]
  if (!selected.value.has(item.id)) emit('select', ids)
  capture({
    mode: 'move', pointer: event.pointerId, start: toCanvas(event), client: { x: event.clientX, y: event.clientY },
    ids, anchor: item, collapse: !event.shiftKey && ids.length > 1, delta: null,
  }, event)
}

function onWireDown(event: PointerEvent, id: string) {
  if (event.button !== 0 || panMode.value || gesture.value) return
  event.stopPropagation()
  choose(id, event.shiftKey)
}

function onPortDown(event: PointerEvent, item: Item, port: Port) {
  if (props.readonly || event.button !== 0 || panMode.value || gesture.value) return
  event.stopPropagation()
  const position = toCanvas(event)
  capture({
    mode: 'connect', pointer: event.pointerId, from: { id: item.id, port }, client: { x: event.clientX, y: event.clientY },
    start: portPosition(item, port, position), end: position, target: null,
  }, event)
}

function onPointerMove(event: PointerEvent) {
  const touch = touches.get(event.pointerId)
  if (touch) return moveTouch(event, touch)
  const transaction = gesture.value
  if (!transaction || transaction.pointer !== event.pointerId) return
  if (transaction.mode === 'pan') {
    camera.value = {
      x: transaction.origin.x - (event.clientX - transaction.client.x) / transaction.scale,
      y: transaction.origin.y - (event.clientY - transaction.client.y) / transaction.scale,
      zoom: camera.value.zoom,
    }
    return
  }

  const position = toCanvas(event)
  if (transaction.mode === 'move') {
    if (!transaction.delta && Math.hypot(event.clientX - transaction.client.x, event.clientY - transaction.client.y) < 3) return
    const delta = {
      x: snap(transaction.anchor.x + position.x - transaction.start.x) - transaction.anchor.x,
      y: snap(transaction.anchor.y + position.y - transaction.start.y) - transaction.anchor.y,
    }
    gesture.value = { ...transaction, delta }
  } else if (transaction.mode === 'box') {
    gesture.value = { ...transaction, end: position }
  } else {
    const dragging = Math.hypot(event.clientX - transaction.client.x, event.clientY - transaction.client.y) >= 3
    gesture.value = { ...transaction, end: position, target: dragging ? nearestPort(position, transaction.from.id) : null }
  }
}

function onPointerUp(event: PointerEvent) {
  onPointerMove(event)
  if (touches.delete(event.pointerId)) {
    if (tap?.id) choose(tap.id, event.shiftKey)
    else if (tap) emit('select', [])
    tap = undefined
    return
  }
  const transaction = gesture.value
  if (!transaction || transaction.pointer !== event.pointerId) return
  if (!props.readonly) {
    if (transaction.mode === 'move') {
      if (transaction.delta?.x || transaction.delta?.y) emit('change', { ...props.doc, items: items.value })
      else if (transaction.collapse) emit('select', [transaction.anchor.id])
    } else if (transaction.mode === 'box') {
      finishBox(transaction)
    } else if (transaction.mode === 'connect' && transaction.target) {
      addWire(transaction.from, transaction.target)
    }
  }
  gesture.value = null
  if (svg.value?.hasPointerCapture(event.pointerId)) svg.value.releasePointerCapture(event.pointerId)
}

function finishBox(transaction: Extract<Gesture, { mode: 'box' }>) {
  const bounds = boxBounds(transaction.start, transaction.end)
  const scale = svg.value?.getScreenCTM()?.a || 1
  if (Math.hypot(bounds.w, bounds.h) * scale < 4) return emit('select', transaction.ids)
  const right = bounds.x + bounds.w
  const bottom = bounds.y + bounds.h
  const ids = items.value.filter(item => item.x + item.w / 2 >= bounds.x && item.x - item.w / 2 <= right
    && item.y + item.h / 2 >= bounds.y && item.y - item.h / 2 <= bottom).map(item => item.id)
  const wireIds = geometry.value.filter(entry => entry.vertices.every(point => point.x >= bounds.x && point.x <= right
    && point.y >= bounds.y && point.y <= bottom)).map(entry => entry.wire.id)
  emit('select', [...new Set([...transaction.ids, ...ids, ...wireIds])])
}

function addWire(from: Endpoint, to: Endpoint) {
  const same = (a: Endpoint, b: Endpoint) => a.id === b.id && a.port === b.port
  const existing = props.doc.wires.find(wire => (same(wire.from, from) && same(wire.to, to)) || (same(wire.to, from) && same(wire.from, to)))
  if (existing) return emit('select', [existing.id])
  const wire = { id: crypto.randomUUID(), from, to }
  emit('change', { ...props.doc, wires: [...props.doc.wires, wire] })
  emit('select', [wire.id])
}

function cancelPointer(event: PointerEvent) {
  if (touches.delete(event.pointerId)) tap = undefined
  if (gesture.value?.pointer === event.pointerId) gesture.value = null
}

function itemAt(target: EventTarget | null) {
  const id = target instanceof Element ? target.closest<SVGElement>('[data-item-id]')?.dataset.itemId : undefined
  return id && itemIndex.value.get(id) || undefined
}

function onDragOver(event: DragEvent) {
  const transfer = event.dataTransfer
  if (props.readonly || !transfer) return
  if (!transfer.types.includes(kindType) && !transfer.types.includes(pointType)) return
  event.preventDefault()
  transfer.dropEffect = 'copy'
  const target = itemAt(event.target)
  dropTarget.value = transfer.types.includes(pointType) && target && bindingKinds.includes(target.kind) ? target.id : ''
}

function onDragLeave(event: DragEvent) {
  if (event.relatedTarget instanceof Node && svg.value?.contains(event.relatedTarget)) return
  dropTarget.value = ''
}

function onDrop(event: DragEvent) {
  dropTarget.value = ''
  if (props.readonly || !event.dataTransfer) return
  const kind = event.dataTransfer.getData(kindType) as Kind
  const pointId = event.dataTransfer.getData(pointType)
  if (!kinds.includes(kind) && !pointId) return
  event.preventDefault()
  const position = toCanvas(event)
  const x = snap(position.x)
  const y = snap(position.y)
  if (kinds.includes(kind)) emit('dropItem', kind, x, y)
  else emit('dropPoint', pointId, x, y, itemAt(event.target)?.id)
}

function showPorts(item: Item) {
  return !props.readonly && !panMode.value && (gesture.value?.mode === 'connect' || (!gesture.value && (hovered.value === item.id || selected.value.has(item.id))))
}

function targetHandle(item: Item, port: Port) {
  const transaction = gesture.value
  return transaction?.mode === 'connect' && transaction.target?.id === item.id && transaction.target.port === port
}

function visibleHandle(item: Item, port: Port) {
  const transaction = gesture.value
  return handlePosition(item, port, transaction?.mode === 'connect' && targetHandle(item, port) ? transaction.end : item)
}

watch(() => props.readonly, () => {
  if (!props.readonly) return
  dropTarget.value = ''
  if (!gesture.value || gesture.value.mode === 'pan') return
  const pointer = gesture.value.pointer
  gesture.value = null
  if (svg.value?.hasPointerCapture(pointer)) svg.value.releasePointerCapture(pointer)
})
</script>

<template>
  <svg
    ref="svg"
    class="diagram"
    :class="{ 'diagram-pan': panMode, 'diagram-panning': gesture?.mode === 'pan', 'diagram-moving': gesture?.mode === 'move' && gesture.delta, 'diagram-connecting': gesture?.mode === 'connect' }"
    :viewBox="viewBox"
    role="group"
    aria-label="配电一次图画布"
    @pointerdown.capture="startTouch"
    @pointerdown="onBackgroundDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="cancelPointer"
    @lostpointercapture="cancelPointer"
    @wheel.prevent="onWheel"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <defs>
      <pattern :id="patternId" width="16" height="16" patternUnits="userSpaceOnUse">
        <circle cx="0.8" cy="0.8" r="0.8" fill="#2c4155" opacity=".75" />
      </pattern>
    </defs>
    <rect v-if="!readonly" :x="camera.x - 10000" :y="camera.y - 10000" width="22000" height="22000" :fill="`url(#${patternId})`" pointer-events="none" />

    <g
      v-for="entry in geometry"
      :key="entry.wire.id"
      class="diagram-wire"
      :class="[voltageClass(entry.voltage), { 'wire-muted': offline, 'wire-selected': selected.has(entry.wire.id) }]"
      :data-wire-id="entry.wire.id"
      role="button"
      aria-label="正交连线"
      :aria-pressed="selected.has(entry.wire.id)"
      tabindex="0"
      @pointerdown="onWireDown($event, entry.wire.id)"
      @keydown.enter.prevent="choose(entry.wire.id, $event.shiftKey)"
      @keydown.space.prevent="choose(entry.wire.id, $event.shiftKey)"
    >
      <polyline class="wire-hit" :points="entry.points" />
      <polyline class="wire-line" :points="entry.points" />
    </g>

    <g
      v-for="item in items"
      :key="item.id"
      class="diagram-item"
      :class="[voltageClass(voltageAt(item) ?? connectedVoltages.get(item.id)), `quality-${quality(item)}`, { 'device-open': isOpen(item), 'item-selection': selected.has(item.id), 'item-drop': dropTarget === item.id }]"
      :data-item-id="item.id"
      :data-switch-point="switchBinding(item)"
      :aria-haspopup="switchBinding(item) ? 'dialog' : undefined"
      :transform="`translate(${item.x} ${item.y})`"
      role="button"
      :aria-label="title(item)"
      :aria-pressed="selected.has(item.id)"
      tabindex="0"
      @pointerdown="onItemDown($event, item)"
      @pointerenter="hovered = item.id"
      @pointerleave="hovered = hovered === item.id ? '' : hovered"
      @keydown.enter.prevent="choose(item.id, $event.shiftKey)"
      @keydown.space.prevent="choose(item.id, $event.shiftKey)"
    >
      <title>{{ title(item) }}</title>
      <rect :x="-item.w / 2" :y="-item.h / 2" :width="item.w" :height="item.h" fill="transparent" />
      <rect class="item-outline" :x="-item.w / 2 - 5" :y="-item.h / 2 - 5" :width="item.w + 10" :height="item.h + 10" rx="6" />

      <g v-if="item.kind === 'meter'" class="meter" :class="[phaseClass(item), { 'meter-legacy': item.h >= 44 }]">
        <text class="meter-label" :x="-item.w / 2 + 1" dominant-baseline="central">{{ item.label }}</text>
        <text class="meter-reading" :x="item.w / 2 - 26" text-anchor="end" dominant-baseline="central">{{ meterValue(item) }}</text>
        <text class="meter-unit" :x="item.w / 2 - 21" dominant-baseline="central">{{ boundPoint(item)?.unit }}</text>
        <text v-if="quality(item) === 'alarm'" class="meter-alarm" :x="item.w / 2 + 6" dominant-baseline="central">!</text>
      </g>

      <text v-else-if="item.kind === 'text'" class="text-label" :class="item.annotation && `annotation-${item.annotation}`" text-anchor="middle" dominant-baseline="central">
        <tspan v-for="(line, index) in item.label.split('\n')" :key="index" x="0" :y="(index - (item.label.split('\n').length - 1) / 2) * 18">{{ line }}</tspan>
      </text>

      <template v-else>
        <ElectricalGlyph
          class="symbol"
          :kind="item.kind"
          :x="-item.w / 2"
          :y="-item.h / 2"
          :width="item.w"
          :height="item.h"
          :orientation="feederOrientation(item)"
          :closed="isOn(item)"
          :unknown="!hasValue(item)"
        />
        <text v-if="item.kind === 'bus'" class="bus-label" :x="-item.w / 2" :y="-item.h / 2 - 8">{{ item.label }}</text>
        <text v-else-if="item.label" class="equipment-label" :x="equipmentLabel(item).x" :y="equipmentLabel(item).y" :text-anchor="equipmentLabel(item).anchor">
          <tspan v-for="(line, index) in item.label.split('\n')" :key="index" :x="equipmentLabel(item).x" :dy="index === 0 ? 0 : 18" :class="{ 'equipment-detail': index > 0 }">{{ line }}</tspan>
        </text>
        <text
          v-if="bindingKinds.includes(item.kind)"
          class="equipment-detail device-state"
          :x="equipmentLabel(item).x"
          :y="equipmentLabel(item).y + 18 * item.label.split('\n').length"
          :text-anchor="equipmentLabel(item).anchor"
        >{{ status(item) }}</text>
      </template>
    </g>

    <g v-for="entry in geometry" :key="`junction-${entry.wire.id}`" pointer-events="none" :class="[voltageClass(entry.voltage), { 'wire-muted': offline }]">
      <circle v-for="(point, index) in entry.junctions" :key="index" class="bus-junction" :cx="point.x" :cy="point.y" r="3.15" />
    </g>

    <polyline v-if="preview" class="wire-preview" :class="{ 'preview-snapped': gesture?.mode === 'connect' && gesture.target }" :points="preview" />

    <g v-for="item in items" v-show="showPorts(item)" :key="`ports-${item.id}`" class="port-layer" @pointerenter="hovered = item.id">
      <template v-if="item.kind === 'bus' && gesture?.mode !== 'connect'">
        <rect class="port-strip" :x="item.x - item.w / 2 + 8" :y="item.y - 16" :width="Math.max(0, item.w - 16)" height="12" @pointerdown="onPortDown($event, item, 'top')" />
        <rect class="port-strip" :x="item.x - item.w / 2 + 8" :y="item.y + 4" :width="Math.max(0, item.w - 16)" height="12" @pointerdown="onPortDown($event, item, 'bottom')" />
      </template>
      <g v-for="port in ports" :key="port" :transform="`translate(${visibleHandle(item, port).x} ${visibleHandle(item, port).y})`">
        <circle class="port-hit" :data-port-item="item.id" :data-port="port" r="9" @pointerdown="onPortDown($event, item, port)" />
        <circle class="port-ring" :class="{ 'port-target': targetHandle(item, port) }" :r="targetHandle(item, port) ? 6 : 3.7" />
      </g>
    </g>

    <rect v-if="box" class="selection-box" :x="box.x" :y="box.y" :width="box.w" :height="box.h" />
  </svg>
</template>

<style scoped>
.diagram {
  --line: #a5b5c9;
  --faded: #748294;
  --amber: #ffba68;
  --select: #56aefb;
  display: block;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: #111923;
  color: #e9f0f9;
  font-family: Inter, 'Microsoft YaHei', 'PingFang SC', sans-serif;
  touch-action: none;
  user-select: none;
}

.diagram-pan, .diagram-pan .diagram-item, .diagram-pan .diagram-wire { cursor: grab; }
.diagram-panning, .diagram-panning .diagram-item, .diagram-panning .diagram-wire,
.diagram-moving, .diagram-moving .diagram-item { cursor: grabbing; }
.diagram-connecting { cursor: crosshair; }
.diagram-item, .diagram-wire { cursor: pointer; outline: none; }
.voltage-high { --line: #fe656d; }
.voltage-low { --line: #edd36c; }
.diagram-item { --signal: var(--line); --state: #d1dce9; }
.quality-stale, .quality-missing { --signal: var(--faded); }
.quality-unbound, .quality-stale, .quality-missing { --state: #a7b3c2; }
.device-open { --signal: #83e7a0; --state: #83e7a0; }
.quality-alarm { --signal: var(--amber); --state: var(--amber); }

.wire-hit, .wire-line, .wire-preview {
  fill: none;
  stroke-linejoin: round;
  stroke-linecap: round;
  vector-effect: non-scaling-stroke;
}
.wire-hit { stroke: transparent; stroke-width: 13; pointer-events: stroke; }
.wire-line { stroke: var(--line); stroke-width: 1.3; pointer-events: none; }
.wire-muted { --line: var(--faded); }
.diagram-wire:hover .wire-line, .diagram-wire:focus-visible .wire-line, .wire-selected .wire-line { stroke: var(--select); stroke-width: 2.4; }
.wire-preview { stroke: var(--select); stroke-width: 1.6; stroke-dasharray: 5 4; pointer-events: none; }
.wire-preview.preview-snapped { stroke: #9ad5ff; stroke-dasharray: none; }

.item-outline, .selection-box {
  display: none;
  stroke: var(--select);
  stroke-width: 1.15;
  vector-effect: non-scaling-stroke;
  pointer-events: none;
}
.item-outline { fill: none; stroke-dasharray: 4 3; }
.item-selection .item-outline, .diagram-item:focus-visible .item-outline, .item-drop .item-outline { display: block; }
.item-drop .item-outline { fill: #56aefb22; }
.selection-box { display: block; fill: #56aefb1e; }

.symbol { color: var(--signal); pointer-events: none; }
.bus-junction { fill: var(--line); }

.equipment-label, .text-label { fill: #e4edf7; font-size: 16px; font-weight: 600; }
.equipment-detail { fill: #a8b6c6; font-size: 14px; font-weight: 500; }
.device-state { fill: var(--state); }
.bus-label { fill: var(--signal); font-size: 16px; font-weight: 650; }
.text-label { font-size: 19px; }
.annotation-title { font-size: 26px; font-weight: 650; letter-spacing: .045em; }
.annotation-cabinet { font-size: 16px; letter-spacing: .025em; }
.annotation-note { fill: #a8b6c6; font-size: 14px; font-weight: 500; }

.meter {
  --reading: #e0e9f6;
  fill: var(--reading);
  font-size: 16px;
  font-weight: 600;
}
.meter-reading, .meter-unit, .meter-alarm {
  font-family: 'Cascadia Mono', Consolas, monospace;
  font-variant-numeric: tabular-nums;
}
.meter-unit { font-size: 14px; }
.meter-legacy { font-size: 14px; }
.meter-legacy .meter-unit { font-size: 13px; }
.phase-a { --reading: #f5d676; }
.phase-b { --reading: #8fdfa8; }
.phase-c { --reading: #fc8b96; }
.quality-alarm .meter, .meter-alarm { fill: var(--amber); }
.quality-stale .meter, .quality-missing .meter, .quality-unbound .meter { fill: #92a0b1; }

.port-strip, .port-hit { fill: transparent; cursor: crosshair; }
.port-strip:hover { fill: #56aefb28; }
.port-ring { fill: #10253b; stroke: #73bfff; stroke-width: 1.3; pointer-events: none; }
.port-ring.port-target { fill: #81c9ff; stroke: #d5edff; }
.diagram-connecting .port-layer { pointer-events: none; }
</style>
