<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { ArrowDown, ArrowUp, GripVertical, House, RotateCcw, Search } from 'lucide-vue-next'
import { defaultMenuLayout, hiddenMenuRoutes, menuLayout, saveMenuSettings, type MenuLayout } from './menuPreferences'
import type { PageRoute } from './navigation'
import { canOpen } from './permissions'
import { menuEntries, menuHome, menuTemplates } from './platformMenu'
import MenuEntryName from './MenuEntryName.vue'

const term = ref('')
const feedback = ref('')
const picked = ref('')
const available = computed(() => menuEntries.map(group => ({
  ...group, links: group.links.filter(link => canOpen(link.route)),
})).filter(group => group.links.length))
const home = computed(() => canOpen(menuHome.route))
const routes = computed(() => [
  ...home.value ? [menuHome.route] : [],
  ...available.value.flatMap(group => group.links.map(link => link.route)),
])
const presetLabels: Record<string, string> = { complete:'全部', distribution:'配电', renewable:'光储' }
const presets = menuTemplates.filter(template => presetLabels[template.id])

// Only draft the fields actually changed. Other tabs can still update the remaining fields.
const visibility = ref(new Map<PageRoute, boolean>())
const names = ref({ groupNames: {} as Record<string,string>, pageNames: {} as Record<string,string> })
const orders = ref<Record<string,string[]>>({})
const groupKey = 'groups'
function selected(route: PageRoute) {
  return visibility.value.get(route) ?? !hiddenMenuRoutes.value.has(route)
}
function setVisible(route: PageRoute, visible: boolean) {
  if (visible === !hiddenMenuRoutes.value.has(route)) visibility.value.delete(route)
  else visibility.value.set(route, visible)
  feedback.value = ''
}
function selectPreset(included: ReadonlySet<PageRoute>) {
  for (const route of routes.value) setVisible(route, included.has(route))
}
const shown = computed(() => routes.value.filter(selected).length)
function rename(kind: 'pageNames'|'groupNames', id: string, name: string, original: string) {
  if (name === (menuLayout.value[kind][id] ?? original)) delete names.value[kind][id]
  else names.value[kind][id] = name === original ? '' : name
  feedback.value = ''
}
function setOrder(scope: string, ids: string[]) {
  const current = scope === groupKey ? menuLayout.value.groupOrder : menuLayout.value.pageOrder[scope]
  if (current.filter(id => ids.includes(id)).every((id, i) => id === ids[i])) delete orders.value[scope]
  else orders.value[scope] = ids
  feedback.value = ''
}
// A restricted account edits only the slots it can see, including on reset.
function mergeOrder(scope: string, saved: string[], allowed: string[]) {
  const ids = orders.value[scope]?.filter(id => allowed.includes(id))
  if (!ids?.length) return saved
  let index = 0
  return saved.map(id => ids.includes(id) ? ids[index++] : id)
}
function mergeNames(kind: 'pageNames'|'groupNames', allowed: string[]) {
  const merged = { ...menuLayout.value[kind] }
  for (const [id, name] of Object.entries(names.value[kind])) {
    if (!allowed.includes(id)) continue
    if (name) merged[id] = name
    else delete merged[id]
  }
  return merged
}
const layout = computed<MenuLayout>(() => {
  const saved = menuLayout.value
  const ids = available.value.map(group => group.id)
  const pageOrder = { ...saved.pageOrder }
  for (const group of available.value) {
    pageOrder[group.id] = mergeOrder(group.id, saved.pageOrder[group.id], group.links.map(link => link.route))
  }
  return {
    groupOrder: mergeOrder(groupKey, saved.groupOrder, ids), pageOrder,
    groupNames: mergeNames('groupNames', ids), pageNames: mergeNames('pageNames', routes.value),
  }
})
const changed = computed(() => routes.value.some(route => selected(route) === hiddenMenuRoutes.value.has(route)) ||
  JSON.stringify(layout.value) !== JSON.stringify(menuLayout.value))
function discard() {
  visibility.value.clear()
  names.value = { groupNames:{}, pageNames:{} }
  orders.value = {}
  feedback.value = ''
}
function reset() {
  discard()
  const defaults = defaultMenuLayout()
  setOrder(groupKey, defaults.groupOrder.filter(id => available.value.some(group => group.id === id)))
  for (const group of available.value) {
    rename('groupNames', group.id, group.label, group.label)
    setOrder(group.id, defaults.pageOrder[group.id].filter(id => group.links.some(link => link.route === id)))
  }
  for (const route of routes.value) {
    setVisible(route, true)
    if (menuLayout.value.pageNames[route]) names.value.pageNames[route] = ''
  }
}
function apply() {
  const hidden = new Set(hiddenMenuRoutes.value)
  for (const route of routes.value) {
    if (selected(route)) hidden.delete(route)
    else hidden.add(route)
  }
  const saved = saveMenuSettings(hidden, layout.value)
  discard()
  feedback.value = saved ? '菜单设置已保存。' : '已调整当前标签页，浏览器未能保存。'
}

const groups = computed(() => layout.value.groupOrder.flatMap(id => {
  const group = available.value.find(item => item.id === id)
  if (!group) return []
  const links = layout.value.pageOrder[id].flatMap(route => group.links.filter(link => link.route === route))
  return [{ ...group, name:layout.value.groupNames[id] ?? group.label, links, shown:links.filter(link => selected(link.route)).length }]
}))
const current = computed(() => groups.value.find(group => group.id === picked.value) ??
  groups.value.find(group => group.links.length > 1) ?? groups.value[0])
const pageName = (link: typeof menuHome) => layout.value.pageNames[link.route] ?? link.label
const fold = (s: string) => s.normalize('NFKC').toLowerCase()
const query = computed(() => fold(term.value.trim()))
function matches(link: typeof menuHome, group = '首页') {
  const text = fold([group, link.label, pageName(link), link.route].join(' '))
  return query.value.split(/\s+/).every(word => text.includes(word))
}
const results = computed(() => {
  if (!query.value) return current.value ? [current.value] : []
  return groups.value.map(group => ({
    ...group, links:group.links.filter(link => matches(link, group.name + ' ' + group.label)),
  })).filter(group => group.links.length)
})

const directory = ref<HTMLElement>()
function orderedIds(scope: string) {
  return scope === groupKey ? groups.value.map(group => group.id)
    : groups.value.find(group => group.id === scope)?.links.map(link => link.route) ?? []
}
function move(scope: string, id: string, to: number) {
  const ids = orderedIds(scope)
  const from = ids.indexOf(id)
  if (from === -1 || from === to || to < 0 || to >= ids.length || query.value) return
  ids.splice(from, 1)
  ids.splice(to, 0, id)
  setOrder(scope, ids)
  if (scope === groupKey) {
    picked.value = id
    void nextTick(() => directory.value?.children[to]?.scrollIntoView({block:'nearest', inline:'nearest'}))
  }
}
const drag = ref<{ scope:string; id:string; over:string; pointer:number }>()
function startDrag(event: PointerEvent, scope: string, id: string) {
  if (event.button || !event.isPrimary) return
  const handle = event.currentTarget as HTMLElement
  handle.setPointerCapture(event.pointerId)
  drag.value = { scope, id, over:id, pointer:event.pointerId }
}
function track(event: PointerEvent) {
  const state = drag.value
  if (!state || event.pointerId !== state.pointer) return
  const key = state.scope === groupKey ? 'data-menu-group' : 'data-menu-page'
  const row = document.elementFromPoint(event.clientX, event.clientY)?.closest('[' + key + ']')
  state.over = row?.getAttribute(key) ?? ''
}
function drop(event: PointerEvent) {
  const state = drag.value
  if (!state || event.pointerId !== state.pointer) return
  track(event)
  drag.value = undefined
  move(state.scope, state.id, orderedIds(state.scope).indexOf(state.over))
}
function marker(scope: string, id: string) {
  const state = drag.value
  if (state?.scope !== scope) return
  if (state.id === id) return 'moving'
  if (state.over !== id) return
  const ids = orderedIds(scope)
  return ids.indexOf(id) < ids.indexOf(state.id) ? 'before' : 'after'
}
</script>

<template>
  <section class="business-surface menu-settings" aria-label="左栏菜单" @pointermove="track" @pointerup="drop"
    @lostpointercapture="drag = undefined" @pointercancel="drag = undefined" @keydown.esc="drag = undefined">
    <div v-if="routes.length" class="menu-settings-toolbar">
      <div class="business-segments" role="group" aria-label="菜单预设">
        <button v-for="preset in presets" :key="preset.id" type="button"
          :aria-pressed="routes.every(route => preset.routes.has(route) === selected(route))" @click="selectPreset(preset.routes)">{{ presetLabels[preset.id] }}</button>
      </div>
      <span>显示 {{ shown }} / {{ routes.length }} 个入口</span>
      <label class="menu-settings-search"><Search :size="16" aria-hidden="true" />
        <input v-model="term" type="search" aria-label="搜索菜单" placeholder="搜索入口或分组" />
      </label>
    </div>

    <div v-if="home && matches(menuHome)" class="home" :data-menu-page="menuHome.route">
      <House :size="17" /><span>首页</span>
      <MenuEntryName toggle-id="personal-menu-home" :original="menuHome.label" :name="pageName(menuHome)" :query="term"
        @rename="rename('pageNames', menuHome.route, $event, menuHome.label)" />
      <input id="personal-menu-home" type="checkbox" :aria-label="pageName(menuHome)" :checked="selected(menuHome.route)"
        @change="setVisible(menuHome.route, ($event.target as HTMLInputElement).checked)" />
    </div>

    <div v-if="results.length" class="menu-workspace" :class="{ searching:query }">
      <div v-if="!query" class="directory">
        <div class="caption">导航分组<span>显示 / 总数</span></div>
        <div ref="directory" role="group" aria-label="导航分组" class="group-list">
          <div v-for="group in groups" :key="group.id" class="group-row" :data-menu-group="group.id"
            :class="[marker(groupKey, group.id), { active: current?.id === group.id }]">
            <span v-if="groups.length > 1" class="menu-grip" title="拖动分组排序" @pointerdown.prevent="startDrag($event, groupKey, group.id)">
              <GripVertical :size="16" />
            </span>
            <button class="menu-pick" type="button" :aria-label="group.name" :aria-pressed="group.id === current?.id"
              :title="group.name" @click="picked = group.id">
              <component :is="group.icon" :size="17" />
              <span>{{ group.name }}</span><small>{{ group.shown }} / {{ group.links.length }}</small>
            </button>
          </div>
        </div>
      </div>
      <div class="contents">
        <div v-for="group in results" :key="group.id" class="section">
          <div :data-menu-heading="group.id" class="heading">
            <MenuEntryName group :original="group.label" :name="group.name" :query="term"
              @rename="rename('groupNames', group.id, $event, group.label)" />
            <div v-if="!query && groups.length > 1" class="arrows">
              <button type="button" title="上移分组" :aria-label="'上移'+group.label" :disabled="group === groups[0]"
                @click="move(groupKey, group.id, groups.indexOf(group)-1)"><ArrowUp :size="16"/></button>
              <button type="button" title="下移分组" :aria-label="'下移'+group.label" :disabled="group === groups.at(-1)"
                @click="move(groupKey, group.id, groups.indexOf(group)+1)"><ArrowDown :size="16"/></button>
            </div>
            <button v-if="!query" type="button" class="all"
              @click="group.links.forEach(link => setVisible(link.route, group.shown !== group.links.length))">
              {{ group.shown === group.links.length ? '全部隐藏' : '全部显示' }}
            </button>
          </div>
          <div class="page-list" :style="{ '--half': Math.ceil(group.links.length / 2) }">
            <div v-for="(link,i) in group.links" :key="link.route" class="page-row" :data-menu-page="link.route"
              :class="[marker(group.id, link.route), { muted:!selected(link.route) }]">
              <span v-if="!query && group.links.length>1" class="menu-grip" title="拖动入口排序" @pointerdown.prevent="startDrag($event, group.id, link.route)">
                <GripVertical :size="16" />
              </span>
              <span v-if="!query" class="position" aria-hidden="true">{{ String(i + 1).padStart(2, '0') }}</span>
              <input :id="'personal-menu-' + link.route" type="checkbox" :aria-label="pageName(link)" :checked="selected(link.route)"
                @change="setVisible(link.route, ($event.target as HTMLInputElement).checked)" />
              <MenuEntryName :toggle-id="'personal-menu-' + link.route" :original="link.label" :name="pageName(link)" :query="term"
                @rename="rename('pageNames', link.route, $event, link.label)" />
              <div v-if="!query && group.links.length>1" class="arrows">
                <button type="button" title="上移入口" :aria-label="'上移'+link.label" :disabled="i===0"
                  @click="move(group.id,link.route,i-1)"><ArrowUp :size="16"/></button>
                <button type="button" title="下移入口" :aria-label="'下移'+link.label" :disabled="i===group.links.length-1"
                  @click="move(group.id,link.route,i+1)"><ArrowDown :size="16"/></button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
    <p v-else-if="!home || !matches(menuHome)" class="empty" role="status">{{ routes.length ? '未找到符合条件的入口。' : '当前没有可调整的菜单入口。' }}</p>
    <footer v-if="routes.length" class="menu-settings-footer">
      <button type="button" class="reset" title="恢复默认名称和顺序，显示所有入口" @click="reset"><RotateCcw :size="14"/>恢复默认</button>
      <span role="status">{{ feedback || (changed ? '有未应用的更改。' : '') }}</span>
      <div>
        <button type="button" class="button outline" :disabled="!changed" @click="discard">撤销更改</button>
        <button type="button" class="button primary" @click="apply">应用菜单</button>
      </div>
    </footer>
  </section>
</template>

<style scoped>
.menu-settings { container-type:inline-size; min-width:0; font-size:14px; color:var(--theme-text); font-variant-numeric:tabular-nums }
.menu-settings :deep(svg) { flex:none; stroke-width:1.7 }
.menu-settings-toolbar,.menu-settings-footer,.home,.heading,.page-row,.caption,.group-row,.menu-pick,.arrows,.reset { display:flex; align-items:center; gap:8px }
.menu-settings-toolbar,.menu-settings-footer { flex-wrap:wrap; padding:12px 16px; gap:8px 16px }
.menu-settings-toolbar,.home,.heading,.caption { border-block-end:1px solid var(--business-rule) }
.menu-settings-toolbar,.menu-settings-footer > span,.empty,.caption,.home > span,.muted { color:var(--theme-text-muted) }
.menu-settings-toolbar,.menu-settings-footer > span,.empty,.caption,.home > span { font-size:13px }
.menu-settings-toolbar .business-segments,.menu-settings-toolbar .business-segments button { border-radius:var(--shape-component-radius) }
.menu-settings-search {
  display:flex; align-items:center; gap:8px; margin-inline-start:auto; padding-inline:8px; flex:0 1 280px;
  border:1px solid var(--theme-input-border); border-radius:var(--shape-component-radius); background:var(--theme-surface-muted);
}
.menu-settings-search:focus-within { outline:2px solid var(--theme-focus); outline-offset:1px }
.menu-settings-search input { min-width:0; width:100%; min-height:34px; padding:0; border:0; outline:0; background:transparent; color:var(--theme-text) }
.menu-settings-search input:focus-visible { outline:none }
.home { min-height:52px; padding:4px 16px }
.home > span { margin-right:8px }
.menu-workspace { display:grid; grid-template-columns:clamp(220px,26%,320px) minmax(0,1fr) }
@media screen and (min-width:1151px) {
  .menu-settings { min-height:100%; display:flex; flex-direction:column }
  .menu-workspace,.menu-settings > .empty { flex:1 }
}
.menu-workspace.searching { display:block }
.directory { border-inline-end:1px solid var(--business-rule) }
.caption,.heading { min-height:52px; padding:4px 16px; justify-content:space-between; background:var(--theme-surface-muted) }
.group-list { padding:8px }
.group-row { gap:0; border-radius:var(--business-control-radius) }
.group-row + .group-row { margin-top:4px }
.menu-pick,.arrows button,.all,.reset { font:inherit; color:inherit; border:0; background:none; border-radius:var(--business-control-radius); padding:0 }
.menu-pick { flex:1; min-width:0; min-height:40px; padding-inline:4px 8px }
.menu-pick span { white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.menu-pick small { margin-left:auto; font-size:12px; color:var(--theme-text-muted); white-space:nowrap }
.group-row.active { color:var(--theme-link); background:var(--theme-accent-soft); font-weight:650 }
.active .menu-pick small { color:inherit }
.menu-grip { display:grid; place-items:center; height:36px; width:24px; color:var(--theme-text-muted); touch-action:none; cursor:grab; user-select:none; flex:none }
.menu-grip:hover { color:var(--theme-link) }
.menu-grip:active { cursor:grabbing }
.contents { min-width:0 }
.page-row { min-height:48px; padding:4px 16px; border-bottom:1px solid var(--business-rule) }
.position { display:none; color:var(--theme-text-muted); font-size:12px }

@container (min-width: 900px) {
  .home .entry-name,.heading .entry-name { flex:0 1 auto }
  .home input[type="checkbox"] { margin-inline-start:8px }
  .heading { justify-content:flex-start }
  .all { border-inline-start:1px solid var(--theme-border); padding-inline:16px; margin-inline-start:8px }
  .page-row { min-height:52px; min-width:0 }
  .page-row .position { display:block; min-width:2ch }
  .page-row input[type="checkbox"] { margin-inline:6px 8px }
}
@container (min-width: 1140px) {
  .menu-workspace { grid-template-columns: clamp(300px,24%,380px) minmax(0,1fr) }
  .menu-workspace:not(.searching) .page-list {
    display:grid; grid-auto-flow:column; grid-template-columns:repeat(2,minmax(0,1fr));
    grid-template-rows:repeat(var(--half),auto);
    background:linear-gradient(var(--business-rule),var(--business-rule)) 50% 0/1px 100% no-repeat;
  }
  .menu-pick,.page-row,.home { font-size:clamp(15px, .75vw, 17px) }
  .group-row .menu-pick { min-height:clamp(44px, 5.6vh, 62px) }
  .menu-settings-toolbar,.home,.heading,.caption { min-height:clamp(56px, 6.5vh, 72px) }
  .page-row { min-height:clamp(58px, 8vh, 94px); gap:12px; padding-inline:clamp(16px, 1.35cqi, 32px) }
  .page-row .entry-name { flex:0 1 auto }
  .page-row .arrows { margin-inline-start:6px }
}

.arrows { gap:0; color:var(--theme-text-muted) }
.arrows button { display:grid; place-items:center; width:32px; height:32px }
.arrows button:disabled { opacity:.32 }
.reset,.all { font-size:13px; color:var(--theme-link); min-height:32px; white-space:nowrap }
.reset { color:var(--theme-text-muted) }
.all { padding:0 4px }
.arrows button:not(:disabled):hover,.all:hover { background:var(--theme-accent-soft); color:var(--theme-link) }
.reset:hover { color:var(--theme-link) }
.menu-settings input[type="checkbox"] {
  appearance:none; position:relative; flex:none; width:34px; height:20px; margin:0; padding:0; border:none; border-radius:12px;
  background:color-mix(in srgb,var(--theme-text-muted) 65%,var(--theme-surface)); cursor:pointer;
}
.menu-settings input[type="checkbox"]::before {
  content:""; position:absolute; left:3px; top:3px; width:14px; height:14px; border:0; border-radius:50%; background:var(--theme-surface);
  opacity:1; transform:none;
}
.menu-settings input[type="checkbox"]::after { content:""; position:absolute; inset:-8px -4px; width:auto; height:auto; transform:none; pointer-events:auto }
.menu-settings input[type="checkbox"]:checked { background:var(--theme-accent) }
.menu-settings input[type="checkbox"]:checked::before { transform:translateX(14px); background:var(--theme-on-accent) }
.menu-settings input[type="checkbox"]:focus-visible { outline:2px solid var(--theme-focus); outline-offset:3px }
.empty { margin:24px 16px }
.menu-settings-footer { position:sticky; z-index:1; bottom:0; border-top:1px solid var(--business-rule); background:var(--theme-surface) }
.menu-settings-footer > div { display:flex; margin-left:auto; gap:8px }
.moving { opacity:.65; background:var(--theme-accent-soft) }
.before { box-shadow:inset 0 2px var(--theme-link) }
.after { box-shadow:inset 0 -2px var(--theme-link) }
@media (hover:hover) and (pointer:fine) {
  .page-row:not(.moving):hover,.group-row:not(.active):hover { background:var(--theme-row) }
  .page-row:not(:hover,:focus-within) .arrows { opacity:0 }
  @container (min-width:1140px) {
    .page-row:not(:hover,:focus-within) .arrows { opacity:.65 }
  }
}
@media (prefers-reduced-motion:no-preference) {
  .menu-settings input[type="checkbox"]::before { transition:transform var(--motion-fast) var(--motion-ease) }
  .arrows { transition:opacity var(--motion-fast) }
}
@media (pointer:coarse) {
  .arrows button { width:40px; height:40px }
  .menu-grip { width:32px; height:40px }
}
@container (max-width:610px) {
  .menu-settings-search { flex:1 0 100% }
  .menu-settings-toolbar { justify-content:space-between }
  .menu-workspace { display:block }
  .directory { border:0 }
  .caption { display:none }
  .group-list { display:flex; overflow:auto; gap:4px }
  .group-row { flex:none; max-width:90cqi }
  .group-row + .group-row { margin-top:0 }
  .group-row.before { box-shadow:inset 2px 0 var(--theme-link) }
  .group-row.after { box-shadow:inset -2px 0 var(--theme-link) }
  .menu-settings-footer,.menu-settings-toolbar,.heading,.home,.page-row { padding-inline:12px; gap:8px }
  .menu-settings-footer > span:not(:empty) { order:-1; flex-basis:100% }
  .menu-settings-footer > span:empty { display:none }
  .menu-settings-footer .button { padding-inline:8px }
  .heading:has(.entry-name input) .arrows,.page-row:has(.entry-name input) .arrows { display:none }
  .reset { gap:4px }
}
@container (max-width:360px) {
  .menu-settings-footer,.menu-settings-toolbar,.heading,.home,.page-row { padding-inline:8px; gap:4px }
  .reset svg { display:none }
  .arrows button { width:32px }
  .menu-grip { width:24px }
}
</style>
