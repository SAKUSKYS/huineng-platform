<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import './business-page.css'
import './site-inventory.css'
import { computed, inject, ref, watch, type Ref } from 'vue'
import type { Telemetry } from './model'
import { session } from './session'
import { canOpen } from './permissions'
import { ArrowLeft, Search } from 'lucide-vue-next'
import { followReturn, returnHref, routeHref, updateRouteQuery, useMonitorQuery } from './navigation'
import { catalog } from './siteInventory'
import { defineAsyncPage } from './asyncPage'
import { projectName } from './projectProfile'
import { currentDeviceGroupScope } from './useDeviceGroups'
import type { ThingDraft } from './useThingDraft'

const received = inject<Readonly<Ref<Telemetry | undefined>>>('receivedTelemetry')
const ThingModelPanel = defineAsyncPage(() => import('./ThingModelPanel.vue'))
const drafts = new Map<string,ThingDraft>()
const owner = computed(() => {
  const station = received?.value?.site
  return currentDeviceGroupScope(session.value, JSON.stringify([session.value?.mode, projectName,
    station?.projectId, station?.instanceId, station?.id])) ?? ''
})
const retainModelTab = () => query.value.get('tab') === 'thing' ? 'thing' : null
const canViewTable = computed(() => received?.value?.delivery?.mode === 'simulation' && canOpen('devices')
  && (session.value?.mode === 'demo' || session.value?.user?.administrator))
const query = useMonitorQuery('product-models')
const search = computed({
  get: () => query.value.get('q') ?? '',
  set: value => updateRouteQuery({ q: value || null, tab: retainModelTab() }),
})
const indexedModels = catalog.models.map(model => ({
  model,
  terms: [model.id, model.name, model.category, model.description, ...model.protocols, ...model.interfaces,
    ...model.points.flatMap(point => [point.key, point.name]), ...model.events].join(' ').toLocaleLowerCase('zh-CN'),
}))
const results = computed(() => {
  const needle = search.value.trim().toLocaleLowerCase('zh-CN')
  return indexedModels.filter(entry => entry.terms.includes(needle)).map(entry => entry.model)
})
const selected = computed(() => results.value.find(model => model.id === query.value.get('model')) ?? results.value[0])
const selectedId = computed({
  get: () => selected.value?.id ?? '',
  set: id => { if (selected.value?.id !== id) updateRouteQuery({ model: id, tab: retainModelTab() }) },
})
const mobileModel = computed({
  get: () => selectedId.value,
  set: id => updateRouteQuery({ model: id, q: null, tab: retainModelTab() }),
})
const directory = ref<HTMLElement>()
watch([directory, selectedId, results], ([list]) => {
  const row = list?.querySelector('[aria-pressed="true"]')
  if (!list || !row || !list.clientHeight) return
  const { top, bottom } = row.getBoundingClientRect()
  const bounds = list.getBoundingClientRect()
  if (top < bounds.top) list.scrollTop += top - bounds.top
  else if (bottom > bounds.bottom) list.scrollTop += bottom - bounds.bottom
}, { flush: 'post' })
const pointRows = computed(() => (selected.value?.points ?? []).map(point => {
  const [file, section] = point.source.split(' · ', 2)
  return { ...point, file: section ? file : '', section: section ? point.source.slice(file.length + 3) : point.source }
}))
const pointManual = computed(() => {
  const file = pointRows.value[0]?.file
  return file && pointRows.value.every(point => point.file === file) ? file : ''
})
const sourceFiles = computed(() => {
  const files = new Map<string, Set<string>>()
  for (const source of selected.value?.sources ?? []) {
    const chapters = files.get(source.file) ?? new Set<string>()
    chapters.add(source.section)
    files.set(source.file, chapters)
  }
  return [...files].map(([file, chapters]) => ({ file, chapters: [...chapters] }))
})
const sections = [{ value: 'points', label: '测点' }, { value: 'events', label: '事件' }, { value: 'thing', label:'物模型' }, { value: 'sources', label: '说明书章节' }]
const tab = computed(() => sections.find(entry => entry.value === query.value.get('tab'))?.value ?? 'points')
const from = computed(() => returnHref(query.value.get('from'), 'sites'))
</script>

<template>
  <main class="business-page inventory-page" aria-labelledby="product-models-title">
    <header class="inventory-heading"><h1 id="product-models-title">产品模型</h1>
      <a v-if="canViewTable && !from" class="button outline" :href="routeHref('settings', { tab:'point-table' })">采集模型与点表</a>
      <a v-if="from" class="button outline" :href="from" @click="followReturn($event, from)"><ArrowLeft :size="15" aria-hidden="true" />返回站点</a>
    </header>

    <div class="inventory-layout inventory-product-layout">
      <section class="business-surface inventory-directory" aria-labelledby="product-library-heading">
        <header class="inventory-section-head">
          <h2 id="product-library-heading">型号目录</h2>
          <span class="inventory-model-count" role="status">{{ search.trim() ? results.length + ' / ' : '' }}{{ catalog.models.length }} 个型号</span>
        </header>
        <label class="inventory-search"><Search :size="15" aria-hidden="true" /><input v-model="search" type="search" aria-label="搜索产品模型" placeholder="型号、名称、测点或协议" /></label>
        <div v-if="results.length" ref="directory" class="inventory-directory-list inventory-product-list">
          <button v-for="model in results" :key="model.id" class="business-option inventory-model-choice" type="button"
            :aria-pressed="selectedId === model.id" aria-controls="inventory-model-detail" @click="selectedId = model.id">
            <strong><SearchHit :text="model.id" :query="search" /></strong><span><SearchHit :text="model.name" :query="search" /></span>
          </button>
        </div>
        <div v-if="indexedModels.length" class="inventory-model-select-control">
          <select v-model="mobileModel" class="inventory-model-select" aria-label="选择产品型号" data-select-search-label="搜索型号、名称、测点或协议">
            <option value="" disabled hidden>选择产品型号</option>
            <option v-for="{ model, terms } in indexedModels" :key="model.id" :value="model.id" :data-select-search="terms">{{ model.id }} · {{ model.name }}</option>
          </select>
        </div>
      </section>

      <div class="inventory-content">
        <section v-if="selected" :key="selected.id" id="inventory-model-detail" class="business-surface inventory-model-detail" :data-inventory-model="selected.id" aria-labelledby="selected-model-heading">
          <header class="inventory-section-head"><div><div class="inventory-muted"><SearchHit :text="selected.id" :query="search" /> · <SearchHit :text="selected.category" :query="search" /></div><h2 id="selected-model-heading"><SearchHit :text="selected.name" :query="search" /></h2></div></header>
          <p v-if="selected.description" class="inventory-boundary"><SearchHit :text="selected.description" :query="search" /></p>
          <dl class="inventory-device-properties inventory-model-properties">
            <div><dt>通讯协议</dt><dd><SearchHit :text="selected.protocols.join(' · ') || '说明书未列明'" :query="search" /></dd></div>
            <div><dt>硬件接口</dt><dd><SearchHit :text="selected.interfaces.join(' · ') || '说明书未列明'" :query="search" /></dd></div>
          </dl>
          <div class="inventory-model-summary">
            <div class="business-segments" style="flex-wrap:wrap" role="group" aria-label="产品模型资料">
              <button v-for="section in sections" :key="section.value" type="button" :aria-pressed="tab === section.value" @click="updateRouteQuery({ tab: section.value === 'points' ? null : section.value })">{{ section.label }}</button>
            </div>
            <span v-if="tab === 'points'" class="inventory-muted">{{ pointRows.length }} 个测点</span>
          </div>

          <template v-if="tab === 'points'">
            <template v-if="pointRows.length">
              <p v-if="pointManual" id="inventory-point-manual" class="inventory-point-manual"><span>测点来源</span>{{ pointManual }}</p>
              <table class="inventory-table inventory-product-points" role="table" aria-label="产品测点表" :aria-describedby="pointManual ? 'inventory-point-manual' : undefined">
                <thead role="rowgroup"><tr role="row"><th role="columnheader" scope="col">测点</th><th role="columnheader" scope="col">标识</th><th role="columnheader" scope="col">类型 / 单位</th><th role="columnheader" scope="col">{{ pointManual ? '参考页 / 章节' : '资料来源' }}</th></tr></thead>
                <tbody role="rowgroup">
                  <tr v-for="point in pointRows" :key="point.key" role="row">
                    <th role="rowheader" scope="row"><SearchHit :text="point.name" :query="search" /></th>
                    <td role="cell"><code><SearchHit :text="point.key" :query="search" /></code></td>
                    <td role="cell" class="inventory-point-format">{{ point.kind === 'number' ? '数值' : '状态' }}<template v-if="point.unit"> / {{ point.unit }}</template></td>
                    <td role="cell" class="inventory-point-source"><span v-if="!pointManual && point.file">{{ point.file }}</span>{{ point.section }}</td>
                  </tr>
                </tbody>
              </table>
            </template>
            <p v-else class="inventory-empty">当前型号暂无可确认的测点资料。</p>
          </template>
          <template v-else-if="tab === 'events'">
            <ul v-if="selected.events.length" class="inventory-model-list"><li v-for="event in selected.events" :key="event"><SearchHit :text="event" :query="search" /></li></ul>
            <p v-else class="inventory-empty">说明书未明确列出事件类型。</p>
          </template>
          <ThingModelPanel v-else-if="tab === 'thing'" :key="owner+'/'+selected.id" :model="selected"
            :version="catalog.version" :owner="owner" :buffers="drafts" />
          <template v-else>
            <ul v-if="sourceFiles.length" class="inventory-model-list"><li v-for="source in sourceFiles" :key="source.file"><strong>{{ source.file }}</strong>
              <ul class="inventory-source-chapters"><li v-for="chapter in source.chapters" :key="chapter">{{ chapter }}</li></ul>
            </li></ul>
            <p v-else class="inventory-empty">当前型号暂无可确认的章节资料。</p>
          </template>
          <ul v-if="selected.notes.length" class="inventory-model-list inventory-model-notes"><li v-for="note in selected.notes" :key="note">{{ note }}</li></ul>
        </section>
        <div v-else class="business-surface inventory-model-empty">
          <p class="inventory-empty" role="status">{{ catalog.models.length ? '没有匹配的型号。' : '当前没有可显示的型号资料。' }}</p>
          <button v-if="search" class="button outline" type="button" @click="search = ''">清除搜索</button>
        </div>
      </div>
    </div>
  </main>
</template>
