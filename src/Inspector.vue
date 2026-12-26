<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import SimulationSwitchButton from './SimulationSwitchButton.vue'
import { computed, ref, watch } from 'vue'
import { Activity, Cable, ChevronRight, CircleAlert, Component, Crosshair, Link2, Search, Settings2, Unlink2, X } from 'lucide-vue-next'
import Symbol from './Symbol.vue'
import { accepts, labels } from './model'
import type { Doc, Item, Point, Voltage } from './model'
import { formatTime, formatValue, needsPoint, qualityText } from './useWorkbench'

const props = defineProps<{ doc: Doc; points: Point[]; selected: string[]; items: Item[]; readonly: boolean; locked: boolean; dismissible?: boolean; timestamp?: number }>()
const emit = defineEmits<{ update: [id: string, change: Partial<Item>]; bind: [id: string, pointId: string]; locate: [pointId: string]; dismiss: [] }>()
const item = computed(() => props.selected.length === 1 ? props.items[0] : undefined)
const hasVoltage = computed(() => item.value && !['meter', 'lamp', 'text'].includes(item.value.kind))
const current = computed(() => props.points.find(point => point.id === item.value?.pointId))
const isWire = computed(() => props.selected.length === 1 && props.doc.wires.some(wire => wire.id === props.selected[0]))
const wire = computed(() => props.doc.wires.find(wire => wire.id === props.selected[0]))
const endpoint = (id?: string) => props.doc.items.find(item => item.id === id)?.label || '图元'
const searchOpen = ref(false)
const query = ref('')
watch(() => item.value?.id, () => { searchOpen.value = false; query.value = '' })
const choices = computed(() => {
  const kind = item.value?.kind
  if (!kind) return []
  return props.points.filter(point => accepts(kind, point) && `${point.device} ${point.name} ${point.id}`.toLowerCase().includes(query.value.trim().toLowerCase()))
})
const featured = computed(() => ['in1.u', 'in1.i', 'in1.p'].flatMap(id => {
  const point = props.points.find(point => point.id === id)
  return point ? [point] : []
}))
const numberText = (value: number) => Math.round(value * 10) / 10

function updateNumber(id: string, field: 'x' | 'y' | 'w' | 'h', event: Event) {
  const input = event.target as HTMLInputElement
  const currentItem = item.value
  if (!currentItem) return
  if (!input.validity.valid || !Number.isFinite(input.valueAsNumber)) {
    input.value = String(numberText(currentItem[field]))
    return
  }
  emit('update', id, { [field]: input.valueAsNumber })
}

function updateVoltage(id: string, event: Event) {
  const value = (event.target as HTMLSelectElement).value
  const voltage: Voltage | undefined = value === '10' ? 10 : value === '0.4' ? 0.4 : undefined
  emit('update', id, { voltage })
}

function choose(id: string, pointId: string) {
  emit('bind', id, pointId)
  searchOpen.value = false
  query.value = ''
}
</script>

<template>
  <aside class="inspector" :aria-label="readonly ? '运行信息' : '属性面板'">
    <div class="inspector-head"><Settings2 :size="16" :stroke-width="1.8" /><h2>{{ readonly ? '监测详情' : '属性面板' }}</h2><span v-if="selected.length" class="selection-count">已选 {{ selected.length }} 项</span><button v-if="dismissible" type="button" class="icon-button dismiss-inspector" title="关闭详情" aria-label="关闭详情" @click="emit('dismiss')"><X :size="16" /></button></div>
    <div class="inspector-content">
      <template v-if="item">
        <section class="inspector-section">
          <div class="object-name"><span class="object-icon"><Symbol :kind="item.kind" /></span><span><strong>{{ item.label || labels[item.kind] }}</strong><small>{{ labels[item.kind] }}</small></span></div>
          <template v-if="!readonly">
            <label class="property-label" for="prop-label">名称</label>
            <textarea id="prop-label" :key="item.id" class="property-input" :rows="Math.min(item.label.split('\n').length, 4)" title="Shift+Enter 换行" :value="item.label" :disabled="locked" @change="emit('update', item.id, { label: ($event.target as HTMLTextAreaElement).value })" @keydown.enter.exact.prevent="($event.target as HTMLTextAreaElement).blur()"></textarea>
            <label v-if="hasVoltage" class="voltage-field">
              <span>电压等级</span>
              <select :value="item.voltage ?? ''" :disabled="locked" @change="updateVoltage(item.id, $event)">
                <option value="">自动</option><option value="10">10 kV</option><option value="0.4">0.4 kV</option>
              </select>
            </label>
            <div class="coordinate-form">
              <label v-for="field in [{ key: 'x', label: 'X', min: 0, max: 1120 }, { key: 'y', label: 'Y', min: 0, max: 720 }, { key: 'w', label: '宽', min: 1, max: 1120 }, { key: 'h', label: '高', min: 1, max: 720 }] as const" :key="field.key" :class="`coordinate-${field.key}`">
                <span>{{ field.label }}</span><input type="number" :aria-label="field.label" :value="numberText(item[field.key])" :disabled="locked" :min="field.min" :max="field.max" step="any" required @change="updateNumber(item.id, field.key, $event)" @keydown.enter="($event.target as HTMLInputElement).blur()" />
              </label>
            </div>
          </template>
        </section>

        <section v-if="needsPoint(item.kind)" class="inspector-section data-inspector">
          <div class="section-heading"><Link2 :size="15" /><h3>{{ readonly ? '实时测点' : '数据绑定' }}</h3></div>
          <div v-if="current" class="binding-card">
            <div class="binding-title"><strong>{{ current.name }}</strong><span class="quality-label" :class="current.quality"><i class="quality-dot" :class="current.quality" />{{ qualityText(current) }}</span></div>
            <p>{{ current.device }} / <span class="mono">{{ current.id }}</span></p>
            <dl><div><dt>实时值</dt><dd :class="current.quality">{{ formatValue(current) }}</dd></div><div><dt>{{ current.quality === 'stale' ? '最近有效' : '采样时间' }}</dt><dd>{{ formatTime(current.time) }}</dd></div></dl>
          </div>
          <p v-else class="missing-binding"><CircleAlert :size="15" />{{ item.pointId ? `无法读取测点 ${item.pointId}` : '尚未绑定测点' }}</p>
          <SimulationSwitchButton v-if="dismissible && current && (item.kind === 'breaker' || item.kind === 'switch')" :point-id="current.id" />
          <div v-if="!readonly" class="binding-actions">
            <button type="button" class="button subtle" :disabled="locked" :aria-expanded="searchOpen" @click="searchOpen = !searchOpen">{{ current ? '更换测点' : '选择测点' }}</button>
            <button v-if="item.pointId" type="button" class="icon-button" title="解除绑定" aria-label="解除绑定" :disabled="locked" @click="emit('update', item.id, { pointId: undefined })"><Unlink2 :size="16" /></button>
          </div>
          <div v-if="searchOpen && !readonly" class="binding-picker">
            <label class="search-field"><Search :size="14" /><input v-model="query" type="search" aria-label="搜索可绑定测点" placeholder="搜索可绑定测点" /></label>
            <div v-if="!choices.length" class="empty-panel">没有匹配的测点</div>
            <button v-for="point in choices" :key="point.id" type="button" class="binding-choice" :data-bind-point="point.id" :disabled="locked" @click="choose(item.id, point.id)">
              <span><strong><SearchHit :text="point.name" :query="query" /></strong><small><SearchHit :text="point.device" :query="query" /> · <SearchHit :text="point.id" :query="query" /></small></span><ChevronRight :size="14" />
            </button>
          </div>
        </section>
      </template>

      <section v-else-if="isWire" class="inspector-section">
        <div class="object-name"><span class="object-icon"><Cable :size="19" /></span><span><strong>连线</strong><small>端点连接</small></span></div>
        <dl class="wire-detail"><div><dt>起点</dt><dd>{{ endpoint(wire?.from.id) }}</dd></div><div><dt>终点</dt><dd>{{ endpoint(wire?.to.id) }}</dd></div></dl>
      </section>

      <section v-else-if="selected.length > 1" class="inspector-section">
        <div class="object-name"><span class="object-icon"><Component :size="19" /></span><span><strong>已选 {{ selected.length }} 个对象</strong><small>{{ items.length }} 个图元 · {{ selected.length - items.length }} 条连线</small></span></div>
        <p v-if="!readonly && items.length > 1" class="hint">使用工具栏将图元沿同一轴线对齐。</p>
      </section>

      <template v-else>
        <section class="inspector-section overview-section">
          <div class="section-heading"><Component :size="16" /><h3>画面概览</h3></div>
          <div class="metric-grid">
            <div><strong>{{ doc.items.length }}</strong><small>图元</small></div>
            <div><strong>{{ doc.wires.length }}</strong><small>连线</small></div>
            <div><strong>{{ new Set(doc.items.flatMap(object => object.pointId ? [object.pointId] : [])).size }}</strong><small>已用测点</small></div>
          </div>
        </section>

        <section class="inspector-section readings-section">
          <div class="section-heading"><Activity :size="16" /><h3>实时读数</h3><span class="section-meta">1号进线</span></div>
          <div class="reading-list">
            <button v-for="point in featured" :key="point.id" type="button" :title="`定位${point.name}`" @click="emit('locate', point.id)">
              <i class="quality-dot" :class="point.quality" /><span>{{ point.name }}</span><strong :class="point.quality">{{ formatValue(point) }}</strong>
            </button>
            <p v-if="!featured.length" class="hint">等待测点数据</p>
          </div>
          <p class="reading-time">最近采样 <span>{{ formatTime(timestamp) }}</span></p>
        </section>

        <div class="inspector-hint"><Crosshair :size="15" /><p>点选设备，查看{{ readonly ? '测点质量和来源' : '属性和测点绑定' }}。</p></div>
      </template>
    </div>
  </aside>
</template>
