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
const asset = (name: string) => '#' + uid + '-' + name
const paint = (name: string) => 'url(' + asset(name) + ')'
const page = ref(0)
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
    const startX = 400 + sign * (Math.abs(x - 400) > 200 ? 75 : 24)
    const elbow = Math.abs(x - 400) > 200 ? 148 : 182
    const path = sign ? `M${startX} 104 V${elbow - 23} l${sign * 30} 23 H${x - sign * 26} L${x} ${elbow + 20} V250` : 'M400 104V250'
    const icon = channel.name.includes('空调') ? 'fan' : channel.name.includes('照明') ? 'lamp'
      : channel.name.includes('动力') ? 'factory' : 'cabinet'
    return { ...channel, path, icon, flowing: main.value.active && channel.active }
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
          <pattern :id="uid + '-grid'" width="72" height="36" patternUnits="userSpaceOnUse">
            <path d="M0 18L36 0L72 18L36 36Z" stroke="currentColor" stroke-width=".65" fill="none" />
          </pattern>
          <linearGradient :id="uid + '-steel'" x2=".9" y2="1">
            <stop stop-color="#d8f8ff"/><stop offset=".52" stop-color="#83c1df"/><stop offset="1" stop-color="#5084ad"/>
          </linearGradient>
          <linearGradient :id="uid + '-wall'" x2="0" y2="1">
            <stop stop-color="#47779f"/><stop offset="1" stop-color="#123659"/>
          </linearGradient>
          <g :id="uid + '-box'">
            <path d="M0 0L27 -14V-99L0 -85Z" :fill="paint('wall')" stroke="#85cef6"/>
            <path d="M0 0L-36 -15V-100L0 -85Z" :fill="paint('steel')" stroke="#c8efff"/>
            <path d="M-36 -100L-9 -113L27 -99L0 -85Z" fill="#cdf1ff" stroke="#f0fbff"/>
            <g transform="matrix(1 .42 0 1 -36 -100)">
              <path d="M2 4H34V82H2Z M2 11H34 M2 34H34 M2 48H34" stroke="#426f95" stroke-width="1.2" fill="none"/>
              <path d="M4 14H32V32H4Z M6 39H15V44H6Z M27 52H30V63H27Z" fill="#12365a"/>
              <path d="M7 17H21V27H7Z" fill="#319de0"/><path d="M8 24l3 -3 2 2 3 -4 3 2" stroke="#cdffff" fill="none"/>
              <circle cx="26" cy="19" r="2" fill="#8ec1d7"/><circle cx="26" cy="26" r="2" fill="#bee3ee"/>
              <path d="M10 6H26V9H10Z" fill="#365879"/>
              <path v-for="i in 4" :key="i" :d="'M8 ' + (64 + i * 3) + 'h20'" stroke="#264960" stroke-width="1.6"/>
            </g>
            <path v-for="i in 5" :key="i" :d="'M5 ' + (-78 + i * 3) + 'l17 -9'" stroke="#12375a" stroke-width="1.5"/>
          </g>
          <g :id="uid + '-tower'" stroke="#92ceec" stroke-width="2" stroke-linejoin="round" fill="none">
            <path d="M-29 0L-11 -54L-7 -123L0 -146L7 -123L11 -54L29 0M-24 -13H24M-12 -54H12M-9 -88H9M-7 -123H7"/>
            <path d="M-24 -13L11 -54L-9 -88L7 -123L-7 -110L9 -88L-11 -54L24 -13M-18 -31H18M-20 -27L29 0M20 -27L-29 0"/>
            <path v-for="y in [-121,-94,-67]" :key="y" :d="'M-44 '+ y +'l37 -11h14l37 11zM-38 '+ y +'v12m76 -12v12'"/>
            <path d="M-32 0h9M23 0h9" stroke-width="5" />
          </g>
          <g :id="uid + '-factory'">
            <path d="M-34 -17V-49L-24 -45V-55L-8 -48V-58L10 -50V1Z" :fill="paint('steel')"/>
            <path d="M10 1V-50L37 -64V-13Z" :fill="paint('wall')"/>
            <path d="M-8 -58L18 -71L37 -64L10 -50Z M-24 -55L-8 -62V-48Z" fill="#d7f4ff"/>
            <path d="M17 -58V-88L26 -92V-62Z" fill="#335c84"/><path d="M17 -58V-88L9 -91V-61Z" fill="#99cbea"/>
            <path d="M9 -91L17 -95L26 -92L17 -88Z" fill="#eafcff"/>
            <path v-for="i in 2" :key="i" :d="'M-29 ' + (-49 + i * 12) + 'l34 14m11 -3l16 -8'" stroke="#153c5e" stroke-width="6" stroke-dasharray="6 3"/>
          </g>
          <g :id="uid + '-fan'">
            <path d="M-37 -17V-66L14 -46V4Z" :fill="paint('steel')"/>
            <path d="M14 4V-46L40 -60V-9Z" :fill="paint('wall')"/>
            <path d="M-37 -66L-10 -80L40 -60L14 -46Z" fill="#d9f6ff"/>
            <g transform="translate(-12 -31) skewY(22)">
              <circle r="19" fill="#173b58" stroke="#d9f6ff" stroke-width="2"/>
              <path v-for="i in 6" :key="i" :transform="'rotate(' + i * 60 + ')'" d="M0 0Q-9 -14 0 -16Q8 -16 0 0" fill="#88c9ec"/>
              <circle r="4" fill="#daffff"/>
            </g>
            <path v-for="i in 8" :key="i" :d="'M19 ' + (-44 + i * 5) + 'l16 -9'" stroke="#142c46" stroke-width="2"/>
          </g>
          <g :id="uid + '-lamp'">
            <path d="M-22 -18L4 -8L24 -19V-72L4 -62L-22 -71Z" :fill="paint('wall')"/>
            <path d="M-22 -18V-71L4 -62V-8Z" :fill="paint('steel')"/>
            <path d="M-22 -71L-2 -81L24 -72L4 -62Z" fill="#dcf8ff"/>
            <path v-for="i in 5" :key="i" :d="'M-17 '+(-70+i*9)+'l17 6M8 '+(-64+i*9)+'l13 -6'" stroke="#153c5e" stroke-dasharray="4 2" stroke-width="5"/>
            <path d="M-31 -9V-45L-41 -50H-52M28 -3V-39L39 -45H51" fill="none" stroke="#92c3df" stroke-width="4"/>
            <path d="M-52 -47h12M39 -42h12" stroke="#fbe9bf" stroke-width="3"/>
          </g>
          <g :id="uid + '-cabinet'"><use :href="asset('box')" transform="scale(.75)"/></g>
        </defs>
        <rect width="800" height="300" :fill="paint('grid')" class="ground" />
        <g v-for="branch in feeders" :key="branch.id" :data-line="branch.id" :class="{ flowing: branch.flowing, reverse: (branch.power ?? 0) < 0 }" fill="none" stroke-linejoin="round">
          <path :d="branch.path" class="channel" stroke-width="10"/>
          <path :d="branch.path" stroke="currentColor" stroke-width="2.5"/>
          <path v-if="branch.flowing" :d="branch.path" class="pulse" stroke-linecap="round" stroke-width="4"/>
        </g>
      </svg>
      <button type="button" class="substation" :aria-label="'选择' + main.name" :aria-pressed="selected === main.id" @click="selected = main.id">
      <svg viewBox="-180 -188 360 248" aria-hidden="true">
        <g :class="{ flowing: main.active }">
          <ellipse rx="172" ry="55" stroke="currentColor" stroke-opacity=".5" fill="none" stroke-dasharray="3 6" stroke-width="4"/>
          <ellipse rx="159" ry="50" stroke="currentColor" stroke-opacity=".8" fill="none" />
          <path d="M-137 -11V1Q-132 42 0 44Q132 42 137 1V-11" fill="#123355" stroke="currentColor" stroke-width="2"/>
          <ellipse cy="-10" rx="137" ry="41" fill="#174872" stroke="currentColor" stroke-width="2"/>
          <ellipse cy="-9" rx="119" ry="34" fill="#0d2d50" stroke="#599ad1"/>
          <use :href="asset('tower')" transform="translate(-62 -11) scale(1.1)"/>
          <path d="M-20 -110Q-4 -94 30 -101M-20 -80Q6 -62 41 -74" fill="none" stroke="#5b9dd3" stroke-width="2"/>
          <use v-for="i in 3" :key="i" :href="asset('box')" :x="i * 36 - 37" :y="i * 15 - 24"/>
          <path d="M-98 19Q-60 32 0 32Q60 32 98 19" stroke="currentColor" fill="none" stroke-width="3"/>
        </g>
      </svg>
      </button>
      <button type="button" class="incoming" :aria-pressed="selected === main.id" :aria-label="main.name + '有功功率 ' + numberText(main.power) + ' kW'" @click="selected = main.id">
        <span>{{ main.name }} · 有功功率</span>
        <div :class="{ warning: main.alarm }"><b>{{ numberText(main.power) }}</b> kW</div>
      </button>
      <div class="contact" :class="{ flowing: main.active }"><Zap :size="15" />{{ main.state }}</div>
      <div class="assets">
        <svg v-for="branch in feeders" :key="branch.id" viewBox="-68 -96 136 128" :class="{ flowing: branch.flowing }" aria-hidden="true">
          <path d="M-60 -8L-4 -34L60 -9V2L5 29L-60 4Z" fill="#112d47" stroke="currentColor" stroke-width="1.7"/>
          <path d="M-60 -8L-4 -34L60 -9L5 18Z" fill="#184267" stroke="currentColor" stroke-width="2"/>
          <path d="M-35 7L5 24L40 7" fill="none" stroke="currentColor" stroke-width="3"/>
          <use :href="asset(branch.icon)" transform="translate(0 -6)"/>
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
.power-map { container: power / size; display:grid; grid-template-rows: minmax(0,1fr) auto; flex:1; min-height:0; position:relative;
  background: radial-gradient(ellipse 52% 74% at 50% 28%, var(--halo), transparent); }
.map-scene { position:relative; min-height:0; }
.wires { position:absolute; width:100%; height:100%; inset:0; }
.ground { color:var(--blue); opacity:.24; mask-image: linear-gradient(transparent, black 62%, transparent); }
.power-map button { border:0; padding:0; background:none; color:var(--ov-sub); font:inherit; cursor:pointer; }
.power-map button:focus-visible { outline:2px solid var(--blue); outline-offset:-2px; }
.substation svg { width:100%; height:100%; }
.substation { position:absolute; height:58%; width:45%; top:0; left:27.5%; }
.assets,.branch-labels { display:grid; grid-auto-flow:column; grid-auto-columns:1fr; text-align:center; }
.assets { pointer-events:none; position:absolute; width:100%; height:37%; bottom:0; }
.assets svg { width:100%; height:100%; min-width:0; }
.assets svg, .wires g[data-line], .substation g { color:var(--idle); }
.power-map button.flowing,.power-map .flowing, .power-map .wires .flowing { color:var(--blue); }
.channel { stroke:currentColor; opacity:.14; }
.pulse { stroke:var(--pulse); stroke-dasharray:12 75; animation:feed 1.65s linear infinite; }
.reverse .pulse { animation-direction:reverse; }
@keyframes feed { to { stroke-dashoffset:-87; } }
@media (prefers-reduced-motion:reduce) { .pulse { animation:none; } }
.incoming,.contact { position:absolute; top:12%; color:var(--ov-sub); }
.power-map .incoming { left:3%; max-width:30%; padding:4px 8px; text-align:left; }
.power-map .incoming[aria-pressed=true] { border-left:2px solid var(--blue); background:linear-gradient(90deg,var(--light),transparent); }
.power-map .incoming:hover { background-color:var(--light); }
.power-map .substation:hover { filter:brightness(1.15); }
.incoming div { color:var(--blue); white-space:nowrap; }
.incoming b { font-size:clamp(19px,5cqw,56px); }
.contact { display:flex; align-items:center; gap:4px; right:4%; }
.branch-labels { padding:0; color:var(--ov-sub); }
.branch-labels span,.incoming span { display:block; text-overflow:ellipsis; overflow:hidden; white-space:nowrap; color:var(--ov-fg); }
.branch-labels b { font-size:clamp(16px,3.3cqw,36px); }
.branch-labels small { font-size:.92em; }
.branch-labels button { position:relative; padding:6px 0 10px; }
.branch-labels button::before { content:""; position:absolute; inset:-23cqh 0 0; }
.branch-labels button+button { border-left:1px solid var(--ov-line); }
.branch-labels button:hover,.branch-labels button[aria-pressed=true] { background:linear-gradient(0deg,var(--halo),transparent); box-shadow:inset 0 -3px var(--blue); }
.branch-labels button[aria-pressed=true] span { color:var(--blue); font-weight:700; }
.power-map button.warning,.power-map .warning { color:var(--amber); }
.no-branches { padding:20px; color:var(--ov-sub); text-align:center; }
nav { position:absolute; top:24%; right:3%; display:flex; align-items:center; gap:4px; }
nav button { background:none; border:1px solid var(--ov-line); color:var(--blue); display:grid; place-items:center; padding:4px; }
nav button:disabled { opacity:.45; }
@container power (max-width:440px) {
  .incoming,.contact { top:3%; font-size:11px; }
  .power-map .incoming { max-width:34%; left:1%; padding:2px 4px; font-size:11px; }
  .incoming b { font-size:17px; }
  .substation { top:8%; height:48%; }
  .branch-labels { font-size:11px; }
}
</style>
