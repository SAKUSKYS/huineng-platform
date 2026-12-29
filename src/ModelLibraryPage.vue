<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import SimulationSwitchButton from './SimulationSwitchButton.vue'
import { computed, nextTick, ref, watch } from 'vue'
import { ArrowLeft, ArrowUpRight, ChevronDown, Crosshair, Search, Star } from 'lucide-vue-next'
import { menuVisible } from './menuPreferences'
import type { Point, Telemetry } from './model'
import { readNavPreference, routeHref, saveNavPreference, updateRouteQuery, useMonitorQuery } from './navigation'
import { canOpen } from './permissions'
import { platformRouteRestriction } from './platformAuthorization'
import { session } from './session'
import { livePins, pinReading, sampleClock, selection } from './twin/catalog'
import { healthLabel } from './readingEvidence'
import { activeScenes } from './projectScenes'
import { previewId } from './distributionRoom'
import { matchingPart, searchModels } from './twin/library/search'
import { inSection, librarySections, modelLibrary, roomCategory, siteSection, type LibraryModel, type LibrarySection } from './twin/modelLibrary'
import ModelPreview from './twin/ModelPreview.vue'
import './twin/library.css'

const props = defineProps<{ points: Point[]; telemetry?: Telemetry; telemetryError: boolean }>()
const query = useMonitorQuery()
const models = new Map(modelLibrary.map(model => [model.id, model]))
const sections: LibrarySection[] = siteSection === 'distribution' ? ['distribution', 'station', 'full'] :
  siteSection ? [siteSection, 'station'] : ['station', 'distribution', 'solar', 'storage', 'full']
const startModels = { station: 'campus', distribution: 'power', solar: 'solar', storage: 'storage', full: 'campus' }
const firstSection = siteSection ?? (activeScenes.length === 1 && activeScenes[0] !== 'microgrid' ? activeScenes[0] : 'station')
function startingSection(): LibrarySection {
  const requested = query.value.get('catalog') as LibrarySection
  const model = models.get(query.value.get('model') ?? '')
  if (sections.includes(requested) && (!model || inSection(model, requested))) return requested
  return !model || inSection(model, firstSection) ? firstSection : sections.find(id => inSection(model, id)) ?? firstSection
}
const section = ref<LibrarySection>(startingSection())
const selected = computed(() => models.get(query.value.get('model') ?? '') ??
  models.get(startModels[siteSection ?? section.value]) ?? modelLibrary[0])
const search = ref('')
const category = ref('')
const tabs = { all: '全部', scenes: '场景', bound: '已绑定', unbound: '未绑定', favorites: '收藏' }
const filter = ref<keyof typeof tabs>('all')
const grid = ref<HTMLElement>()
const favoriteKey = computed(() => 'huineng.model-favorites.v1.' + encodeURIComponent(session.value?.user?.id ?? 'demo'))
const favorites = ref(new Set<string>())
watch(favoriteKey, key => {
  favorites.value = new Set((readNavPreference(key) ?? '').split('|').filter(id => models.has(id)))
}, { immediate: true, flush: 'sync' })
function favorite(id: string) {
  if (favorites.value.has(id)) favorites.value.delete(id)
  else favorites.value.add(id)
  saveNavPreference(favoriteKey.value, [...favorites.value].join('|'))
}

// Registration survives a lost connection. Only the shared, live frame supplies values.
const registry = computed(() => new Map(props.points.map(point => [point.id, point])))
const devices = computed(() => {
  const groups = new Map<string, Point[]>()
  for (const point of props.points) {
    const id = point.id.split('.')[0]
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id)!.push(point)
  }
  return groups
})
const deviceName = (model: LibraryModel) => devices.value.get(model.device ?? '')?.[0]?.device
function subtitle(model: LibraryModel) {
  if (model.kind === 'scene') return model.zone ? '监测场景' : '组合场景'
  const count = devices.value.get(model.device ?? '')?.length
  return count ? `已绑定 · ${count} 个测点` : section.value === 'distribution' ? roomCategory(model) : '未绑定'
}
const readings = computed(() => livePins(props.points, props.telemetry, props.telemetryError))
const bound = (model: LibraryModel) => !!model.device && devices.value.has(model.device)
const catalog = computed(() => modelLibrary.filter(model => inSection(model, section.value) &&
  (section.value !== 'station' || model.kind === 'scene' || bound(model))))
const group = (model: LibraryModel) => section.value === 'distribution' ? roomCategory(model)! : model.category
const categories = computed(() => [...new Set(catalog.value.map(group))])
const globalMatches = computed(() => searchModels(search.value, '', deviceName))
const available = computed(() => {
  const allowed = new Set(catalog.value)
  const all = globalMatches.value.filter(model => allowed.has(model) && (!category.value || group(model) === category.value))
  return {
    all, scenes: all.filter(model => model.kind === 'scene'), bound: all.filter(model => model.kind === 'device' && bound(model)),
    unbound: all.filter(model => model.kind === 'device' && !bound(model)),
    favorites: all.filter(model => favorites.value.has(model.id)),
  }
})
const visible = computed(() => available.value[filter.value])
const matching = computed(() => matchingPart(selected.value, search.value))
const showAll = sections.includes('full') ? 'full' : siteSection!
function changeSection(id: LibrarySection, keepSearch = false) {
  section.value = id
  category.value = ''
  filter.value = 'all'
  if (!keepSearch) search.value = ''
  const first = visible.value.find(item => item.id === startModels[siteSection ?? id]) ?? visible.value[0]
  const next = keepSearch ? visible.value[0] : first
  restoreScene = undefined
  updateRouteQuery({ catalog:id, model:next?.id ?? null, scene:null })
  void nextTick(revealSelection)
}
function clearFilters() {
  search.value = category.value = ''
  filter.value = 'all'
}
const sourceScene = computed(() => {
  const scene = models.get(query.value.get('scene') ?? '')
  return scene?.kind === 'scene' && scene.id !== selected.value.id ? scene : undefined
})
let restoreScene: { id: string; section: LibrarySection; search: string; category: string; filter: keyof typeof tabs } | undefined
function choose(id: string, fromScene?: string) {
  if (!models.has(id)) return
  restoreScene = fromScene
    ? { id: fromScene, section: section.value, search: search.value, category: category.value, filter: filter.value }
    : undefined
  if (!visible.value.some(model => model.id === id)) clearFilters()
  if (!catalog.value.some(item => item.id === id)) section.value = showAll
  updateRouteQuery({ model: id, catalog:section.value, scene: fromScene ?? null })
}
function returnToScene() {
  const id = sourceScene.value?.id
  if (!id) return
  const previous = restoreScene
  if (previous?.id === id) section.value = previous.section
  choose(id)
  if (previous?.id === id) {
    search.value = previous.search
    category.value = previous.category
    filter.value = previous.filter
    if (!visible.value.some(model => model.id === id)) clearFilters()
    void nextTick(revealSelection)
  }
}
watch([search, filter, category, section], () => {
  grid.value?.scrollTo(0, 0)
  void nextTick(revealSelection)
})
function revealSelection() {
  const list = grid.value
  const active = list?.querySelector('[data-library-model][aria-pressed=true]')
  if (!list || !active) return
  // Keep selection visible without moving the preview or the page on mobile.
  const box = list.getBoundingClientRect(), item = active.getBoundingClientRect()
  if (item.top < box.top) list.scrollTop += item.top - box.top - 8
  if (item.bottom > box.bottom) list.scrollTop += item.bottom - box.bottom + 8
  if (list.scrollWidth > list.clientWidth) list.scrollLeft += (item.left + item.right - box.left - box.right) / 2
}
watch(visible, () => {
  if (!visible.value.length) { part.value = undefined; expanded.value = false; staticPreview.value = false }
  if (visible.value.length && !visible.value.includes(selected.value)) choose(visible.value[0].id)
})
watch(selected, revealSelection, { flush: 'post' })
watch(grid, (list, _, cleanup) => {
  if (!list) return
  // Only reorient the selection when the grid switches between rows and a horizontal strip.
  let flow = ''
  const observer = new ResizeObserver(() => {
    if (!list.clientWidth || !list.clientHeight) return
    const next = getComputedStyle(list).gridAutoFlow
    if (next === flow) return
    flow = next
    revealSelection()
  })
  observer.observe(list)
  cleanup(() => observer.disconnect())
})

const deviceMetrics: Record<string, string[]> = {
  out1: ['p', 'rpm', 'torque', 'vibration'], out2: ['p', 'lux', 'dimming', 'i'],
  out3: ['p', 'supply', 'ret', 'flow'], 'hv-pt': ['uab', 'ubc', 'uca', 'f'],
  pv1: ['p', 'irr', 'udc', 'eff'], ess1: ['p', 'soc', 'vmin', 'tmax'],
}
const sceneMetrics: Record<string, string[]> = {
  campus: ['in1.p', 'in1.u', 'pv1.p', 'ess1.soc'],
  factory: ['out1.p', 'out1.rpm', 'out2.lux', 'out3.flow'],
  power: ['hv-pt.uab', 'hv-in.ia', 'in1.p', 'in1.pf'],
  solar: ['pv1.p', 'pv1.irr', 'pv1.udc', 'pv1.eff'],
  storage: ['ess1.p', 'ess1.soc', 'ess1.vmin', 'ess1.tmax'],
}
const sceneLabels: Record<string, string> = {
  'in1.p': '进线功率', 'in1.u': '进线电压', 'pv1.p': '光伏出力', 'ess1.soc': '储能荷电状态',
  'out1.p': '动力负荷', 'out1.rpm': '电机转速', 'hv-in.ia': '高压 A 相电流', 'hv-pt.uab': 'AB 线电压',
}
const allowTwin = computed(() => canOpen('twin') && menuVisible('twin') && !platformRouteRestriction('twin'))
const open = computed(() => {
  const model = selected.value
  if (!allowTwin.value || !model.zone || (model.kind === 'device' && !bound(model))) return
  return routeHref('twin', selection(model.zone, model.device))
})
const scope = computed(() => {
  const { device, kind, zone } = selected.value
  if (device) return devices.value.get(device) ?? []
  if (kind !== 'scene' || !zone) return []
  return [...devices.value].flatMap(([id, points]) => zone === 'campus' || selection(null, id).zone === zone ? points : [])
})
const expanded = ref(false)
const toggle = ref<HTMLButtonElement>()
const readingsGrid = ref<HTMLElement>()
const part = ref<string>()
const staticPreview = ref(false)
watch(selected, () => {
  expanded.value = false
  part.value = undefined
})
function useStaticPreview() {
  staticPreview.value = true
  part.value = undefined
}
async function toggleMetrics() {
  expanded.value = !expanded.value
  await nextTick()
  toggle.value?.focus({ preventScroll: true })
  if (readingsGrid.value) {
    readingsGrid.value.scrollTop = 0
    readingsGrid.value.scrollIntoView({ block: 'nearest' })
  }
}
const metrics = computed(() => {
  const { device, zone } = selected.value
  if (!scope.value.length) return []
  const ids = device
    ? (deviceMetrics[device] ?? ['p', 'u', 'i', 'pf', 'ia', 's']).map(key => device + '.' + key)
    : sceneMetrics[zone!] ?? []
  // Legacy stations have a smaller register. Fill the remaining places only
  // with actual points belonging to this device or scene.
  const all = scope.value.map(point => point.id)
  const shown = expanded.value ? all : [...new Set([...ids, ...all])].filter(id => registry.value.has(id)).slice(0, 4)
  return shown.map(id => {
    const point = registry.value.get(id)!
    const href = allowTwin.value ? routeHref('twin', { ...selection(null, id.split('.')[0]), point: id }) : undefined
    const name = device || expanded.value ? undefined : sceneLabels[id]
    return { ...pinReading(point, readings.value.values.get(id), name), href, device: point.device }
  })
})
const state = computed(() => {
  const valid = scope.value.filter(point => readings.value.values.has(point.id))
  if (valid.some(point => point.quality === 'alarm')) return '越限'
  return healthLabel[readings.value.health(scope.value)]
})
const latest = computed(() => Math.max(0, ...scope.value.map(point => readings.value.values.get(point.id)?.time ?? 0)))
const scenes = computed(() => catalog.value.filter(model => model.kind === 'scene').length)
</script>

<template>
  <main class="model-library-page" aria-labelledby="ml-title">
    <div class="ml-layout">
      <header class="ml-heading">
        <h1 id="ml-title">三维模型库</h1>
        <div class="ml-sections" role="group" aria-label="模型范围">
          <button v-for="key in sections" :key="key" type="button" :data-model-section="key"
            :aria-pressed="section === key" @click="changeSection(key)">{{ librarySections[key] }}</button>
        </div>
        <span>{{ catalog.length - scenes }} 个设备模型 · {{ scenes }} 个场景</span>
      </header>
      <section class="ml-catalog" aria-label="模型目录">
        <div class="ml-filters">
          <label class="ml-search">
            <Search :size="16" />
            <input v-model="search" type="search" aria-label="搜索模型" placeholder="模型、设备或部件" />
          </label>
          <div class="ml-category">
            <select v-model="category" aria-label="模型分类">
              <option value="">全部分类</option>
              <option v-for="item in categories" :key="item" :value="item">{{ section !== 'full' && item === '园区与厂房' ? '场景模型' : item }}</option>
            </select>
          </div>
        </div>
        <div role="group" aria-label="筛选模型" class="ml-tabs">
          <button v-for="(name, key) in tabs" :key="key" v-show="section !== 'station' || key !== 'unbound'" type="button" :data-model-filter="key"
            :aria-pressed="filter === key" @click="filter = key">{{ name }} <span>{{ available[key].length }}</span></button>
        </div>
        <div ref="grid" class="ml-grid">
          <div v-for="model in visible" :key="model.id" class="ml-item" :class="{ 'is-bound':bound(model) }">
            <button type="button" class="ml-select" :data-library-model="model.id" :aria-pressed="selected.id === model.id"
              :title="model.name" @click="choose(model.id)">
              <img :src="'/twin-tiles/' + previewId(model.id) + '.webp'" alt="" loading="lazy" decoding="async" />
              <strong><SearchHit :text="model.name" :query="search" /></strong>
              <small v-if="search && matchingPart(model,search)" class="ml-part-match"><SearchHit :text="matchingPart(model,search) ?? ''" :query="search" /></small>
              <small v-else><SearchHit :text="subtitle(model) ?? ''" :query="search" /></small>
            </button>
            <button type="button" class="ml-star" :data-model-favorite="model.id" :aria-pressed="favorites.has(model.id)"
              :aria-label="'收藏' + model.name" :title="favorites.has(model.id) ? '取消收藏' : '收藏'" @click="favorite(model.id)">
              <Star :size="15" />
            </button>
          </div>
          <div v-if="!visible.length" class="ml-empty" role="status">
            <span>{{ filter === 'favorites' && !favorites.size ? '暂无收藏' : '没有匹配的模型' }}</span>
            <button v-if="section !== showAll && search && globalMatches.length" type="button" @click="changeSection(showAll,true)">在{{ librarySections[showAll] }}搜索</button>
            <button type="button" @click="clearFilters">清除筛选</button>
          </div>
        </div>
      </section>
      <section v-if="visible.length" class="ml-detail" aria-labelledby="ml-name">
        <header class="ml-header">
          <button v-if="sourceScene" type="button" class="ml-return" data-return-scene
            :title="'返回' + sourceScene.name" :aria-label="'返回' + sourceScene.name" @click="returnToScene">
            <ArrowLeft :size="17" />
          </button>
          <div>
            <h2 id="ml-name">{{ selected.name }}</h2>
            <span>{{ selected.kind === 'scene' ? subtitle(selected) : group(selected) }}</span>
            <span v-if="selected.kind === 'device'"> · {{ deviceName(selected) ?? '未绑定' }}</span>
          </div>
          <button v-if="matching && !staticPreview" class="ml-locate" @click="part = matching">定位{{ matching }}</button>
          <SimulationSwitchButton v-if="selected.device" :point-id="selected.device + '.s'" />
          <a v-if="open" :href="open" data-model-open>进入三维看板<ArrowUpRight :size="16" /></a>
        </header>
        <div class="ml-preview" :data-model-preview="selected.id">
          <ModelPreview :model="selected" :points="points" :frame="readings" :switches="readings.switches" :part="part" @select="choose($event, selected.id)" @clear-part="part = undefined" @static="useStaticPreview" />
        </div>
        <div v-if="selected.parts.length" class="ml-parts">
          <span id="ml-parts-label"><Crosshair v-if="!staticPreview" :size="14" />{{ selected.kind === 'scene' ? '场景组成' : '主要部件' }}</span>
          <div v-if="staticPreview">{{ selected.parts.join(' · ') }}</div>
          <div v-else role="group" aria-labelledby="ml-parts-label" class="ml-part-list">
            <button v-for="name in selected.parts" :key="name" type="button" :data-model-part="name"
              :class="{ 'ml-hit': matching === name }" :aria-pressed="part === name" @click="part = part === name ? undefined : name">{{ name }}</button>
          </div>
        </div>
        <section v-if="metrics.length" class="ml-readings" aria-label="模型测点" @keydown.esc="expanded && toggleMetrics()">
          <header>
            <h3>{{ selected.kind === 'scene' ? '场景测点' : '绑定测点' }} <small>{{ scope.length }}</small></h3>
            <span :data-model-status="state">{{ state }}</span>
            <time v-if="latest">{{ readings.source }} · 最近 {{ sampleClock(latest) }}</time>
            <small v-else>{{ readings.source }}</small>
            <button v-if="scope.length > 4" ref="toggle" type="button" aria-controls="ml-metrics"
              :aria-expanded="expanded" class="ml-all" @click="toggleMetrics">
              {{ expanded ? '收起' : '全部' }}<ChevronDown :size="14" />
            </button>
          </header>
          <div id="ml-metrics" ref="readingsGrid" class="ml-metrics" :class="{ 'ml-expanded': expanded }">
            <component v-for="item in metrics" :key="item.point" :is="item.href ? 'a' : 'div'"
              :href="item.href" :data-model-point="item.point" :data-condition="item.state" :title="readings.hint(item.point)">
              <span>{{ item.name }} <ArrowUpRight v-if="item.href" :size="13" /></span>
              <strong>{{ item.value }}</strong>
              <code>{{ item.point }}<template v-if="expanded && selected.kind === 'scene'"> · {{ item.device }}</template></code>
              <small v-if="readings.issues.has(item.point)">{{ readings.issues.get(item.point) }}</small>
            </component>
          </div>
        </section>
      </section>
      <section v-else class="ml-detail ml-no-selection">
        <h2>{{ librarySections[section] }}</h2>
        <span>{{ catalog.length }} 个模型</span>
        <button v-if="section !== showAll" type="button" @click="changeSection(showAll)">查看{{ librarySections[showAll] }}</button>
      </section>
    </div>
  </main>
</template>
