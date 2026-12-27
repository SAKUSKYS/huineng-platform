import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch, type Ref } from 'vue'
import { siteDateTime } from '../energyCalendar'
import { apiFetch, session } from '../session'

export type Channel = { gatewayId: string; lastAt: number | null; connected: boolean }
export type Status = 'normal' | 'attention' | 'alarm' | 'fault' | 'offline'
export const states: Record<Status, string> = { normal: '正常', attention: '预警', alarm: '火警', fault: '故障', offline: '离线' }
export type Sensor = {
  id: string; camera: string; zone: string; name: string; kind: string; gatewayId: string; state: Status
  unit: string; labels: string[]; value: number | null; time: number; lastValue?: number | null; lastState?: Status
}
export type FireEvent = {
  id: string; point: string; camera: string; zone: string; title: string
  level: Status | 'record'; time: number; endedAt: number | null; imageAt?: number | null
}
export type FireSample = [number, number | null, Status]
export type Trend = { id: string; minutes: number; samples: FireSample[] }
export type Feed = { mode: 'simulation' | 'ingest'; channels: Channel[]; generatedAt: number }
export type FireReport = Feed & { sensors: Sensor[]; events: FireEvent[]; trend: Trend | null }
export type Camera = {
  id: string; name: string; zone: string; gatewayId: string; time: number; state: Status
  source: 'model' | 'camera'; devices: string[]; classes: string[]; width: number; height: number
  offset?: number; fps?: number; frames?: number
  detector?: { name:string; kind:string; minScore:number; hitFrames:number }
}
export type Observation = { id: string; camera: string; zone: string; kind: string; time: number; title: string; score?: number }
export type Rect = [number, number, number, number]
export type Track = {
  camera: string; frames: number; fps: number; width: number; height: number
  tracks: Record<string, (Rect | null)[]>
  recognition?: {
    name:string; kind:string; minScore:number; clipSha256:string
    frames:[number,number,number,number,number][][]
  }
}
export type ImageFrame = {
  camera: string; jpeg: string; time: number; width: number; height: number
  boxes: [string, number, number, number, number, number][]
}
export type VideoReport = Feed & { cameras: Camera[]; events: Observation[]; track: Track | null; frame: ImageFrame | null; frameTimes?: number[] }
export type Detection = { key: string; kind: string; title: string; score: number | null; box: Rect }
const classes: Record<string, string> = {
  smoke: '烟雾', fire: '火焰', flame: '火焰', vehicle: '车辆', vest: '反光衣',
  person: '巡检人员', helmet: '安全帽', rover: '巡检车', extinguisher: '灭火器',
  pump: '消防泵组', switchgear: '开关柜', ats: '双电源柜', transformer: '变压器', storage: '储能柜',
  motor: '电机泵组', chiller: '冷水机组', inverter: '逆变器', array: '光伏阵列', rack: '电池簇',
}
export const labelFor = (kind: string) => Object.hasOwn(classes, kind) ? classes[kind]! : kind
export const clock = (time?: number | null) => time ? siteDateTime(time, true).slice(11) : '—'
export const stamp = (time?: number | null) => time ? siteDateTime(time, true).slice(5) : '—'
export const rounded = (v: number) => String(+v.toFixed(3))
export function valueText(sensor?: Sensor, value = sensor?.value) {
  if (value == null || !sensor) return '—'
  return sensor.labels[value] ?? rounded(value) + (sensor.unit ? ' ' + sensor.unit : '')
}
export function matches(query: string, ...items: string[]) {
  const subject = items.join(' ').normalize('NFKC').toLowerCase()
  return query.trim().normalize('NFKC').toLowerCase().split(/\s+/).every(word => subject.includes(word))
}
export function normalizedTime(ms: number, length: number) {
  return ((ms % length) + length) % length
}

export function detections(camera: Camera, track: Track | null | undefined, index: number, frame?: ImageFrame | null, recognition=false): Detection[] {
  if (camera.source === 'camera') {
    if (!frame || frame.camera !== camera.id) return []
    return frame.boxes.map(([kind, x, y, w, h, score], i) => ({
      key: kind + '-' + i, kind, title: labelFor(kind), score, box: [x, y, w, h],
    }))
  }
  if (!track || track.camera !== camera.id || index < 0) return []
  if (recognition) {
    const layer = track.recognition
    if (!layer || layer.kind !== camera.detector?.kind || layer.name !== camera.detector.name) return []
    return (layer.frames[index] || []).map(([x,y,w,h,score],i) => ({
      key: layer.kind+'-'+i, kind:layer.kind, title:labelFor(layer.kind), score:score/10000,
      box:[x/10000,y/10000,w/10000,h/10000],
    }))
  }
  return Object.entries(track.tracks).flatMap(([kind, series]) => {
    const box = series[series.length === 1 ? 0 : index]
    if (!box) return []
    return [{ key: kind, kind, title: labelFor(kind), score: null,
      box: box.map(n => n / 10000) as Rect }]
  })
}

function isFeed(data: FireReport | VideoReport): data is FireReport | VideoReport {
  if (!data || !Number.isSafeInteger(data.generatedAt) || !Array.isArray(data.channels) ||
    !Array.isArray(data.events) || !['simulation', 'ingest'].includes(data.mode)) return false
  if ('sensors' in data) return Array.isArray(data.sensors) && data.sensors.every(row =>
    row && typeof row.id === 'string' && typeof row.zone === 'string' && Array.isArray(row.labels) &&
    Object.hasOwn(states, row.state)) && (!data.trend || Array.isArray(data.trend.samples))
  return Array.isArray(data.cameras) && data.cameras.every(c =>
    c && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,47}$/.test(c.id) && Array.isArray(c.devices) &&
    Array.isArray(c.classes) && c.width > 0 && c.height > 0 &&
    (data.mode === 'ingest' ? c.source === 'camera' : c.source === 'model' && c.frames && c.fps)) &&
    (!data.frame || Array.isArray(data.frame.boxes) && typeof data.frame.jpeg === 'string') &&
    (!data.track || data.track.tracks != null && data.track.frames > 0 &&
      (!data.track.recognition || validLayer(data.track)))
}

function validLayer(track: Track) {
  const layer=track.recognition
  return !!layer && layer.name==='YOLOX' && layer.kind==='person' && Number.isInteger(layer.minScore) &&
    layer.minScore > 0 && layer.minScore <= 10000 && Array.isArray(layer.frames) && layer.frames.length===track.frames &&
    layer.frames.every(frame=>Array.isArray(frame) && frame.length<=48 && frame.every(box=>
      Array.isArray(box) && box.length===5 && box.every(Number.isInteger) && box[4]>=layer.minScore && box[4]<=10000 &&
      box[2]>0 && box[3]>0 && box[2]<=10000 && box[3]<=10000 &&
      box[2]-1<=2*box[0] && 2*box[0]<=20001-box[2] && box[3]-1<=2*box[1] && 2*box[1]<=20001-box[3]))
}

// Separate fast source observations from immutable video files. A late response
// cannot populate a different station, point, channel or account.
export function useWatchFeed<T extends FireReport | VideoReport>(url: Ref<string>, interval = 3000) {
  const data = shallowRef<T>()
  const loading = ref(false)
  const error = ref('')
  const expired = ref(false)
  const identity = computed(() => session.value?.user?.id ?? session.value?.mode)
  let timer: number | undefined
  let aging: number | undefined
  let current: AbortController | undefined
  let stopped = false

  function reset(keepReport = false) {
    current?.abort()
    current = undefined
    window.clearTimeout(timer)
    if (!keepReport) {
      window.clearTimeout(aging)
      data.value = undefined
      expired.value = false
    }
    loading.value = false
    if (!keepReport) error.value = ''
  }
  async function refresh() {
    window.clearTimeout(timer)
    if (!url.value || current || stopped || document.hidden) return
    const request = new AbortController()
    current = request
    loading.value = true
    let retry = true
    try {
      const response = await apiFetch(url.value, {
        cache: 'no-store', signal: AbortSignal.any([request.signal, AbortSignal.timeout(6500)]),
      })
      if (request !== current) return
      if (!response.ok) {
        if ([400, 401, 403, 404, 410].includes(response.status)) {
          data.value = undefined
          retry = false
        }
        const body = await response.json().catch(() => null)
        if (request !== current) return
        error.value = typeof body?.error === 'string' ? body.error : '暂时无法读取监测数据'
        return
      }
      const next: T = await response.json()
      if (request !== current) return
      if (!isFeed(next) || ('sensors' in next) !== url.value.startsWith('/api/fire-monitoring')) throw Error()
      data.value = next
      error.value = ''
      expired.value = false
      window.clearTimeout(aging)
      aging = window.setTimeout(() => { expired.value = true }, 8200)
    } catch {
      if (request === current) error.value = '采集接口暂不可用'
    } finally {
      if (request === current) {
        current = undefined
        loading.value = false
        if (!stopped && retry && interval > 0) timer = window.setTimeout(refresh, interval)
      }
    }
  }

  watch([url, identity], ([path, user], [previous, owner]) => {
    reset(!!path && !!previous && user === owner && path.split('?')[0] === previous.split('?')[0])
    void refresh()
  }, { immediate: true })
  function visible() { if (!document.hidden) void refresh() }
  onMounted(() => document.addEventListener('visibilitychange', visible))
  onBeforeUnmount(() => {
    stopped = true
    reset()
    document.removeEventListener('visibilitychange', visible)
  })
  const stale = computed(() => expired.value || !!error.value)
  return { data, error, loading, refresh, stale }
}
