<script setup lang="ts">
import './video.css'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch, type CSSProperties } from 'vue'
import { CameraOff, Maximize2, Pause, Play, RefreshCw, Rewind, StepBack, StepForward } from 'lucide-vue-next'
import { clock, detections, normalizedTime, stamp, useWatchFeed, type Camera, type Detection, type ImageFrame, type VideoReport } from './watch'

const props = defineProps<{
  camera: Camera; now: number; single: boolean; vision: boolean; active: boolean
  replayAt?: number; overlay: boolean; highlight: string; threshold: number; recognition?: boolean
}>()
const emit = defineEmits<{
  choose: []; enlarge: []; live: []; seek: [time:number]; boxes: [items: Detection[]]; highlight: [kind: string]
}>()
const model = computed(() => props.camera.source === 'model')
const online = computed(() => props.camera.state !== 'offline')
const replay = computed(() => !!props.replayAt)
const fps = computed(() => props.camera.fps || 1)
const frames = computed(() => props.camera.frames || 1)
const period = computed(() => frames.value * 1000 / fps.value)
const cursor = (time: number) => normalizedTime(time + (props.camera.offset || 0), period.value)
const origin = computed(() => (props.replayAt ?? props.now) - cursor(props.replayAt ?? props.now))
const targetUrl = computed(() => {
  if (model.value && !props.vision && !replay.value) return ''
  const params = new URLSearchParams({ camera: props.camera.id })
  if (props.replayAt) params.set('at', String(props.replayAt))
  return '/api/' + (props.vision ? 'vision' : 'equipment') + '-monitoring?' + params.toString()
})
const { data, error, refresh, stale } = useWatchFeed<VideoReport>(targetUrl, model.value || replay.value ? 0 : 1000)
const video = ref<HTMLVideoElement>()
const mediaError = ref(false)
const manual = ref(replay.value)
const running = ref(false)
const index = ref(-1)
const pausedAt = ref(props.replayAt)
const visible = ref(!document.hidden)
const jpeg = shallowRef<ImageFrame>()
const jpegSrc = ref('')
const canPlay = computed(() => visible.value && !manual.value && (online.value || replay.value) && !mediaError.value)
const lost = computed(() => !replay.value && (!online.value || (!model.value && stale.value)))
const shownAt = computed(() => {
  if (!model.value) return jpeg.value?.time ?? props.camera.time
  if (replay.value) return origin.value + Math.max(index.value, 0) * 1000 / fps.value
  return pausedAt.value ?? props.camera.time
})
const frameTimes = computed(() => data.value?.frameTimes || [])
const position = computed(() => frameTimes.value.indexOf(props.replayAt || 0))
function jump(i:number) {
  const at = frameTimes.value[i]
  if (at && at !== props.replayAt) emit('seek', at)
}
const current = computed(() => model.value ? index.value >= 0 : !!jpeg.value)
const ratio = computed(() => (jpeg.value?.width || props.camera.width) / (jpeg.value?.height || props.camera.height))
const items = computed(() => !props.vision || lost.value || mediaError.value || !current.value ? [] :
  detections(props.camera, data.value?.track, index.value, jpeg.value, props.recognition)
    .filter(item => item.score == null || item.score >= props.threshold))
watch(items, rows => emit('boxes', rows))
const issue = computed(() => mediaError.value ? '画面无法解码' : error.value ||
  (data.value && !model.value && !jpeg.value && !data.value.frame ? '尚无可用画面' : ''))
const blocked = computed(() => !!issue.value && (!current.value || mediaError.value || replay.value))

function setIndex(seconds: number) {
  index.value = Math.max(0, Math.min(frames.value - 1, Math.floor(seconds * fps.value + 0.001)))
}
let callback = 0
let animation = 0
function cancel() {
  if (callback) video.value?.cancelVideoFrameCallback?.(callback)
  if (animation) cancelAnimationFrame(animation)
  callback = animation = 0
}
function followFrame() {
  const v = video.value
  if (!v || !props.single || v.paused) return
  if (typeof v.requestVideoFrameCallback === 'function') {
    callback = v.requestVideoFrameCallback((_, frame) => {
      callback = 0
      if (!v.seeking) setIndex(frame.mediaTime)
      followFrame()
    })
  } else {
    animation = requestAnimationFrame(() => {
      animation = 0
      if (!v.seeking) setIndex(v.currentTime)
      followFrame()
    })
  }
}
function markFrame() {
  if (video.value && !video.value.seeking) setIndex(video.value.currentTime)
}
function playing() {
  running.value = true
  cancel()
  followFrame()
}
function stopped() {
  running.value = false
  cancel()
  markFrame()
}
function sync(force = false) {
  const v = video.value
  if (!v || v.readyState < 1) return
  if (!canPlay.value) v.pause()
  if (force || (canPlay.value && !replay.value && !v.seeking)) {
    const at = cursor(props.replayAt ?? props.now) / 1000
    const drift = Math.abs(v.currentTime - at)
    if (force || Math.min(drift, Math.abs(period.value / 1000 - drift)) > .65) {
      v.currentTime = Math.floor(at * fps.value) / fps.value + .001
    }
  }
  if (canPlay.value && v.paused) {
    v.play().catch(reason => {
      if (reason?.name === 'NotAllowedError') manual.value = true
      else if (reason?.name !== 'AbortError') mediaError.value = true
    })
  }
}
function toggle() {
  if (!replay.value) pausedAt.value = manual.value ? undefined : props.camera.time
  manual.value = !manual.value
}
function step(value: number) {
  const v = video.value
  if (!v || !replay.value) return
  manual.value = true
  v.pause()
  v.currentTime = Math.max(0, Math.min(frames.value - 1, value)) / fps.value + .001
}
function retry() {
  const failed = mediaError.value
  mediaError.value = false
  if (model.value && failed) video.value?.load()
  if (targetUrl.value) void refresh()
}
function visibility() { visible.value = !document.hidden }
watch(canPlay, () => sync())
watch(online, available => {
  if (available && model.value && props.vision && !data.value?.track) void refresh()
})
watch(() => props.single, () => {
  cancel()
  if (!props.single) { manual.value = false; pausedAt.value = undefined }
  else markFrame()
  if (video.value && !video.value.paused) followFrame()
})
watch(() => props.now, () => { if (!replay.value) sync() })
watch(() => data.value?.frame, async (next, previous, invalidate) => {
  // Never put detections for a newly received JPEG over an earlier decoded frame.
  if (!next) {
    if (previous) { jpeg.value = undefined; jpegSrc.value = '' }
    return
  }
  if (next.time === jpeg.value?.time || next.camera !== props.camera.id) return
  let cancelled = false
  invalidate(() => { cancelled = true })
  const pending = new Image()
  pending.src = 'data:image/jpeg;base64,' + next.jpeg
  try {
    await pending.decode()
    if (cancelled) return
    if (pending.naturalWidth !== next.width || pending.naturalHeight !== next.height) throw Error()
    mediaError.value = false
    jpeg.value = next
    jpegSrc.value = pending.src
  } catch {
    if (!cancelled) mediaError.value = true
  }
})
onMounted(() => document.addEventListener('visibilitychange', visibility))
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', visibility)
  cancel()
  video.value?.pause()
})
const path = computed(() => {
  const track = data.value?.track
  if (!replay.value || !track || track.frames<2) return null
  if (props.recognition) {
    const layer=track.recognition
    if (!layer) return null
    let d='', peak=-1, max=0, count=0
    for (const [i,rows] of layer.frames.entries()) {
      const score = Math.max(0,...rows.map(row=>row[4]))
      if (!score || score < props.threshold*10000) continue
      count++
      if (score>max) { max=score; peak=i }
      d+='M'+(i*100/(track.frames-1)).toFixed(3)+' 32V'+(32-score*.0032).toFixed(2)
    }
    return { name:'人员置信度 · '+count+' 帧', d, peak, max }
  }
  const moving = track.tracks.person ?? track.tracks.rover
  if (!moving || moving.length !== track.frames) return null
  let d = '', active = false
  for (const [i,box] of moving.entries()) {
    if (box) d += (active ? 'L' : 'M') + (i*100/(moving.length-1)).toFixed(2) + ' ' + (32 - box[0]*.0032).toFixed(2)
    active = !!box
  }
  return { name:(track.tracks.person?'巡检人员':'巡检车')+' · 横向位置', d, peak:-1, max:0 }
})
function goToTrack(event:MouseEvent) {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  step(Math.round((event.clientX - rect.left) * (frames.value-1) / rect.width))
}
function boxStyle(item: Detection): CSSProperties {
  const [cx, cy, w, h] = item.box
  return { left:(cx - w / 2) * 100 + '%', top:(cy - h / 2) * 100 + '%', width:w * 100 + '%', height:h * 100 + '%' }
}
</script>

<template>
  <article class="camera-tile" :class="{ 'is-active':active, 'is-single':single, 'is-offline':lost }" :data-camera="camera.id">
    <div class="camera-caption">
      <button class="camera-label" :title="camera.gatewayId+' · '+camera.id" @click="emit('choose')">
        <i class="watch-dot" :class="lost ? 'offline' : 'normal'"/>{{ camera.name }}
      </button>
      <span>{{ replay ? '回看' : lost ? '离线' : model ? '三维巡检' : '现场' }}</span>
      <time :title="stamp(shownAt)">{{ replay ? stamp(shownAt) : clock(shownAt) }}<template v-if="replay && !model">.{{ String(shownAt % 1000).padStart(3,'0') }}</template></time>
      <button v-if="!single" :aria-label="'放大'+camera.name" title="单画面" @click="emit('enlarge')"><Maximize2 :size="14"/></button>
    </div>
    <div class="camera-view" :role="single ? 'group' : 'button'" :tabindex="single ? undefined : 0"
      :aria-label="camera.zone + '监控画面'" @click="emit('choose')" @dblclick="!single && emit('enlarge')"
      @keydown.enter.self.prevent="emit('choose')" @keydown.space.self.prevent="emit('choose')">
      <div class="camera-picture" :style="{'--cam-ratio':ratio}" :data-index="index" :data-frame="jpeg?.time">
        <video v-if="model && !blocked && (!replay || data)" ref="video" muted playsinline preload="auto" :loop="!replay"
          :src="'/patrol/'+camera.id+'.mp4'" :aria-label="camera.name + '三维巡检'"
          @loadedmetadata="sync(true)" @loadeddata="markFrame" @seeked="markFrame" @playing="playing" @pause="stopped"
          @ended="manual = true" @error="mediaError = true"/>
        <img v-if="!model && jpegSrc && !blocked" :src="jpegSrc" :alt="camera.name" draggable="false"/>
        <template v-if="overlay && !blocked">
          <button v-for="item in items" :key="item.key" class="vision-box" :data-class="item.kind"
            :class="{subdued:highlight && highlight !== item.key, highlighted:highlight === item.key}"
            :style="boxStyle(item)" :aria-pressed="highlight === item.key" :aria-label="'定位'+item.title"
            @click.stop="emit('highlight',item.key)">
            <span :class="{rightward:item.box[0] < .16, leftward:item.box[0] > .83, below:item.kind === 'person' || item.box[1] - item.box[3]/2 < .07}">
              {{ item.title }}<template v-if="item.score != null"> {{ (item.score * 100).toFixed(1) }}%</template>
            </span>
          </button>
        </template>
      </div>
      <div v-if="blocked" class="camera-notice"><CameraOff :size="24"/>{{ issue }}
        <button @click.stop="retry"><RefreshCw :size="14"/>重试</button>
      </div>
      <div v-else-if="!current" class="camera-notice">读取画面中…</div>
      <div v-else-if="lost || issue || (manual && !replay)" class="camera-banner">
        {{ issue || (lost ? '上次画面 · ' + stamp(shownAt) : '已暂停') }}
        <button v-if="issue" @click.stop="retry">重试</button>
      </div>
    </div>
    <div v-if="replay && single && model && path && !blocked" class="camera-trajectory" :class="{confidence:recognition}">
      <div class="watch-spread"><b>{{ path.name }}</b>
        <button v-if="path.peak>=0" class="peak-frame" aria-label="定位最高置信度帧" @click="step(path.peak)">
          最高 {{ (path.max/100).toFixed(1) }}% · 第 {{ path.peak+1 }} 帧
        </button>
        <span>{{ (index / fps).toFixed(2) }} s</span></div>
      <div class="trajectory-plot" @click="goToTrack">
        <svg viewBox="0 0 100 32" preserveAspectRatio="none" aria-hidden="true">
          <path d="M0 16H100M25 0V32M50 0V32M75 0V32" stroke="#26435a" fill="none" stroke-width="1" vector-effect="non-scaling-stroke"/>
          <path :d="path.d" stroke="currentColor" :stroke-width="recognition ? 3 : 2" fill="none" vector-effect="non-scaling-stroke"/>
          <path :d="'M'+index*100/(frames-1)+' 0v32'" stroke="#d9eaf6" stroke-width="1" vector-effect="non-scaling-stroke"/>
        </svg>
      </div>
      <div class="watch-spread"><span>0 s</span><span>{{ period/2000 }} s</span><span>{{ period/1000 }} s</span></div>
    </div>
    <footer v-if="single || $slots.default" class="camera-footer">
      <div v-if="single && model" class="camera-transport">
        <button v-if="replay" title="上一帧" aria-label="上一帧" :disabled="index<=0" @click="step(index-1)"><StepBack :size="15"/></button>
        <button :disabled="blocked || (!replay && lost)" :aria-label="running?'暂停画面':'播放画面'" @click="toggle">
          <Pause v-if="running" :size="15"/><Play v-else :size="15"/>
        </button>
        <button v-if="replay" title="下一帧" aria-label="下一帧" :disabled="index>=frames-1" @click="step(index+1)"><StepForward :size="15"/></button>
      </div>
      <div v-if="single && !model && !replay && jpeg" class="camera-transport">
        <button aria-label="暂停画面" :disabled="blocked" @click="emit('seek',jpeg.time)"><Pause :size="15"/></button>
      </div>
      <div v-if="single && replay && !model && position>=0" class="camera-transport">
        <button aria-label="上一帧" :disabled="position<=0" @click="jump(position-1)"><StepBack :size="15"/></button>
        <button aria-label="下一帧" :disabled="position>=frameTimes.length-1" @click="jump(position+1)"><StepForward :size="15"/></button>
      </div>
      <template v-if="replay && single">
        <input v-if="!model && position>=0" type="range" aria-label="逐帧回看" min="0" :max="frameTimes.length-1"
          :disabled="frameTimes.length<2" :value="position" @change="jump(Number(($event.target as HTMLInputElement).value))"/>
        <small v-if="!model && position>=0">{{ position+1 }} / {{ frameTimes.length }}</small>
        <input v-if="model && !blocked" type="range" aria-label="逐帧回看" min="0" :max="frames-1" :value="index"
          @input="step(Number(($event.target as HTMLInputElement).value))" />
        <small v-if="model && !blocked">{{ index+1 }} / {{ frames }}</small>
        <button class="camera-resume" @click="emit('live')"><Rewind :size="14"/>返回实时</button>
      </template>
      <slot v-else/>
    </footer>
  </article>
</template>
