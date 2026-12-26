<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import { ChevronRight } from 'lucide-vue-next'
import type { TopologyNode } from './deviceTopology'

defineProps<{ node: TopologyNode; selected: string; expanded: ReadonlySet<string>; forced: boolean; search: string }>()
defineEmits<{ select: [key: string]; toggle: [key: string] }>()
const labels = { project: '项目', site: '站点', area: '区域', device: '设备', gateway: '网关', asset: '资产', group: '设备组' }
</script>

<template>
  <li>
    <div class="topology-row" :class="{ 'is-selected': selected === node.key }">
      <button v-if="node.children.length" type="button" class="topology-toggle" :aria-expanded="forced || expanded.has(node.key)"
        :aria-label="`${forced || expanded.has(node.key) ? '收起' : '展开'} ${node.title}`" :disabled="forced" @click="$emit('toggle', node.key)">
        <ChevronRight :size="15" aria-hidden="true" />
      </button>
      <span v-else class="topology-spacer" aria-hidden="true" />
      <button type="button" class="topology-node" :data-node-kind="node.kind" :aria-current="selected === node.key ? 'true' : undefined" @click="$emit('select', node.key)">
        <span><SearchHit :text="node.title" :query="search" /></span><small>{{ labels[node.kind] }}</small>
      </button>
    </div>
    <ul v-if="node.children.length && (forced || expanded.has(node.key))" class="topology-children">
      <DeviceTopologyNode v-for="child in node.children" :key="child.key" :node="child" :selected="selected" :expanded="expanded" :forced="forced"
        :search="search" @select="$emit('select', $event)" @toggle="$emit('toggle', $event)" />
    </ul>
  </li>
</template>
