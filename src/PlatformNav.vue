<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import { computed, nextTick, ref, watch } from 'vue'
import { ChevronRight, Boxes, LayoutDashboard, LockKeyhole, Search, X, Settings } from 'lucide-vue-next'
import { followLink, isPlainClick, readNavPreference, routeHref, saveNavPreference, type PageRoute, type Route } from './navigation'
import { canOpen } from './permissions'
import { platformRouteRestriction } from './platformAuthorization'
import { isEnterpriseHome, menuEntries, type MenuEntry } from './platformMenu'
import { menuMatches, useMenuTerms } from './menuSearch'
import { displayMenuGroups, displayMenuHome as menuHome, menuVisible } from './menuPreferences'

const props = defineProps<{ route: Route; currentHref: string; inert?: boolean }>()
const emit = defineEmits<{ navigate: [] }>()
const allGroups = computed(() => displayMenuGroups.value.map(group => ({ ...group, links: group.links.filter(link => canOpen(link.route) && menuVisible(link.route)).map(link => ({
  ...link, restriction: platformRouteRestriction(link.route),
})) })).filter(group => group.links.length))
const scrollbox = ref<HTMLDivElement>()
const searchInput = ref<HTMLInputElement>()
const query = ref('')
const needle = computed(() => query.value.trim().toLowerCase())
const termsFor = useMenuTerms()
const matches = computed(() => menuMatches(needle.value, termsFor))
function clearSearch() {
  query.value = ''
  searchInput.value?.focus({ preventScroll: true })
}
function onSearchEscape(event: KeyboardEvent) {
  if (!query.value) return
  event.stopPropagation()
  clearSearch()
}
function matchesLink(item: MenuEntry & { originalLabel: string }, group?: { label: string; originalLabel: string }) {
  return !needle.value || termsFor(group?.label ?? '', group?.originalLabel ?? '', item.label, item.originalLabel, item.route).toLowerCase().includes(needle.value)
}
const showHome = computed(() => canOpen(menuHome.value.route) && menuVisible(menuHome.value.route) && matchesLink(menuHome.value))
const groups = computed(() => !needle.value ? allGroups.value : allGroups.value.map(group => ({
  ...group, links: group.links.filter(item => matchesLink(item, group)),
})).filter(group => group.links.length))
// The existing collapse preference uses catalog labels. Keep those independent of user names.
const preferencesKey = isEnterpriseHome ? 'huineng.enterpriseGroups' : 'huineng.navGroups'
const initial = isEnterpriseHome ? menuEntries.map(g => g.label).join('|') : ''
const preferredCollapsed = new Set((readNavPreference(preferencesKey) ?? initial).split('|').filter(Boolean))
const collapsed = ref(new Set(preferredCollapsed))
const animateGroups = ref(false)
function isCollapsed(label: string) {
  return !needle.value && collapsed.value.has(label)
}
const activeGroup = computed(() => groups.value.find(group => group.links.some(selected))?.id)

function toggle(label: string) {
  animateGroups.value = true
  const expand = collapsed.value.has(label)
  for (const labels of [collapsed.value, preferredCollapsed]) {
    if (expand) labels.delete(label)
    else labels.add(label)
  }
  saveNavPreference(preferencesKey, [...preferredCollapsed].join('|'))
}

function selected(entry: MenuEntry) {
  return entry.route === props.route || Boolean(entry.related?.includes(props.route))
}

function linkHref(route: PageRoute) {
  return routeHref(route, route === 'screen' && props.currentHref !== '#/overview' && props.route !== 'not-found' ? { from: props.currentHref } : undefined)
}

let selectingResult = false
function choose(event: MouseEvent, route?: PageRoute) {
  if (!isPlainClick(event)) return
  const href = (event.currentTarget as HTMLAnchorElement).hash
  selectingResult = !!needle.value
  query.value = ''
  followLink(event, href, route === 'screen' ? { returnTo: props.currentHref } : undefined)
  emit('navigate')
}

function revealSelected(box: HTMLElement) {
  const current = box.querySelector<HTMLElement>('[aria-current]')
  const target = current?.closest('[inert]') ? box.querySelector<HTMLElement>('.nav-group-toggle.has-current') : current
  if (!target) return
  const container = box.getBoundingClientRect()
  const bounds = target.getBoundingClientRect()
  if (bounds.bottom > container.bottom + 1) box.scrollTop += bounds.bottom - container.bottom
  else if (bounds.top < container.top - 1) box.scrollTop -= container.top - bounds.top
}

let unfilteredTop = 0
let pendingReveal = false
watch([() => props.route, needle, () => props.inert], async ([route, filter, hidden], [previousRoute, previousFilter]) => {
  const navigate = route !== previousRoute || selectingResult
  selectingResult = false
  // A filtered tree or a deep link needs its final height before measuring the row.
  if (navigate || filter !== previousFilter) animateGroups.value = false
  if (filter && !previousFilter) unfilteredTop = scrollbox.value?.scrollTop ?? 0
  if (navigate) {
    const current = allGroups.value.find(group => group.links.some(selected))
    // The router uses overview provisionally until the user's start page is known.
    if (current && isEnterpriseHome && window.location.hash && window.location.hash !== '#/') collapsed.value.delete(current.originalLabel)
    pendingReveal = true
    if (filter) query.value = ''
  }
  await nextTick()
  const box = scrollbox.value
  if (!box) return
  if (filter !== previousFilter) box.scrollTop = filter ? 0 : unfilteredTop
  if (pendingReveal && !hidden && !filter) {
    pendingReveal = false
    revealSelected(box)
  }
}, { immediate: true })
</script>

<template>
  <nav id="platform-sidebar" class="platform-nav" aria-label="业务导航" :inert="inert" @keydown.esc="onSearchEscape">
    <div v-if="isEnterpriseHome" class="nav-lookup">
      <Search :size="15" aria-hidden="true"/><input ref="searchInput" v-model="query" aria-label="搜索菜单" placeholder="搜索菜单" />
      <button v-if="query" type="button" aria-label="清空搜索" @click="clearSearch"><X :size="15"/></button>
    </div>
    <div ref="scrollbox" class="nav-scroll" :class="{ 'animate-groups': animateGroups }">
      <a v-if="showHome" :href="routeHref(menuHome.route)" class="nav-home" :title="menuHome.label" :aria-current="route === menuHome.route ? 'page' : undefined" @click="choose($event, menuHome.route)">
        <component :is="isEnterpriseHome ? LayoutDashboard : Boxes" :size="20" aria-hidden="true" /><span>{{ menuHome.label }}</span>
      </a>
      <div v-if="matches.length" class="nav-group">
        <div class="nav-group-links nav-matches"><a v-for="item in matches" :key="item.href" :href="item.href" @click="choose"><span><SearchHit :text="item.label" :query="query" /></span></a></div>
      </div>
      <p v-if="needle && !matches.length && !groups.length && !showHome" class="nav-empty">没有匹配的菜单</p>
      <div v-for="group in groups" :key="group.id" class="nav-group">
        <button type="button" class="nav-group-toggle" :title="group.label" :class="{ 'has-current': activeGroup === group.id }" :aria-expanded="!isCollapsed(group.originalLabel)" :disabled="!!needle" :aria-controls="'platform-group-' + group.id" @click="toggle(group.originalLabel)">
          <component :is="group.icon" :size="20" aria-hidden="true" /><span>{{ group.label }}</span><ChevronRight :size="16" class="nav-chevron" aria-hidden="true" />
        </button>
        <div :id="'platform-group-' + group.id" class="nav-group-body" :inert="isCollapsed(group.originalLabel)">
          <div class="nav-group-links">
            <a v-for="link in group.links" :key="link.route" :href="linkHref(link.route)" :aria-current="selected(link) ? (route === link.route ? 'page' : 'location') : undefined"
              :title="link.restriction?.reason || link.label" @click="choose($event, link.route)"><span>{{ link.label }}</span><LockKeyhole v-if="link.restriction?.reason" :size="14" class="nav-feature-lock" aria-hidden="true" /></a>
          </div>
        </div>
      </div>
    </div>
    <div class="nav-appearance">
      <a href="#/settings" class="nav-settings" :aria-current="route === 'settings' || route === 'notifications' || route === 'account' ? 'page' : undefined"
        @click="choose"><Settings :size="20" aria-hidden="true" />设置<ChevronRight :size="16" class="nav-chevron" aria-hidden="true" /></a>
    </div>
  </nav>
</template>

<style scoped>
.platform-nav {
  --nav-link-height: 38px;
  --nav-row-padding: 16px;
  --nav-icon-gap: 12px;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  font-size: 14px;
  color: var(--theme-nav-text);
  background: var(--theme-nav-bg);
  border-inline-end: 1px solid var(--theme-nav-border);
}
.nav-lookup { display:flex;align-items:center;gap:8px;color:var(--theme-nav-muted);margin:12px 16px 0;padding:0 10px;border:1px solid var(--theme-nav-divider);border-radius:var(--shape-component-radius, 4px);background:var(--theme-nav-surface) }
.nav-lookup:focus-within { border-color:var(--theme-nav-accent) }
.nav-lookup input { min-width:0;flex:1;color:var(--theme-nav-heading);outline:none;border:0;background:none;font:inherit;font-size:14px;height:34px;padding:0 }
.nav-lookup input::placeholder, .nav-empty { color:var(--theme-nav-muted) }
.nav-lookup button { border:none;display:flex;background:none;color:inherit;padding:4px }
.nav-empty { padding:12px }
.nav-scroll {
  flex: 1;
  min-height: 0;
  padding: 12px 8px 16px 12px;
  overflow: hidden auto;
  overflow-anchor: none;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  scrollbar-width: thin;
  scrollbar-color: var(--theme-scrollbar) transparent;
}
.nav-appearance {
  padding: 8px 8px 8px 12px;
  border-block-start: 1px solid var(--theme-nav-border);
  overflow: hidden;
  scrollbar-gutter: stable;
  scrollbar-width: thin;
  flex: none;
}
:root:is([data-shape="flat"], [data-ui="industrial"]) .nav-appearance { padding-inline: 0; }
:root:is([data-shape="glass"], [data-shape="glass-v2"], [data-shape="glass-v3"]) .nav-appearance { padding-inline: 8px; }
.nav-home, .nav-group-toggle, .nav-group-links a, .nav-settings {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--nav-icon-gap);
  width: 100%;
  padding: 0 var(--nav-row-padding);
  border: 0;
  border-radius: var(--shape-component-radius, 8px);
  background: transparent;
  color: inherit;
  line-height: 1.3;
  text-align: start;
  white-space: nowrap;
}
.nav-settings { min-height: 40px; color: var(--theme-nav-heading); font-weight: 650; }
.nav-settings:hover { background: var(--theme-nav-surface); }
.nav-settings[aria-current] { color: var(--theme-nav-active); background: var(--theme-nav-active-bg); }
.nav-settings:focus-visible { outline-color: var(--theme-nav-focus); outline-offset: -2px; }
.nav-home, .nav-group-toggle { min-height: 44px; color: var(--theme-nav-heading); font-size: 16px; font-weight: 640; }
.nav-scroll :is(a, button) > span { overflow: hidden; text-overflow: ellipsis; }
.nav-scroll svg { flex: none; }
.nav-group-toggle:active { scale: none; }
.nav-group { margin-top: 8px; }
.nav-group + .nav-group { padding-top: 8px; border-top: 1px solid var(--theme-nav-divider); }
.nav-chevron { margin-inline-start: auto; color: var(--theme-nav-muted); }
.nav-feature-lock { margin-inline-start: auto; color: var(--theme-nav-muted); }
.nav-group-toggle[aria-expanded="true"] .nav-chevron { transform: rotate(90deg); }
.nav-group-body { display: grid; grid-template-rows: minmax(0, 1fr); }
.nav-group-body[inert] { grid-template-rows: minmax(0, 0fr); visibility: hidden; }
.nav-scroll:not(.animate-groups) :is(.nav-group-body, .nav-group-links, .nav-chevron) { transition: none; }
.nav-group-links { min-height: 0; overflow: clip; }
.nav-group-links a {
  min-height: var(--nav-link-height);
  padding-inline-start: calc(var(--nav-row-padding) + 20px + var(--nav-icon-gap));
  font-size: 14px;
  font-weight: 500;
}
.nav-home:hover, .nav-group-toggle:hover, .nav-group-links a:hover { color: var(--theme-nav-heading); background: var(--theme-nav-surface); }
.nav-group-toggle.has-current > svg:first-child, .nav-group-toggle.has-current[aria-expanded="false"] { color: var(--theme-nav-accent); }
.nav-home[aria-current], .nav-group-links a[aria-current] { color: var(--theme-nav-active); background: var(--theme-nav-active-bg); font-weight: 650; }
.nav-home::before, .nav-group-links a::before {
  position: absolute;
  inset-block: 0;
  inset-inline-start: 0;
  width: 3px;
  border-radius: var(--shape-component-radius, 2px) 0 0 var(--shape-component-radius, 2px);
  background: var(--theme-nav-accent);
  opacity: 0;
  content: '';
}
.nav-home[aria-current]::before, .nav-group-links a[aria-current]::before { opacity: 1; }
.nav-home:focus-visible, .nav-group-toggle:focus-visible, .nav-group-links a:focus-visible { outline-color: var(--theme-nav-focus); outline-offset: -2px; }
.nav-scroll svg { stroke-width: 1.7; }
.nav-home svg, .nav-group-toggle > svg:first-child { color: var(--theme-nav-muted); }
.nav-home[aria-current] svg { color: var(--theme-nav-accent); }
.nav-group-links.nav-matches a { padding-inline:16px;color:var(--theme-nav-heading) }
@media screen and (prefers-reduced-motion: no-preference) {
  .nav-lookup { transition: border-color var(--motion-fast) ease-out; }
  .nav-home svg, .nav-group-toggle > svg:first-child { transition: color var(--motion-fast) ease-out; }
}
.navigation-drawer { --nav-link-height: 44px; }
.navigation-drawer .nav-lookup input { height: 42px; font-size: 16px; }
.navigation-drawer .nav-lookup button { padding: 12px; margin-inline-end: -8px; }
.navigation-drawer .nav-settings { min-height: 44px; }
.navigation-drawer .nav-appearance { padding-bottom: max(8px, env(safe-area-inset-bottom)); }
</style>
