<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { ChevronLeft, ChevronRight, Zap } from 'lucide-vue-next'
import type { Point } from './model'
import type { PowerCircuit } from './energy'
import { numberText } from './energy'

const props = defineProps<{
  circuits: PowerCircuit[]
  points: Map<string, Point>
  read: (point?: Point) => number | null
}>()
const selected = defineModel<string>({ required:true })
const uid = useId()
const page = ref(0)
// Orthographic assets and the roof fan coordinates come from scripts/render-screen-flow.mjs.
const heights = { pumps: 339, lighting: 421, cooler: 365, standby: 393 }
const fans = [[140,42],[271,68],[401,94]]
const lamps = [[184,88],[282,107],[380,127]]
const last = computed(() => Math.max(0, Math.ceil((props.circuits.length - 1) / 4) - 1))
const current = computed(() => Math.min(last.value, page.value))

function line(circuit: PowerCircuit) {
  const point = props.points.get(circuit.id)
  const contact = props.read(props.points.get(circuit.id.slice(0, -1) + 's'))
  const power = point?.unit === 'kW' ? props.read(point) : null
  const state = contact === 0 ? '分闸' : power === null ? '缺测' : contact !== 1 ? '开关未知'
    : power < 0 ? '反向' : power === 0 ? '零功率' : '合闸'
  return { ...circuit, power, state, active: contact === 1 && power !== null && power !== 0,
    alarm: power !== null && point?.quality === 'alarm' }
}
const main = computed(() => line(props.circuits[0]!))
const feeders = computed(() => {
  const start = current.value * 4 + 1
  const channels = props.circuits.slice(start, start + 4).map(line)
  return channels.map((channel, index) => {
    const x = (index + .5) * 800 / channels.length
    const sign = Math.sign(x - 400)
    const outer = Math.abs(x - 400) > 200
    const elbow = outer ? 117 : 162
    const origin = 400 + sign * (outer ? 85 : 31)
    const path = sign
      ? `M${origin} 94V${elbow - 15} q0 15 ${16 * sign} 15 H${x - sign * 21} q${21 * sign} 0 ${21 * sign} 19 V250`
      : 'M400 94V250'
    const reverse = (channel.power ?? 0) < 0
    const arrow = sign ? `translate(${(origin+x)/2} ${elbow}) rotate(${sign * (reverse ? 90 : -90)})`
      : `translate(400 164) rotate(${reverse ? 180 : 0})`
    const icon = channel.name.includes('空调') ? 'cooler' : channel.name.includes('照明') ? 'lighting'
      : channel.name.includes('动力') ? 'pumps' : 'standby'
    const flowing = main.value.active && channel.active
    // These are indicative loads, never a speed reading. Respect a flow meter if the station has one.
    const flow = icon === 'cooler' && props.points.get(channel.id.slice(0,-1) + 'flow')
    const running = flowing && !reverse && (!flow || (props.read(flow) ?? 0) > 0)
    return { ...channel, path, arrow, icon, height: heights[icon], flowing, running, reverse }
  })
})
// Returning to a shorter list must never leave the chart on a hidden feeder.
watch(feeders, rows => {
  if (page.value > last.value) page.value = last.value
  if (selected.value !== main.value.id && !rows.some(row => row.id === selected.value)) selected.value = main.value.id
})
</script>

<template>
  <div class="power-map">
    <div class="map-scene">
      <svg class="wires" viewBox="0 0 800 300" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <pattern :id="uid + '-grid'" width="64" height="32" patternUnits="userSpaceOnUse">
            <path d="M0 16L32 0L64 16L32 32Z" stroke="currentColor" stroke-width=".7" fill="none"/>
          </pattern>
          <linearGradient :id="uid + '-beam'" x1="0" y1="0" x2="0" y2="1">
            <stop stop-color="#fcf3bf" stop-opacity=".68"/><stop offset="1" stop-color="#ffdfa0" stop-opacity="0"/>
          </linearGradient>
        </defs>
        <rect width="800" height="300" :fill="'url(#' + uid + '-grid)'" class="ground" />
        <g v-for="branch in feeders" :key="branch.id" :data-line="branch.id"
          :class="{ flowing: branch.flowing, reverse: branch.reverse, warning: branch.alarm, selected: selected === branch.id }"
          fill="none" stroke-linejoin="round" stroke-linecap="round">
          <path :d="branch.path" class="channel" stroke-width="11"/>
          <path :d="branch.path" class="trace" stroke="currentColor" stroke-width="2.8"/>
          <template v-if="branch.flowing">
            <path :d="branch.path" class="pulse" stroke-width="4"/>
            <g class="direction" :transform="branch.arrow">
              <path d="M-5 -5L0 3L5 -5" stroke="var(--ov-panel)" stroke-width="8"/>
              <path d="M-5 -5L0 3L5 -5" stroke="currentColor" stroke-width="3.2"/>
            </g>
          </template>
        </g>
      </svg>
      <button type="button" class="substation" :class="{ inactive: !main.active }" :aria-label="'选择' + main.name"
        :aria-pressed="selected === main.id" @click="selected = main.id">
        <img src="/screen-flow/station.webp" width="1000" height="658" alt="" draggable="false" />
      </button>
      <button type="button" class="incoming" :aria-pressed="selected === main.id" :aria-label="main.name + '有功功率 ' + numberText(main.power) + ' kW'" @click="selected = main.id">
        <span>{{ main.name }}<span class="measure"> · 有功功率</span></span>
        <div :class="{ warning: main.alarm }"><b>{{ numberText(main.power) }}</b> kW</div>
      </button>
      <div class="contact" :class="{ flowing: main.active }"><Zap :size="15" />{{ main.state }}</div>
      <div class="assets" aria-hidden="true">
        <svg v-for="branch in feeders" :key="branch.id" :viewBox="'0 0 540 ' + branch.height"
          preserveAspectRatio="xMidYMax meet" :data-load="branch.icon"
          :class="{ inactive: !branch.flowing, running: branch.running, selected: selected === branch.id }">
          <image :href="'/screen-flow/' + branch.icon + '.webp'" width="540" :height="branch.height"/>
          <template v-if="branch.icon === 'cooler'">
            <g v-for="[x,y] in fans" :key="x" :transform="'translate('+x+' '+y+') scale(1 .465)'">
              <circle r="58" fill="#102637"/>
              <g class="rotor">
                <path v-for="i in 7" :key="i" :transform="'rotate(' + (i*360/7) + ')'"
                  d="M-4 -9Q-21 -40 -6 -53Q12 -60 22 -47L6 -8Z" fill="#b3cbdb" stroke="#4c788e" stroke-width="1.5"/>
              </g>
              <circle v-for="i in 3" :key="i" :r="11+i*15" fill="none" stroke="#32526a" stroke-width="2"/>
              <path d="M-58 0H58M0 -58V58" stroke="#284353" stroke-width="3"/>
              <circle r="11" fill="#e5f6ff" stroke="#4c6f84" stroke-width="3"/>
            </g>
          </template>
          <template v-if="branch.icon === 'lighting' && branch.running">
            <g v-for="[x,y] in lamps" :key="x" :transform="'translate('+x+' '+y+')'">
              <path :d="x === 282 ? 'M-23 0H23L35 55H-35Z' : 'M-23 0H23L72 215H-72Z'" :fill="'url(#'+uid+'-beam)'"/>
              <ellipse rx="25" ry="6" fill="#fff5d5"/>
            </g>
          </template>
        </svg>
      </div>
    </div>
    <div v-if="feeders.length" class="branch-labels">
      <button v-for="branch in feeders" :key="branch.id" type="button" :data-feeder="branch.id"
        :aria-pressed="selected === branch.id" @click="selected = branch.id" :class="{ flowing: branch.flowing, warning: branch.alarm }">
        <span :title="branch.name">{{ branch.name }}</span>
        <div><b>{{ numberText(branch.power) }}</b> kW</div>
        <small>{{ branch.state }}</small>
      </button>
    </div>
    <div v-else class="no-branches">暂无出线功率测点</div>
    <nav v-if="last" aria-label="切换出线回路">
      <button type="button" :disabled="!current" aria-label="上一组" @click="page = current - 1"><ChevronLeft :size="16"/></button>
      {{ current + 1 }} / {{ last + 1 }}
      <button type="button" :disabled="current === last" aria-label="下一组" @click="page = current + 1"><ChevronRight :size="16"/></button>
    </nav>
  </div>
</template>

<style scoped>
.power-map {
  container: power / size;
  display:grid;
  grid-template-rows:minmax(0,1fr) auto;
  flex:1;
  min-height:0;
  position:relative;
}
.map-scene { container:scene / size; position:relative; min-height:0; }
.wires { position:absolute; width:100%; height:100%; inset:0; color:var(--idle); }
.ground { opacity:.23; mask-image:linear-gradient(transparent,black 62%,transparent); }
.power-map button { border:0; padding:0; background:none; color:var(--ov-sub); font:inherit; cursor:pointer; }
.power-map button:focus-visible { outline:2px solid var(--blue); outline-offset:-2px; }
.power-map .substation { position:absolute; left:50%; bottom:50%; width:min(43%,74cqh); transform:translateX(-50%); }
.substation img { display:block; width:100%; height:auto; }
.assets,.branch-labels { display:grid; grid-auto-flow:column; grid-auto-columns:minmax(0,1fr); text-align:center; }
.assets { pointer-events:none; position:absolute; width:100%; height:39%; bottom:1.5%; }
.assets svg { width:100%; height:100%; padding-inline:4%; min-width:0; box-sizing:border-box; }
.assets svg,.substation img { filter:drop-shadow(0 4px 4px #020d193b); }
.assets svg.inactive,.substation.inactive img { filter:saturate(.28); opacity:.72; }
.assets svg.selected,.substation:hover img { filter:brightness(1.09) drop-shadow(0 2px 6px var(--halo)); }
.power-map button.flowing,.power-map .flowing { color:var(--blue); }
.channel { stroke:currentColor; opacity:.13; }
.selected .channel { opacity:.28; }
.wires g:not(.flowing)>.trace { stroke-dasharray:6 8; opacity:.78; }
.pulse { stroke:var(--pulse); stroke-dasharray:15 76; animation:feed 1.48s linear infinite; }
.reverse .pulse { animation-direction:reverse; }
.running .rotor { animation:spin 2.4s linear infinite; transform-origin:0 0; }
@keyframes feed { to { stroke-dashoffset:-91; } }
@keyframes spin { to { transform:rotate(360deg); } }
@media (prefers-reduced-motion:reduce) { .pulse,.running .rotor { animation:none; } }
.incoming,.contact { position:absolute; top:12%; color:var(--ov-sub); }
.power-map .incoming { left:3%; max-width:27%; padding:4px 8px; text-align:left; }
.power-map .incoming[aria-pressed=true] { box-shadow:inset 2px 0 var(--blue); background:linear-gradient(90deg,var(--light),transparent); }
.power-map .incoming:hover { background-color:var(--light); }
.incoming div { color:var(--blue); white-space:nowrap; }
.incoming b { font-size:clamp(19px,5cqw,56px); }
.contact { display:flex; align-items:center; gap:4px; right:4%; }
.branch-labels { color:var(--ov-sub); }
.branch-labels span,.incoming>span { display:block; text-overflow:ellipsis; overflow:hidden; white-space:nowrap; color:var(--ov-fg); }
.branch-labels b { font-size:clamp(16px,min(3.3cqw,6.35cqh),36px); }
.branch-labels small { color:var(--ov-sub); font-size:.92em; }
.branch-labels button { position:relative; padding:4px 0 8px; line-height:1.35; }
.branch-labels button::before { content:""; position:absolute; inset:-27cqh 0 0; }
.branch-labels button+button { border-left:1px solid var(--ov-line); }
.branch-labels button:hover,.branch-labels button[aria-pressed=true] { background:linear-gradient(0deg,var(--light),transparent); box-shadow:inset 0 -2px var(--blue); }
.branch-labels button[aria-pressed=true] span { color:var(--blue); font-weight:700; }
.power-map button.warning,.power-map .warning { color:var(--amber); }
.no-branches { padding:20px; color:var(--ov-sub); text-align:center; }
nav { position:absolute; top:24%; right:3%; display:flex; align-items:center; gap:4px; }
.power-map nav button { border:1px solid var(--ov-line); color:var(--blue); display:grid; place-items:center; padding:4px; }
nav button:disabled { opacity:.45; }
@container power (max-width:540px) {
  .incoming,.contact { top:5%; font-size:12px; }
  .incoming .measure { display:none; }
  .power-map .incoming { max-width:32%; left:1%; padding:2px 4px; font-size:12px; }
  .incoming b { font-size:18px; }
  .branch-labels { font-size:12px; }
  .assets svg { padding-inline:2%; }
}
@container power (max-width:360px) {
  .branch-labels,.power-map .incoming { font-size:11px; }
  .branch-labels b,.incoming b { font-size:15px; }
}
</style>
