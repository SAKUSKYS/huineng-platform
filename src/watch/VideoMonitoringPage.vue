<script setup lang="ts">
import '../business-page.css'
import './watch.css'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import {
  ArrowLeft, CameraOff, Cctv, ChevronLeft, ChevronRight, CirclePlay, Clock3,
  Grid2X2, Grid3X3, Maximize, Minimize, Monitor, Pause, Play, Scan, ScanLine, Search, Video,
} from 'lucide-vue-next'
import type { Delivery, Point } from '../model'
import { deviceCode } from '../deviceData'
import { returnHref, routeHref, updateRouteQuery, useMonitorQuery } from '../navigation'
import { canOpen } from '../permissions'
import { readingReason } from '../readingEvidence'
import { formatValue } from '../useWorkbench'
import SearchHit from '../SearchHit.vue'
import { clock, labelFor, matches, stamp, useWatchFeed, valueText, type Camera, type Detection, type FireReport, type Sensor, type VideoReport } from './watch'
import WatchHeading from './WatchHeading.vue'
import CameraViewport from './CameraViewport.vue'
import MonitoringReadings from './MonitoringReadings.vue'

const props = defineProps<{ vision:boolean; points: Point[]; delivery?: Delivery; telemetryError:boolean }>()
const query = useMonitorQuery()
const page = ref<HTMLElement>()
const directory = ref<HTMLElement>()
const search = ref('')
const requested = computed(() => query.value.get('camera') || '')
const requestedDevice = computed(() => query.value.get('device') || '')
const back = computed(() => returnHref(query.value.get('from'), 'fire-monitoring','station-monitoring','device'))
const route = computed(() => props.vision ? 'vision-monitoring' : 'equipment-monitoring')
const other = computed(() => props.vision ? 'equipment-monitoring' : 'vision-monitoring')
const from = computed(() => routeHref(route.value, query.value))
const replayAt = computed(() => {
  const value = Number(query.value.get('at'))
  return requested.value && Number.isSafeInteger(value) && value>0 ? value : undefined
})
const small = ref(window.innerWidth < 680)
const layout = computed(() => {
  if (props.vision || replayAt.value) return 1
  const count = Number(query.value.get('layout'))
  return [1,4,9].includes(count) ? count : (small.value || requestedDevice.value ? 1 : 4)
})
const panels = [{ count:1, icon:Monitor },{ count:4, icon:Grid2X2 },{ count:9, icon:Grid3X3 }]
const { data, loading, error, refresh, stale } = useWatchFeed<VideoReport>(computed(() => '/api/' + route.value), 2500)
const fire = useWatchFeed<FireReport>(computed(() => !props.vision && canOpen('fire-monitoring') ? '/api/fire-monitoring' : ''),5000)
function reload() {
  void refresh()
  void fire.refresh()
}
const sensors = computed(() => (fire.data.value?.sensors ?? []).map((s):Sensor =>
  fire.stale.value && s.state!=='offline' ? {...s, state:'offline', lastValue:s.value, value:null} : s))
const cameras = computed(() => (data.value?.cameras ?? []).map((c):Camera => stale.value ? {...c,state:'offline'} : c))
const liveCount = computed(() => cameras.value.filter(c=>c.state!=='offline').length)
const devices = computed(() => {
  const map = new Map<string,Point[]>()
  for (const p of props.points) {
    const code = deviceCode(p)
    if (!map.has(code)) map.set(code, [])
    map.get(code)!.push(p)
  }
  return Array.from(map, ([code,rows])=>({ code, name:rows[0].device, rows,
    online:rows.some(p => !readingReason(p,props.delivery,props.telemetryError)) }))
})
const byDevice = computed(() => new Map(devices.value.map(d=>[d.code,d])))
const browseDevices = ref(false)
const filteredDevices = computed(() => devices.value.filter(d=>matches(search.value,d.name,d.code)))
const filterCameras = computed(() => browseDevices.value ? cameras.value : cameras.value.filter(c =>
  matches(search.value, c.id,c.name,c.zone,...c.devices.map(id=>id+' '+(byDevice.value.get(id)?.name??'')), ...c.classes.map(labelFor))))
const camera = computed(() => {
  const list = filterCameras.value
  const chosen = list.find(c => c.id === requested.value)
  if (chosen) return chosen
  if (requested.value && (!search.value || browseDevices.value)) return undefined
  if (!props.vision && requestedDevice.value && !requested.value) {
    return list.filter(c=>c.devices.includes(requestedDevice.value)).sort((a,b)=>a.devices.length-b.devices.length)[0]
  }
  return list[0]
})
const currentDevice = computed(() => {
  const linked = camera.value?.devices ?? []
  const target = requestedDevice.value
  if (target && (!camera.value || linked.includes(target)) && byDevice.value.has(target)) return target
  return linked.find(d=>byDevice.value.has(d)) || ''
})
const screenIndex = computed(() => Math.max(0, filterCameras.value.findIndex(c => camera.value?.id === c.id)))
const currentPage = computed(() => Math.floor(screenIndex.value / layout.value))
const pageCount = computed(() => Math.ceil(filterCameras.value.length/layout.value))
const visible = computed(() => camera.value ? filterCameras.value.slice(currentPage.value * layout.value, (currentPage.value+1) * layout.value) : [])
const paired = computed(() => routeHref(other.value, {camera:camera.value?.id, device:currentDevice.value || undefined, at:replayAt.value, layout:1, from:back.value}))
function primary(c: Camera) {
  const name = c.devices.includes(currentDevice.value) ? currentDevice.value : c.devices[0]
  const d = byDevice.value.get(name)
  if (d) {
    const p = ['p','i','ia','soc','uab','s'].map(k=>d.rows.find(r=>r.id===name+'.'+k)).find(Boolean) ?? d.rows[0]
    return { text:d.name, value:readingReason(p,props.delivery,props.telemetryError)?'失效':formatValue(p) }
  }
  const sensor = sensors.value.find(s=>s.camera===c.id && ['source','pressure','co'].includes(s.kind))
  if (sensor) return { text:sensor.name, value:valueText(sensor) }
  return { text:c.zone, value:'' }
}
const primaryRows = computed(() => new Map(visible.value.map(c=>[c.id, primary(c)])))
const auto = ref(false)
let timer: number | undefined
function choose(id: string, enlarge=false, rotating=false) {
  if (!rotating) auto.value = false
  if (!enlarge && camera.value?.id === id && !replayAt.value) return
  updateRouteQuery({ camera:id || null, device:null, at:null, ...(enlarge || !props.vision && layout.value===1 && requestedDevice.value ? {layout:1} : {}) })
}
function selectDevice(id:string, retain = false) {
  auto.value = false
  updateRouteQuery({device:id, at:null, camera:retain && camera.value ? camera.value.id : null})
}
function turn(by:number, rotating=false) {
  if (pageCount.value<2) return
  const next = (currentPage.value+by+pageCount.value)%pageCount.value
  const target = filterCameras.value[next*layout.value]
  if (target) choose(target.id,false,rotating)
}
function grid(count:number) {
  auto.value = false
  updateRouteQuery({layout:count,at:null})
}
function live() { updateRouteQuery({at:null}) }
function browse(value:boolean) { search.value=''; browseDevices.value=value }
function searchChange() {
  auto.value=false
  if (!browseDevices.value && !camera.value && filterCameras.value.length) choose(filterCameras.value[0].id)
  if (replayAt.value) live()
}
function clearSelection() {
  search.value=''
  auto.value=false
  updateRouteQuery({camera:null,device:null,at:null})
}
const fullscreen = ref(false)
const fullscreenError = ref(false)
function checkFull() { fullscreen.value = document.fullscreenElement === page.value }
function resize() { small.value = window.innerWidth < 680 }
async function full() {
  fullscreenError.value = false
  try {
    if (fullscreen.value) await document.exitFullscreen()
    else if (page.value) await page.value.requestFullscreen()
  } catch { fullscreenError.value = true }
}
watch(auto,running => {
  window.clearInterval(timer)
  if (running) timer = window.setInterval(() => {
    if (!document.hidden && !stale.value) turn(1,true)
  }, 15000)
})
watch(pageCount,total=> { if(total<2) auto.value=false })
watch([() => camera.value?.id, browseDevices], () => {
  directory.value?.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest',inline:'nearest'})
}, {flush:'post'})
onMounted(() => {
  window.addEventListener('resize',resize)
  document.addEventListener('fullscreenchange',checkFull)
})
onBeforeUnmount(() => {
  window.clearInterval(timer)
  window.removeEventListener('resize',resize)
  document.removeEventListener('fullscreenchange',checkFull)
})

const overlay = ref(true)
const highlighted = ref('')
const threshold = ref(0)
const detector = computed(() => props.vision && camera.value?.source==='model' ? camera.value.detector : undefined)
const pickedLayer = ref<boolean>()
const recognition = computed(() => !!detector.value && (pickedLayer.value ?? detector.value.hitFrames > 0))
function pickLayer(inference:boolean) {
  overlay.value = true
  highlighted.value = ''
  pickedLayer.value = inference
}
watch(() => camera.value?.id, () => { pickedLayer.value = undefined })
const all = ref(false)
const objects = shallowRef<Detection[]>([])
const events = computed(() => (data.value?.events || []).filter(e=>all.value || e.camera===camera.value?.id))
function locate(key:string) {
  highlighted.value = key === highlighted.value ? '' : key
  overlay.value = true
}
function detect(rows:Detection[]) {
  objects.value = rows
  if (!rows.some(item=>item.key===highlighted.value)) highlighted.value=''
}
watch([() => camera.value?.id, replayAt], () => { detect([]) })
function replay(id:string, at:number) {
  search.value=''
  updateRouteQuery({camera:id,at,device:null})
}
</script>
<template>
  <main ref="page" class="business-page watch-page video-page" :class="{'vision-page':vision,'video-full':fullscreen}">
    <WatchHeading :title="vision ? '智能设备' : '设备实时监控'" :report="data" :loading="loading" :error="error" :stale="stale" @refresh="reload">
      <a v-if="back && !fullscreen" class="watch-button" :href="back"><ArrowLeft :size="14"/>返回</a>
      <a v-if="canOpen(other) && camera && !fullscreen" :href="paired" class="watch-button">
        <Video v-if="vision" :size="15"/><ScanLine v-else :size="15"/>{{ vision ? '实时监控' : '智能识别' }}
      </a>
      <div v-if="!vision" class="watch-segments">
        <button v-for="opt in panels" :key="opt.count" :aria-pressed="opt.count===layout" :title="opt.count+' 画面'" :aria-label="opt.count+' 画面'" @click="grid(opt.count)">
          <component :is="opt.icon" :size="16"/>
        </button>
      </div>
      <div v-if="fullscreen && pageCount>1" class="watch-actions wall-pager">
        <button aria-label="上一组画面" @click="turn(-1)"><ChevronLeft :size="17"/></button>
        <span>{{ currentPage+1 }} / {{ pageCount }}</span>
        <button aria-label="下一组画面" @click="turn(1)"><ChevronRight :size="17"/></button>
      </div>
      <button v-if="!vision" class="watch-button" :aria-pressed="auto" :disabled="pageCount < 2 || !!replayAt" title="每 15 秒切换" @click="auto=!auto">
        <Pause v-if="auto" :size="14"/><Play v-else :size="14"/>{{ auto?'停止轮巡':'轮巡' }}
      </button>
      <button v-else class="watch-button" :aria-pressed="overlay" @click="overlay=!overlay"><Scan :size="15"/>识别框</button>
      <button class="watch-icon" :aria-label="fullscreen?'退出全屏':'全屏显示'" :title="fullscreen?'退出全屏':'全屏显示'" @click="full">
        <Minimize v-if="fullscreen" :size="15"/><Maximize v-else :size="15"/>
      </button>
    </WatchHeading>
    <div v-if="fullscreenError" role="status" class="watch-error">当前浏览器不支持全屏</div>
    <div class="video-work">
      <aside class="business-surface watch-panel watch-directory camera-directory">
        <div class="watch-head">
          <div v-if="!vision" class="watch-tabs">
            <button :aria-pressed="!browseDevices" @click="browse(false)">通道</button>
            <button :aria-pressed="browseDevices" @click="browse(true)">设备</button>
          </div>
          <h2 v-else><Cctv :size="17"/>监控通道</h2>
          <span>{{ browseDevices ? filteredDevices.length : liveCount + ' / ' + cameras.length }}</span>
        </div>
        <div class="directory-search">
          <label class="watch-search"><Search :size="14"/><input type="search" aria-label="查找通道或设备" :placeholder="browseDevices ? '设备或编号' : '通道或设备'" v-model="search" @input="searchChange"/></label>
        </div>
        <div ref="directory" class="watch-scroll">
          <template v-if="!browseDevices">
            <button v-for="c in filterCameras" :key="c.id" :aria-pressed="camera?.id===c.id" :title="c.name+' · '+c.gatewayId" @click="choose(c.id)">
              <Cctv :size="16"/><span><SearchHit :text="c.name" :query="search"/><small><SearchHit :text="c.zone" :query="search"/></small></span>
              <span><i class="watch-dot" :class="c.state" :title="c.state==='offline'?'离线':'在线'"/></span>
            </button>
          </template>
          <template v-else>
            <button v-for="d in filteredDevices" :key="d.code" :aria-pressed="currentDevice===d.code" @click="selectDevice(d.code)">
              <i class="watch-dot" :class="d.online?'normal':'offline'"/>
              <span><SearchHit :text="d.name" :query="search"/><small><SearchHit :text="d.code" :query="search"/></small></span>
              <span>{{ d.rows.length }}</span>
            </button>
          </template>
          <div v-if="(browseDevices ? !filteredDevices.length : !filterCameras.length) && search" class="watch-empty">无匹配项</div>
        </div>
      </aside>
      <section class="business-surface watch-panel monitor-wall">
        <div class="watch-head">
          <h2><Video :size="16"/>{{ camera?.zone || (currentDevice ? byDevice.get(currentDevice)?.name : '监控画面') }}
            <small v-if="camera" :title="camera.gatewayId">{{ camera.id }}</small>
          </h2>
          <div v-if="detector" class="watch-tabs detector-switch" role="group" aria-label="目标来源">
            <button :aria-pressed="recognition" @click="pickLayer(true)">人员识别</button>
            <button :aria-pressed="!recognition" @click="pickLayer(false)">模型标注</button>
          </div>
          <div v-if="pageCount>1" class="watch-actions wall-pager">
            <button aria-label="上一组画面" @click="turn(-1)"><ChevronLeft :size="17"/></button>
            <span>{{ currentPage+1 }} / {{ pageCount }}</span>
            <button aria-label="下一组画面" @click="turn(1)"><ChevronRight :size="17"/></button>
          </div>
        </div>
        <div v-if="visible.length && data" class="camera-grid" :class="'layout-'+layout">
          <CameraViewport v-for="c in visible" :key="[c.gatewayId,c.id,c.source,replayAt||0].join('/')"
            :camera="c" :now="data.generatedAt" :single="layout===1" :active="c.id===camera?.id" :vision="vision" :replay-at="replayAt"
            :overlay="vision && overlay" :recognition="recognition" :threshold="threshold" :highlight="highlighted"
            @choose="layout!==1 && choose(c.id)" @enlarge="choose(c.id,true)" @live="live" @seek="replay(c.id,$event)" @boxes="detect" @highlight="locate">
            <template v-if="!vision">
              <span class="tile-reading">{{ primaryRows.get(c.id)?.text }}</span><b>{{ primaryRows.get(c.id)?.value }}</b>
            </template>
            <template v-else>
              <span class="tile-reading">{{ c.width }} × {{ c.height }}<template v-if="c.fps"> · {{ c.fps }} fps</template></span>
              <span class="tile-count">目标 {{ objects.length }}</span>
            </template>
          </CameraViewport>
        </div>
        <div v-else class="watch-empty wall-empty">
          <CameraOff :size="32"/>
          {{ !data && loading ? '读取画面中…' : currentDevice ? '该设备尚未关联监控通道' :
            search ? '没有匹配的通道' : requested ? '当前通道不可用' : '尚未接收到监控画面' }}
          <button v-if="currentDevice || requested || search" class="watch-link" @click="clearSelection">查看全部通道</button>
        </div>
      </section>
      <MonitoringReadings v-if="!vision" :device="currentDevice" :camera="camera" :points="points"
        :delivery="delivery" :telemetry-error="telemetryError" :sensors="sensors" :fire-error="fire.error.value"
        :fire-pending="fire.loading.value" :from="from" @device="selectDevice($event,true)"/>
      <aside v-else class="vision-analysis">
        <section class="business-surface watch-panel vision-targets">
          <div class="watch-head">
            <h2><ScanLine :size="16"/>画面目标 <small>{{ objects.length }}</small></h2>
            <select v-if="camera?.source==='camera' || recognition" aria-label="最低置信度" v-model.number="threshold">
              <option :value="0">{{ recognition && detector ? '≥ '+detector.minScore/100+'%' : '全部置信度' }}</option>
              <option v-for="v in [50,70,80,90]" :key="v" :value="v/100">≥ {{ v }}%</option>
            </select>
            <span v-else class="watch-muted">{{ replayAt ? '事件回看' : camera?.state==='offline' ? '上次画面' : camera?'三维巡检':'' }}</span>
          </div>
          <div v-if="detector && recognition" class="vision-model">
            <b>{{ detector.name }} · 人员</b><span>检出 {{ detector.hitFrames }} / {{ camera?.frames }} 帧</span>
          </div>
          <div class="watch-scroll">
            <button v-for="item in objects" :key="item.key" :aria-pressed="highlighted===item.key" class="vision-object" @click="locate(item.key)">
              <i :data-class="item.kind"/><div><b>{{ item.title }}</b><small v-if="item.score!=null">{{ (item.score*100).toFixed(1) }}%</small></div>
              <span>{{ Math.round(item.box[2]*(camera?.width||0)) }} × {{ Math.round(item.box[3]*(camera?.height||0)) }} px</span><Scan :size="15"/>
            </button>
            <div v-if="!objects.length" class="watch-empty">{{ camera?.state==='offline' ? '等待画面恢复' : recognition ? (threshold ? '本帧无符合阈值的人员' : '本帧未检出人员') : '当前画面无目标' }}</div>
          </div>
        </section>
        <section class="business-surface watch-panel vision-events">
          <div class="watch-head">
            <h2><Clock3 :size="16"/>识别事件</h2>
            <div class="watch-tabs"><button :aria-pressed="!all" @click="all=false">本通道</button><button :aria-pressed="all" @click="all=true">全部</button></div>
          </div>
          <div class="watch-scroll">
            <button v-for="e in events" :key="e.id" class="vision-event" :aria-pressed="replayAt===e.time && e.camera===camera?.id" @click="replay(e.camera,e.time)" title="回看事件画面">
              <CirclePlay :size="18"/><div><b>{{ data?.mode==='ingest' ? e.title.split('、').map(labelFor).join('、') : e.title }}</b>
              <span>{{ e.zone }}<template v-if="e.score!=null"> · {{ (e.score*100).toFixed(1) }}%</template></span></div><time :title="stamp(e.time)">{{ clock(e.time) }}</time>
            </button>
            <div v-if="!events.length" class="watch-empty">暂无可回看的识别事件</div>
          </div>
        </section>
      </aside>
    </div>
  </main>
</template>
