<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowDown, ArrowUp, GripVertical, Timer, Bell } from 'lucide-vue-next'
import { alarmLevelNames } from './alarmLevels'
import type { StationDraft } from './stationRules'
import type { Point } from './model'
import { highlightName } from './pointDisplay'

const props = defineProps<{draft:StationDraft; points:Map<string,Point>; derived:Map<string,import('./stationRules').DerivedInput>}>()
const emit = defineEmits<{reorder:[from:number,to:number]; toggle:[]; edit:[index:number]}>()
const nodes = computed(() => [props.draft,...props.draft.conditions ?? []].map(c => {
  const point = props.points.get(c.pointId)
  const virtual = props.derived.get(c.pointId)
  return {
    label:point ? point.device+' · '+highlightName(point) : virtual ? '虚拟 · '+virtual.name : c.pointId || '选择测点',
    comparison:c.threshold === '' ? '待设阈值' : (c.operator === 'gt' ? '> ' : '< ') + c.threshold + ' ' + (point?.unit ?? virtual?.unit ?? ''),
  }
}))
const from = ref(-1), target = ref(-1)
function start(e:DragEvent, index:number) {
  if (!e.dataTransfer) return
  e.dataTransfer.effectAllowed='move'
  e.dataTransfer.setData('text/plain',String(index))
  from.value = index
}
function clear() { from.value = target.value = -1 }
function drop(index:number) {
  if (from.value >= 0 && from.value !== index) emit('reorder',from.value,index)
  clear()
}
</script>

<template>
  <section class="flow ops-full" aria-label="规则流程">
    <div class="inputs">
      <div v-for="(n,i) in nodes" :key="i" class="node" :class="{over:target===i && from!==i}"
        :draggable="nodes.length>1" @dragstart="start($event,i)" @dragend="clear"
        @dragover.prevent="target=i" @drop.prevent="drop(i)">
        <GripVertical v-if="nodes.length>1" :size="15" aria-hidden="true"/>
        <button type="button" class="source" :aria-label="'编辑条件 '+(i+1)" @click="emit('edit',i)">
          <span>{{ i ? '条件 '+(i+1) : '主测点' }} · {{ n.comparison }}</span>
          <b>{{ n.label }}</b>
        </button>
        <div v-if="nodes.length>1" class="moves">
          <button type="button" :aria-label="'上移条件 '+(i+1)" :disabled="i===0" @click="emit('reorder',i,i-1)"><ArrowUp :size="15"/></button>
          <button type="button" :aria-label="'下移条件 '+(i+1)" :disabled="i===nodes.length-1" @click="emit('reorder',i,i+1)"><ArrowDown :size="15"/></button>
        </div>
      </div>
    </div>
    <div class="outputs">
      <button v-if="nodes.length>1" type="button" class="gate" aria-label="切换组合逻辑" @click="emit('toggle')">{{ draft.logic==='any' ? '或' : '与' }}</button>
      <span class="gate"><Timer :size="15"/>{{ draft.holdSeconds === '' ? '—' : draft.holdSeconds+' 秒' }}</span>
      <span class="gate"><Bell :size="15"/>{{ alarmLevelNames[draft.level] }}</span>
    </div>
  </section>
</template>

<style scoped>
.flow { display:flex; align-items:center; flex-wrap:wrap; gap:10px 0; font-size:12px; color:var(--theme-text); }
.inputs { flex:1 1 210px; display:grid; gap:6px; padding-right:14px; border-right:1px solid var(--theme-link); min-width:0; }
.node,.gate { position:relative; display:flex; gap:5px; align-items:center; border:1px solid var(--business-rule); background:var(--business-hover); padding:5px; }
.node[draggable=true] { cursor:grab; }
.node.over { outline:2px solid var(--theme-link); }
.node::after,.gate::before { content:""; position:absolute; width:15px; height:1px; left:100%; background:var(--theme-link); }
button { border:0; background:transparent; color:inherit; cursor:pointer; font:inherit; padding:0; }
button:hover:not(:disabled),button:focus-visible,.source span { color:var(--theme-link); }
button:disabled { opacity:.3; cursor:default; }
.source { text-align:left; display:grid; gap:3px; overflow-wrap:anywhere; flex:1; min-width:0; }
.moves { display:flex; }
.moves button { display:grid; place-items:center; width:26px; height:32px; }
.outputs { display:flex; align-items:center; margin-left:auto; }
.gate { margin-left:14px; border:1px solid var(--business-rule); padding:7px; }
.gate::before { left:-15px; }
button.gate { color:var(--theme-link); font-weight:bold; border-color:currentColor; }
</style>
