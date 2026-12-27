<script setup lang="ts">
import { computed, ref } from 'vue'
import type { FlowNode } from './energyFlow'

const props = defineProps<{ incoming:FlowNode[]; outgoing:FlowNode[]; active:string }>()
const emit = defineEmits<{ choose:[id:string] }>()
const hover = ref('')
const format = new Intl.NumberFormat('zh-CN',{ maximumFractionDigits:2 })
const count = computed(() => Math.max(props.incoming.length,props.outgoing.length))
const height = computed(() => 110 + 54*count.value)
const ribbon = computed(() => Math.min(170,height.value-54*count.value))
function lanes(nodes:FlowNode[], exit:boolean) {
  const total = nodes.reduce((sum,node) => sum + node.energy,0)
  const gap = (height.value-ribbon.value)/nodes.length
  const base = (height.value-ribbon.value)/2
  let offset = 0
  return nodes.map((node,index) => {
    const thickness = node.energy/total*ribbon.value
    const edge = gap*(index+.5) + offset
    const y = exit ? base+offset : edge
    const target = exit ? edge : base+offset
    const x = exit ? 500 : 0, to = x+500
    const path = 'M'+x+' '+y+' C'+(x+245)+' '+y+' '+(to-245)+' '+target+' '+to+' '+target+
      ' v'+thickness+' C'+(to-245)+' '+(target+thickness)+' '+(x+245)+' '+(y+thickness)+' '+x+' '+(y+thickness)+' Z'
    offset += thickness
    return { ...node,path,top:edge+thickness/2,share:node.energy/total }
  })
}
const sides = computed(() => [lanes(props.incoming,false),lanes(props.outgoing,true)])
const links = computed(() => sides.value.flat())
const selected = computed(() => [hover.value,props.active].find(id => links.value.some(n => n.id === id)))
</script>

<template>
  <div class="sankey" :style="{height:height+'px'}" role="group" aria-label="电量桑基图">
    <div v-for="(nodes,side) in sides" :key="side" :class="side ? 'exit' : 'entry'">
      <button v-for="node in nodes" :key="node.id" type="button" :style="{top:node.top+'px','--tint':node.color}"
        :aria-pressed="active===node.id" :data-flow="node.id"
        :title="node.name+' · '+format.format(node.energy)+' kWh · '+format.format(node.share*100)+'%'"
        @mouseenter="hover=node.id" @mouseleave="hover=''" @focus="hover=node.id" @blur="hover=''" @click="emit('choose',node.id)">
        <span>{{ node.name }}</span><strong>{{ format.format(node.energy) }}</strong>
      </button>
    </div>
    <div class="ribbons">
      <svg :viewBox="'0 0 1000 '+height" preserveAspectRatio="none" aria-hidden="true">
        <path v-for="(node,i) in links" :key="i" :d="node.path" :fill="node.color"
          :opacity="selected === node.id ? .85 : hover ? .24 : .5" @click="emit('choose',node.id)"
          @mouseenter="hover=node.id" @mouseleave="hover=''"><title>{{ node.name }} · {{ format.format(node.energy) }} kWh</title></path>
        <rect x="494" :y="(height-ribbon)/2 - 3" width="12" :height="ribbon+6" fill="var(--theme-text)" />
      </svg>
      <span>配电汇总</span>
    </div>
  </div>
</template>

<style scoped>
.sankey { display:grid; grid-template-columns:clamp(88px,22%,200px) minmax(0,1fr) clamp(88px,22%,200px); isolation:isolate; }
.sankey>div { position:relative; }
.exit { grid-column:3; }
.ribbons { grid-row:1; grid-column:2; }
.ribbons svg { width:100%; height:100%; position:absolute; inset:0; }
.ribbons path { cursor:pointer; }
.ribbons span { position:absolute; left:50%; top:50%; transform:translate(-50%,-50%); background:var(--theme-bg); border:1px solid var(--theme-border); white-space:nowrap; font-size:12px; line-height:1.7; padding:0 4px; pointer-events:none; }
.sankey button { display:block; position:absolute; transform:translateY(-50%); text-align:left; color:inherit; background:none; font:inherit; overflow:hidden; width:100%; font-size:13px; padding:5px 9px; border:0; border-inline-start:4px solid var(--tint); }
.sankey button:is(:focus-visible,:hover,[aria-pressed=true]) { background:color-mix(in srgb,var(--tint) 12%,transparent); }
.sankey button span,.sankey button strong { display:block; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.sankey button strong { color:var(--tint); margin-top:3px; font-size:16px; }
.entry button { border:0; border-inline-end:4px solid var(--tint); text-align:right; }
@container (max-width:500px) {
  .sankey button { padding:4px; font-size:12px; }
  .sankey button strong { font-size:13px; }
  .ribbons span { writing-mode:vertical-rl; padding:3px 0; }
}
@media (prefers-reduced-motion:no-preference) { .ribbons path { transition:opacity .18s ease; } }
</style>
