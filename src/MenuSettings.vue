<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import { computed, ref, shallowRef } from 'vue'
import { Search } from 'lucide-vue-next'
import { hiddenMenuRoutes, saveMenuVisibility } from './menuPreferences'
import type { PageRoute } from './navigation'
import { canOpen } from './permissions'
import { menuEntries, menuHome, menuTemplates } from './platformMenu'

const term = ref('')
const feedback = ref('')
const edits = shallowRef(new Map<PageRoute, boolean>())
const sections = computed(() => [{ label: '首页', links: [menuHome] }, ...menuEntries]
  .map(group => ({ label: group.label, links: group.links.filter(link => canOpen(link.route)) }))
  .filter(group => group.links.length))
const routes = computed(() => sections.value.flatMap(group => group.links.map(link => link.route)))
const shown = computed(() => routes.value.filter(selected).length)
const changed = computed(() => routes.value.some(route => selected(route) === hiddenMenuRoutes.value.has(route)))
const visible = computed(() => {
  const needle = term.value.trim().toLocaleLowerCase('zh-CN')
  return sections.value.map(group => ({ ...group, links: group.links.filter(link =>
    `${group.label} ${link.label} ${link.route}`.toLocaleLowerCase('zh-CN').includes(needle)) })).filter(group => group.links.length)
})
const presetLabels: Partial<Record<string, string>> = { complete: '全部', distribution: '配电', renewable: '光储' }
const presets = menuTemplates.flatMap(template => {
  const label = presetLabels[template.id]
  return label ? [{ ...template, label }] : []
})

function selected(route: PageRoute) {
  return edits.value.get(route) ?? !hiddenMenuRoutes.value.has(route)
}

function setVisible(route: PageRoute, visible: boolean) {
  const updated = new Map(edits.value)
  if (visible === !hiddenMenuRoutes.value.has(route)) updated.delete(route)
  else updated.set(route, visible)
  edits.value = updated
  feedback.value = ''
}

function selectPreset(included: ReadonlySet<PageRoute>) {
  const updated = new Map<PageRoute, boolean>()
  for (const route of routes.value) {
    const visible = included.has(route)
    if (visible !== !hiddenMenuRoutes.value.has(route)) updated.set(route, visible)
  }
  edits.value = updated
  feedback.value = ''
}

function discard() {
  edits.value = new Map()
  feedback.value = ''
}

function apply() {
  const hidden = new Set(hiddenMenuRoutes.value)
  for (const route of routes.value) {
    if (selected(route)) hidden.delete(route)
    else hidden.add(route)
  }
  const saved = saveMenuVisibility(hidden)
  edits.value = new Map()
  feedback.value = saved ? '菜单设置已保存。' : '已调整当前标签页，浏览器未能保存。'
}
</script>

<template>
  <section class="business-surface menu-settings" aria-label="左栏菜单">
    <div v-if="routes.length" class="menu-settings-toolbar">
      <div class="menu-settings-presets">
        <div class="business-segments" role="group" aria-label="菜单预设">
          <button v-for="preset in presets" :key="preset.id" type="button"
            :aria-pressed="routes.every(route => preset.routes.has(route) === selected(route))" @click="selectPreset(preset.routes)">{{ preset.label }}</button>
        </div>
        <span>显示 {{ shown }} / {{ routes.length }} 个入口</span>
      </div>
      <label class="menu-settings-search"><Search :size="16" aria-hidden="true" />
        <input v-model="term" type="search" aria-label="搜索菜单" placeholder="搜索页面或分组" />
      </label>
    </div>
    <div v-if="visible.length" class="menu-settings-options">
      <fieldset v-for="group in visible" :key="group.label">
        <legend><SearchHit :text="group.label" :query="term" /></legend>
        <div>
          <label v-for="link in group.links" :key="link.route">
            <input type="checkbox" :checked="selected(link.route)" @change="setVisible(link.route, ($event.target as HTMLInputElement).checked)" />
            <span><SearchHit :text="link.label" :query="term" /></span>
          </label>
        </div>
      </fieldset>
    </div>
    <p v-else class="menu-settings-empty" role="status">{{ routes.length ? '未找到符合条件的入口。' : '当前没有可调整的菜单入口。' }}</p>
    <footer v-if="routes.length" class="menu-settings-footer">
      <span role="status">{{ feedback || (changed ? '有未应用的更改。' : '') }}</span>
      <div>
        <button type="button" class="button outline" :disabled="!changed" @click="discard">撤销更改</button>
        <button type="button" class="button primary" @click="apply">应用菜单</button>
      </div>
    </footer>
  </section>
</template>

<style scoped>
.menu-settings { display: grid; gap: 16px; min-width: 0; padding: 16px; }
.menu-settings-toolbar, .menu-settings-presets, .menu-settings-footer { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 16px; }
.menu-settings-presets span, .menu-settings-footer > span, .menu-settings-empty { color: var(--theme-text-muted); font-size: 13px; }
.menu-settings-presets span { font-variant-numeric: tabular-nums; }
.menu-settings-search {
  display: flex;
  flex: 0 1 250px;
  align-items: center;
  gap: 8px;
  padding-inline: 8px;
  border: 1px solid var(--theme-input-border);
  border-radius: var(--shape-component-radius);
  color: var(--theme-text-muted);
  background: var(--theme-surface-muted);
}
.menu-settings-search:focus-within { outline: 2px solid var(--theme-focus); outline-offset: 1px; }
.menu-settings-search svg { flex: none; }
.menu-settings-search input { min-width: 0; width: 100%; min-height: 36px; padding: 0; border: 0; outline: 0; background: transparent; color: var(--theme-text); }
.menu-settings-search input:focus-visible { outline: none; }
.menu-settings-presets .business-segments, .menu-settings-presets .business-segments button { border-radius: var(--shape-component-radius); }
.menu-settings-options { display: grid; gap: 8px; }
.menu-settings-options fieldset { min-width: 0; margin: 0; padding: 4px 0 0; border: 0; border-block-start: 1px solid var(--theme-panel-border, var(--theme-border)); }
.menu-settings-options legend { float: inline-start; padding: 8px 0 0; color: var(--theme-text); font-size: 14px; font-weight: 650; }
.menu-settings-options fieldset > div { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); column-gap: 8px; margin-inline-start: 108px; }
.menu-settings-options label { display: flex; align-items: center; gap: 8px; min-height: 34px; padding-inline: 4px; cursor: pointer; }
.menu-settings-options label:hover { background: var(--theme-surface-muted); }
.menu-settings-options input { width: 16px; height: 16px; margin: 0; accent-color: var(--theme-accent); flex: none; cursor: pointer; }
.menu-settings-options label span { overflow-wrap: anywhere; }
.menu-settings-empty { margin: 8px 0; }
.menu-settings-footer {
  position: sticky;
  z-index: 1;
  inset-block-end: 0;
  margin: 0 -16px -16px;
  padding: 8px 16px;
  border-block-start: 1px solid var(--theme-panel-border, var(--theme-border));
  background: var(--theme-surface);
}
.menu-settings-footer > div { display: flex; gap: 8px; margin-inline-start: auto; }
@media (max-width: 1060px) {
  .menu-settings-options fieldset > div { grid-template-columns: repeat(3, minmax(0, 1fr)); margin-inline-start: 88px; }
}
@media (max-width: 720px) {
  .menu-settings-options { gap: 16px; }
  .menu-settings-options fieldset { padding: 4px 0 0; border-block-start: 0; }
  .menu-settings-options legend { float: none; padding: 0; }
  .menu-settings-options fieldset > div { grid-template-columns: repeat(2, minmax(0, 1fr)); margin-inline-start: 0; border-block-start: 1px solid var(--theme-panel-border, var(--theme-border)); }
  .menu-settings-options label { min-height: 42px; }
}
@media (max-width: 480px) {
  .menu-settings { padding-inline: 12px; }
  .menu-settings-search { flex: 1 0 100%; }
  .menu-settings-footer { margin-inline: -12px; padding-inline: 12px; }
}
</style>
