<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { ChevronLeft, ChevronRight, Crosshair, FileUp, Search, X, ZoomIn, ZoomOut } from 'lucide-vue-next'
import { CFG_MAX, DAT_MAX, nearest, scale, trace, type Recording, type Side } from './comtrade'

const file = ref<HTMLInputElement>()
const cfg = shallowRef<File>()
const dat = shallowRef<File>()
const record = shallowRef<Recording>()
const busy = ref(false)
const error = ref('')
const query = ref('')
const selected = ref<string[]>([])
const cursor = ref(0)
const first = ref(0)
const last = ref(0)
const side = ref<Side>('native')
const sides = [{id:'native',label:'原侧'},{id:'P',label:'一次侧'},{id:'S',label:'二次侧'}] as const
const bands = computed(() => record.value?.rates.map(r => r.rate ? r.rate+' Hz' : '逐帧时标').join(' / '))
const choice = computed(() => query.value.trim().toLocaleLowerCase())
const channels = computed(() => {
  const data = record.value
  if (!data) return []
  return [
    ...data.analog.map(ch => ({key:'A'+ch.id,name:ch.name,unit:ch.unit,phase:ch.phase,analog:ch,digital:null})),
    ...data.digital.map(ch => ({key:'D'+ch.id,name:ch.name,unit:'',phase:'',analog:null,digital:ch})),
  ]
})
const visible = computed(() => channels.value.filter(ch =>
  [ch.key,ch.name,ch.phase,ch.unit].join(' ').toLocaleLowerCase().includes(choice.value)))
const traces = computed(() => {
  const data = record.value
  if (!data) return []
  return channels.value.filter(ch => selected.value.includes(ch.key)).map(ch => {
    const factor = ch.analog ? scale(ch.analog,side.value) : 1
    const values = ch.analog?.values ?? ch.digital!.values
    const graph = factor === null ? null : trace(values,data.time,first.value,last.value,factor)
    return {...ch,values,factor,graph}
  })
})
const trigger = computed(() => {
  const data = record.value
  if (data?.trigger == null) return null
  return nearest(data.time,data.trigger)
})
function number(value:number|null|undefined) {
  if (value == null || !Number.isFinite(value)) return '—'
  return Math.abs(value) > 1e6 || (value !== 0 && Math.abs(value) < .001)
    ? value.toExponential(3) : String(+value.toFixed(4))
}
function fraction(at:number|null) {
  const data = record.value
  if (!data || at === null || at < first.value || at > last.value) return null
  return (data.time[at]-data.time[first.value])/(data.time[last.value]-data.time[first.value])*100
}
function locate(at:number) {
  const data = record.value
  if (!data) return
  cursor.value = Math.min(data.count-1,Math.max(0,at))
  if (cursor.value < first.value || cursor.value > last.value) zoom(last.value-first.value+1)
}
function zoom(samples:number) {
  const data = record.value
  if (!data) return
  const n = Math.min(data.count,Math.max(2,Math.round(samples)))
  first.value = Math.max(0,Math.min(cursor.value-Math.floor(n/2),data.count-n))
  last.value = first.value+n-1
}
function point(e:PointerEvent) {
  const data = record.value
  if (!data || (e.type === 'pointermove' && !(e.buttons & 1))) return
  const el = e.currentTarget as HTMLElement
  if (e.type === 'pointerdown') el.setPointerCapture(e.pointerId)
  const rect = el.getBoundingClientRect()
  const x = Math.min(1,Math.max(0,(e.clientX-rect.left)/rect.width))
  const time = data.time
  cursor.value = nearest(time,time[first.value]+x*(time[last.value]-time[first.value]))
}
function stepChange(values:Uint8Array,dir:number) {
  const start = cursor.value
  for (let i=start+dir; i>0 && i<values.length; i+=dir) {
    if (values[i] !== values[i-1]) return locate(i)
  }
  for (let i=dir===1 ? 1 : values.length-1; i!==start && i>0 && i<values.length; i+=dir) {
    if (values[i] !== values[i-1]) return locate(i)
  }
}
let worker:Worker|undefined
let generation = 0
function stop() {
  generation++
  worker?.terminate()
  worker = undefined
  busy.value = false
}
onBeforeUnmount(stop)
function reset() {
  stop()
  record.value = cfg.value = dat.value = undefined
  selected.value = []
  error.value = query.value = ''
  side.value = 'native'
}
async function pick(files:FileList|null) {
  if (!files?.length) return
  const list = Array.from(files)
  if (file.value) file.value.value = ''
  if (record.value || busy.value || error.value || list.length > 1) reset()
  const configs = list.filter(f => /\.cfg$/i.test(f.name))
  const samples = list.filter(f => /\.dat$/i.test(f.name))
  if (configs.length > 1 || samples.length > 1 || configs.length+samples.length !== list.length) {
    error.value = '请选择一组同名 CFG 和 DAT 文件'
    return
  }
  cfg.value = configs[0] ?? cfg.value
  dat.value = samples[0] ?? dat.value
  if (!cfg.value || !dat.value) return
  if (cfg.value.name.slice(0,-4).toLowerCase() !== dat.value.name.slice(0,-4).toLowerCase()) {
    error.value = 'CFG 和 DAT 文件名不匹配，请重新选取'
    return
  }
  if (cfg.value.size > CFG_MAX || dat.value.size > DAT_MAX) {
    error.value = '文件超出限制，CFG 最大 256 KB，DAT 最大 16 MB'
    return
  }
  busy.value = true
  const version = generation
  try {
    const [config, samples] = await Promise.all([cfg.value.arrayBuffer(),dat.value.arrayBuffer()])
    if (version !== generation) return
    worker = new Worker(new URL('./comtrade.worker.ts',import.meta.url),{type:'module'})
    worker.onmessage = ({data}:MessageEvent<{result?:Recording;error?:string}>) => {
      if (version !== generation) return
      stop()
      const result = data.result
      if (!result) { error.value = data.error || '无法解析录波'; return }
      record.value = result
      first.value = 0
      last.value = result.count-1
      cursor.value = trigger.value ?? 0
      selected.value = result.analog.slice(0,3).map(ch => 'A'+ch.id)
      const digital = result.digital.find(ch => ch.changes)
      if (digital) selected.value.push('D'+digital.id)
    }
    worker.onerror = () => {
      if (version !== generation) return
      stop()
      error.value = '本地解析线程未能启动，请刷新后重试'
    }
    worker.postMessage({cfg:config,dat:samples},[config,samples])
  } catch {
    if (version !== generation) return
    stop()
    error.value = '读取本地文件失败，请重新选取'
  }
}
</script>

<template>
  <section class="ct" aria-label="COMTRADE 离线录波" @dragover.prevent @drop.prevent="pick($event.dataTransfer?.files ?? null)">
    <header class="business-surface upload">
      <FileUp :size="18" />
      <div class="title">
        <strong>{{ record ? record.station || record.device || 'COMTRADE' : 'COMTRADE 录波分析' }}</strong>
        <span v-if="record">{{ record.device }} · {{ record.start || '起始时间未知' }}</span>
        <span v-else>本机解析，不上传文件</span>
      </div>
      <input ref="file" hidden aria-label="选择录波文件" type="file" accept=".cfg,.dat" multiple @change="pick(($event.target as HTMLInputElement).files)" />
      <button type="button" class="pq-control" @click="file?.click()">{{ record ? '更换录波' : '选择 CFG / DAT' }}</button>
      <button v-if="cfg || dat || error" type="button" class="pq-control" @click="reset"><X :size="15" />清除</button>
    </header>
    <div v-if="!record" class="business-surface intake">
      <h2>{{ busy ? '正在校验录波…' : '拖入同名 CFG 和 DAT 文件' }}</h2>
      <div class="pair">
        <span>配置文件 <b>{{ cfg?.name ?? '未选择' }}</b></span>
        <span>采样数据 <b>{{ dat?.name ?? '未选择' }}</b></span>
      </div>
      <p v-if="error" role="alert" class="alert">{{ error }}</p>
      <p>1999 / 2013　ASCII、BINARY、BINARY32、FLOAT32</p>
      <p>CFG ≤ 256 KB · DAT ≤ 16 MB · 25 万帧以内 · 最多 500 万个通道样本</p>
    </div>
    <template v-else>
      <div class="business-surface metadata">
        <strong>{{ record.revision }} · {{ record.type }}</strong>
        <span>{{ record.count.toLocaleString() }} 帧</span>
        <span>采样 {{ bands }}</span><span>工频 {{ record.frequency }} Hz</span>
        <span>触发 {{ number(record.trigger) }} ms</span>
        <span>{{ record.analog.length }} 路模拟量 · {{ record.digital.length }} 路开关量</span>
        <span>{{ record.encoding }}</span>
      </div>
      <p class="alert" v-if="record.notices.length" role="status">{{ record.notices.join(' · ') }}</p>
      <div class="layout">
        <aside class="business-surface" aria-label="录波通道">
          <div class="strip"><b>通道</b><small>{{ selected.length }} / 6</small></div>
          <label class="find"><Search :size="14" /><input type="search" aria-label="搜索录波通道" v-model="query" placeholder="名称、相别、单位" /></label>
          <div class="catalog">
            <label v-for="ch in visible" :key="ch.key" :class="{active:selected.includes(ch.key)}">
              <input type="checkbox" v-model="selected" :value="ch.key" :disabled="selected.length>=6 && !selected.includes(ch.key)" />
              <span>{{ ch.key }}　{{ ch.name }}</span>
              <small>{{ ch.digital ? ch.digital.changes+' 次变位' : [ch.phase,ch.unit].filter(Boolean).join(' · ') }}</small>
            </label>
            <p v-if="!visible.length">无匹配通道</p>
          </div>
        </aside>
        <section class="business-surface scope" aria-label="录波波形">
          <div class="strip">
            <div class="business-segments" role="group" aria-label="幅值换算">
              <button v-for="item in sides" :key="item.id" type="button" :aria-pressed="side===item.id" @click="side=item.id">{{ item.label }}</button>
            </div>
            <div class="tools">
              <button type="button" class="pq-control" :disabled="trigger===null" @click="locate(trigger!)"><Crosshair :size="14" />触发点</button>
              <button type="button" class="pq-control" aria-label="放大波形" :disabled="last-first<2" @click="zoom((last-first+1)/2)"><ZoomIn :size="15" /></button>
              <button type="button" class="pq-control" aria-label="缩小波形" :disabled="last-first===record.count-1" @click="zoom((last-first+1)*2)"><ZoomOut :size="15" /></button>
              <button type="button" class="pq-control" @click="zoom(record.count)">全段</button>
            </div>
          </div>
          <div class="cursor">
            <button type="button" class="pq-control" aria-label="上一帧" :disabled="cursor===0" @click="locate(cursor-1)"><ChevronLeft :size="15" /></button>
            <input type="range" aria-label="录波游标" :min="0" :max="record.count-1" :value="cursor" @input="locate(Number(($event.target as HTMLInputElement).value))" />
            <button type="button" class="pq-control" aria-label="下一帧" :disabled="cursor===record.count-1" @click="locate(cursor+1)"><ChevronRight :size="15" /></button>
            <output>第 {{ cursor+1 }} 帧 · {{ number(record.time[cursor]) }} ms</output>
          </div>
          <div class="axis"><span>{{ number(record.time[first]) }} ms</span><span>{{ number(record.time[last]) }} ms</span></div>
          <article v-for="ch in traces" :key="ch.key" :data-channel="ch.key" :data-phase="ch.phase">
            <div class="caption">
              <b>{{ ch.key }}　{{ ch.name }}</b>
              <strong v-if="ch.factor!==null">{{ number(ch.values[cursor]*ch.factor) }} {{ ch.unit }}</strong>
              <small v-if="ch.analog">{{ ch.phase }} {{ (side === 'native' ? ch.analog.side : side) === 'P' ? '一次侧' : (side === 'native' ? ch.analog.side : side) === 'S' ? '二次侧' : '' }}</small>
              <template v-if="ch.analog && ch.graph">
                <span>有效值 <b>{{ number(ch.graph.rms) }}</b></span>
                <span>范围 {{ number(ch.graph.low) }} … {{ number(ch.graph.high) }}</span>
                <small v-if="ch.graph.valid < last-first+1" class="alert">窗口缺测</small>
              </template>
              <template v-if="ch.digital?.changes">
                <button type="button" class="change" @click="stepChange(ch.digital.values,-1)">上次变位</button>
                <button type="button" class="change" @click="stepChange(ch.digital.values,1)">下次变位</button>
              </template>
            </div>
            <div class="canvas" v-if="ch.graph" @pointerdown="point" @pointermove="point">
              <svg viewBox="0 0 1000 90" preserveAspectRatio="none" role="img" :aria-label="ch.name+'波形'">
                <path d="M0 45H1000" class="base" vector-effect="non-scaling-stroke" />
                <path :d="ch.graph.path" class="wave" vector-effect="non-scaling-stroke" />
              </svg>
              <i v-if="fraction(trigger)!==null" class="mark" :style="{left:fraction(trigger)+'%'}"></i>
              <i class="pointer" :style="{left:fraction(cursor)+'%'}"></i>
            </div>
            <p v-else class="alert">未提供有效变比或侧别，切换至原侧查看。</p>
          </article>
          <p v-if="!traces.length">请在通道列表中选择波形。</p>
          <p v-else>各通道独立量程 · 有效值按窗口内全部样点均方根计算，含直流分量</p>
        </section>
      </div>
    </template>
  </section>
</template>

<style scoped>
.ct { display:grid; grid-template-columns:minmax(0,1fr); gap:8px; container-type:inline-size; font-variant-numeric:tabular-nums; }
.ct :is(span,b,small,output,strong) { min-width:0; overflow-wrap:anywhere; }
.ct :is(button,input) { font:inherit; }
.ct button:disabled { opacity:.45; }
.upload,.strip,.caption,.tools,.cursor,.metadata,.pair,.axis,.find { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
.upload,.strip,.cursor,.metadata,.caption,.axis,.ct p { padding:8px 12px; margin:0; }
.title { display:grid; gap:4px; margin-right:auto; min-width:0; }
.title span,.ct p,.ct small,.axis,.metadata,.caption { font-size:12px; color:var(--ops-muted); }
.ct .alert { color:var(--theme-warning); }
.intake { padding:clamp(24px,8cqw,108px) 12px; text-align:center; }
.intake h2 { font-size:18px; margin:0 0 20px; }
.pair { justify-content:center; gap:16px; margin-bottom:12px; }
.pair span { display:grid; gap:8px; padding:16px; min-width:min(210px,100%); background:var(--theme-row); }
.metadata { gap:8px 20px; }
.metadata strong,.caption b { color:var(--theme-text); }
.layout { display:grid; grid-template-columns:clamp(210px,22%,340px) minmax(0,1fr); align-items:start; gap:8px; }
.strip,.axis { justify-content:space-between; }
.catalog { max-height:62vh; overflow:auto; }
.find { flex-wrap:nowrap; margin:0 8px 8px; padding:4px 8px; background:var(--theme-row); border:1px solid var(--business-rule); }
.find input { background:transparent; border:0; min-width:0; width:100%; color:inherit; }
.catalog label { display:grid; align-items:center; grid-template-columns:auto minmax(0,1fr) auto; gap:8px; padding:8px 12px; cursor:pointer; }
.catalog label:hover,.catalog .active { background:var(--ops-hover); }
.catalog input { margin:0; }
.scope { min-width:0; }
.tools .pq-control,.cursor .pq-control { min-width:32px; min-height:32px; justify-content:center; padding:4px 8px; }
.cursor,.strip { border-bottom:1px solid var(--business-rule); }
.cursor input { min-width:64px; flex:1; }
.cursor output { text-align:right; font-size:13px; }
.caption { gap:6px 14px; }
.caption strong { color:var(--wave); margin-right:auto; font-size:15px; }
.caption .change { border:0; background:none; color:var(--theme-link); padding:4px; }
article { --wave:var(--theme-link); }
article[data-phase="A"] { --wave:var(--theme-warning); }
article[data-phase="B"] { --wave:var(--theme-success,var(--theme-link)); }
article[data-phase="C"] { --wave:var(--theme-danger,var(--theme-link)); }
.canvas { position:relative; margin:0 12px 8px; height:clamp(68px,9vh,116px); touch-action:pan-y; cursor:crosshair; background:linear-gradient(to right,var(--business-rule) 1px,transparent 1px) 0 0/10% 100%; }
.canvas svg { display:block; width:100%; height:100%; overflow:visible; fill:none; }
.base { stroke:var(--business-rule); }
.wave { stroke:var(--wave); stroke-width:1.5; }
.canvas i { position:absolute; inset-block:0; border-left:1px solid var(--theme-text); }
.canvas i.mark { border-left:1px dashed var(--theme-warning); }
@container (max-width:730px) {
  .layout { grid-template-columns:minmax(0,1fr); }
  .catalog { max-height:152px; }
  .cursor output { width:100%; }
  .intake { padding:20px 8px; }
}
</style>
