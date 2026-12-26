<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import { computed, ref } from 'vue'
import { Cable, ChevronRight, Component, Layers3, ListTree, MousePointer2, Search } from 'lucide-vue-next'
import Symbol from './Symbol.vue'
import { kinds, labels } from './model'
import type { Doc, Kind, Point } from './model'
import { formatValue } from './useWorkbench'

const props = defineProps<{ doc: Doc; points: Point[]; selected: string[]; disabled: boolean }>()
const emit = defineEmits<{ add: [kind: Kind]; focus: [id: string]; point: [pointId: string] }>()
const tab = ref<'library' | 'points' | 'layers'>('library')
const query = ref('')
const filter = ref('all')
const groups = [
  { name: '一次设备', kinds: kinds.filter(kind => ['breaker', 'switch', 'transformer', 'bus', 'load', 'ct', 'vt', 'earth', 'fuse'].includes(kind)) },
  { name: '仪表与标注', kinds: kinds.filter(kind => ['meter', 'lamp', 'text'].includes(kind)) },
]
const tabs = [
  { id: 'library', label: '图元', icon: Component },
  { id: 'points', label: '测点', icon: ListTree },
  { id: 'layers', label: '图层', icon: Layers3 },
] as const
const deviceGroups = computed(() => {
  const matching = props.points.filter(point => {
    const isState = point.id.endsWith('.s')
    const matchesFilter = filter.value === 'all' || (filter.value === 'state' ? isState : !isState)
    return matchesFilter && `${point.device} ${point.name} ${point.id}`.toLowerCase().includes(query.value.trim().toLowerCase())
  })
  return [...new Set(matching.map(point => point.device))].map(device => ({ device, points: matching.filter(point => point.device === device) }))
})
const layerItems = computed(() => [...props.doc.items].reverse())

function startDrag(event: DragEvent, type: 'kind' | 'point', value: string) {
  if (props.disabled || !event.dataTransfer) return
  event.dataTransfer.effectAllowed = 'copy'
  event.dataTransfer.setData(`application/x-yd-${type}`, value)
}
</script>

<template>
  <aside class="asset-panel" aria-label="资源面板">
    <div class="asset-tabs" role="tablist" aria-label="编辑资源">
      <button v-for="entry in tabs" :key="entry.id" type="button" role="tab" :id="`tab-${entry.id}`" :aria-controls="`pane-${entry.id}`" :aria-selected="tab === entry.id" :class="{ active: tab === entry.id }" @click="tab = entry.id">
        <component :is="entry.icon" :size="15" :stroke-width="1.8" />{{ entry.label }}
      </button>
    </div>

    <div v-if="tab === 'library'" id="pane-library" class="asset-content library" role="tabpanel" aria-labelledby="tab-library">
      <div v-for="group in groups" :key="group.name" class="asset-group">
        <h2>{{ group.name }}</h2>
        <div class="symbol-grid">
          <button v-for="kind in group.kinds" :key="kind" type="button" :disabled="disabled" :draggable="!disabled" :data-kind="kind" :title="`添加${labels[kind]}`" @dragstart="startDrag($event, 'kind', kind)" @click="emit('add', kind)">
            <Symbol class="library-symbol" :kind="kind" />
            <span>{{ labels[kind] }}</span>
          </button>
        </div>
      </div>
    </div>

    <div v-else-if="tab === 'points'" id="pane-points" class="asset-content point-library" role="tabpanel" aria-labelledby="tab-points">
      <label class="search-field"><Search :size="15" /><input v-model="query" type="search" aria-label="搜索测点" placeholder="搜索设备或测点" /></label>
      <div class="point-filters" aria-label="测点类型">
        <button v-for="option in [{ id: 'all', name: '全部' }, { id: 'value', name: '数值' }, { id: 'state', name: '开关' }]" :key="option.id" type="button" :aria-pressed="filter === option.id" @click="filter = option.id">{{ option.name }}</button>
      </div>
      <div v-if="!deviceGroups.length" class="empty-panel">{{ points.length ? '未找到匹配测点' : '等待测点数据' }}</div>
      <div v-for="group in deviceGroups" :key="group.device" class="asset-group point-device">
        <h2><SearchHit :text="group.device" :query="query" /></h2>
        <button v-for="point in group.points" :key="point.id" type="button" class="point-row" :data-point="point.id" :draggable="!disabled" :disabled="disabled" :title="point.id" @dragstart="startDrag($event, 'point', point.id)" @click="emit('point', point.id)">
          <i class="quality-dot" :class="point.quality" />
          <span><SearchHit :text="point.name" :query="query" /><small><SearchHit :text="point.id" :query="query" /></small></span>
          <strong :class="point.quality">{{ formatValue(point) }}</strong>
        </button>
      </div>
    </div>

    <div v-else id="pane-layers" class="asset-content layer-list" role="tabpanel" aria-labelledby="tab-layers">
      <h2>图元 <span>{{ doc.items.length }}</span></h2>
      <button v-for="item in layerItems" :key="item.id" type="button" class="layer-row" :class="{ chosen: selected.includes(item.id) }" @click="emit('focus', item.id)">
        <Symbol :kind="item.kind" /><span>{{ item.label || labels[item.kind] }}</span><ChevronRight :size="13" />
      </button>
      <h2>连线 <span>{{ doc.wires.length }}</span></h2>
      <button v-for="(wire, index) in doc.wires" :key="wire.id" type="button" class="layer-row" :class="{ chosen: selected.includes(wire.id) }" @click="emit('focus', wire.id)">
        <Cable :size="16" /><span>连线 {{ index + 1 }}</span><ChevronRight :size="13" />
      </button>
    </div>

    <div v-if="tab === 'library'" class="pane-help"><MousePointer2 :size="14" /> <span>点击添加，或拖入画布</span></div>
    <div v-else-if="tab === 'points'" class="pane-help"><MousePointer2 :size="14" /> <span>拖到图元上绑定测点</span></div>
  </aside>
</template>

