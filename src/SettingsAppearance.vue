<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { Check, Monitor, Moon, Sun } from 'lucide-vue-next'
import { appearance, palettes, type Appearance, type GlassWallpaperShape } from './appearance'
import { glassWallpapers } from './glassV2Wallpaper'
import { defaultStart, preferredStartRoute, saveStartRoute, savedStartRouteUnavailable, startupOptions } from './startupPreference'

const preference = ref(appearance.read())
const industrialPreview = ref(appearance.isIndustrialPreview())
const feedback = ref('')
const wallpaperField = ref<HTMLInputElement>()
const shapes = [
  { value: 'electric-v1', label: '电气V1' },
  { value: 'electric-v2', label: '电气 V2' },
  { value: 'clarity', label: '澄境' },
  { value: 'industrial', label: '工业风' },
  { value: 'flat', label: '无框直角' },
  { value: 'square', label: '直角' },
  { value: 'round', label: '圆角' },
  { value: 'glass', label: '毛玻璃' },
  { value: 'glass-v2', label: '毛玻璃 V2' },
  { value: 'glass-v3', label: '毛玻璃 V3' },
] as const
const customPalette = computed(() => !['industrial', 'electric-v1', 'electric-v2', 'clarity'].includes(preference.value.shape))
const frostLevels = [
  { value: 'low', label: '低' }, { value: 'balanced', label: '中' }, { value: 'high', label: '高' },
] as const
const opacityLevels = [
  { value: 'clear', label: '清透' }, { value: 'balanced', label: '均衡' }, { value: 'solid', label: '近实底' },
] as const
const cornerOptions = [
  { value: 'round', label: '圆角' }, { value: 'square', label: '直角' },
] as const
const backgrounds = [
  { value: 'wind', label: '风场' }, { value: 'plain', label: '素色' }, { value: 'local', label: '本机图片' },
] as const
const materials = {
  glass: { label: '毛玻璃材质', frost: 'glassFrost', opacity: 'glassOpacity' },
  'glass-v2': { label: '毛玻璃 V2 材质', frost: 'glassV2Frost', opacity: 'glassV2Opacity' },
  'glass-v3': { label: '毛玻璃 V3 材质', frost: 'glassV3Frost', opacity: 'glassV3Opacity' },
} as const
const backgroundKeys = { 'glass-v2': 'glassV2Background', 'glass-v3': 'glassV3Background' } as const
const wallpaperShape = computed(() => {
  const { shape } = preference.value
  return shape === 'glass-v2' || shape === 'glass-v3' ? shape : undefined
})
const glassV3 = computed(() => wallpaperShape.value === 'glass-v3')
const material = computed(() => {
  if (wallpaperShape.value) return materials[wallpaperShape.value]
  if (preference.value.shape === 'glass') return materials.glass
})
const wallpaper = computed(() => wallpaperShape.value && glassWallpapers[wallpaperShape.value].state)
const modes = [
  { value: 'dark', label: '深色', icon: Moon },
  { value: 'light', label: '浅色', icon: Sun },
  { value: 'system', label: '跟随系统', icon: Monitor },
] as const
const storageWarning = '已在当前标签页应用，浏览器未能保存。'

function sync() {
  preference.value = appearance.read()
  industrialPreview.value = appearance.isIndustrialPreview()
}

function applyIndustrial() {
  const saved = appearance.applyIndustrial()
  sync()
  feedback.value = saved ? '已保存工业风。' : storageWarning
}

function exitPreview() {
  const url = new URL(window.location.href)
  url.searchParams.delete('ui')
  window.location.assign(url.href)
}

function update(changes: Partial<Appearance>) {
  feedback.value = appearance.write(changes) || industrialPreview.value ? '' : storageWarning
}

function reset() {
  feedback.value = appearance.reset() ? '已恢复默认外观。' : storageWarning
}

function resetGlass() {
  const selected = material.value
  if (!selected) return
  const defaults: Partial<Appearance> = { [selected.frost]: 'balanced', [selected.opacity]: 'balanced' }
  if (glassV3.value) defaults.glassV3Corners = 'round'
  const saved = appearance.write(defaults)
  feedback.value = saved ? '已恢复默认玻璃材质。' : storageWarning
}

function chooseBackground(shape: GlassWallpaperShape, value: Appearance['glassV2Background']) {
  if (value === 'local' && !glassWallpapers[shape].state.hasSaved) wallpaperField.value?.click()
  else update({ [backgroundKeys[shape]]: value })
}

async function chooseWallpaper(shape: GlassWallpaperShape, event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file && await glassWallpapers[shape].save(file)) update({ [backgroundKeys[shape]]: 'local' })
}

async function clearWallpaper(shape: GlassWallpaperShape) {
  const key = backgroundKeys[shape]
  if (await glassWallpapers[shape].clear() && appearance.read()[key] === 'local') update({ [key]: 'wind' })
}

function chooseStartup(event: Event) {
  const value = (event.target as HTMLSelectElement).value
  feedback.value = saveStartRoute(value) ? '启动首页已保存。' : storageWarning
}

onMounted(() => window.addEventListener('huineng-appearance', sync))
onUnmounted(() => window.removeEventListener('huineng-appearance', sync))
</script>

<template>
  <div class="settings-appearance">
    <section class="business-surface settings-appearance-surface" aria-label="显示外观">
      <div class="appearance-visuals">
        <div v-if="industrialPreview" class="industrial-preview">
          <strong>工业风预览</strong>
          <span>预览期间对显示模式和动效的调整不会保存。</span>
          <div class="industrial-preview-actions">
            <button type="button" class="button primary" @click="applyIndustrial">使用工业风</button>
            <button type="button" class="button outline" @click="exitPreview">退出预览</button>
          </div>
        </div>
        <fieldset v-else>
          <legend>界面风格</legend>
          <div class="appearance-options appearance-shapes">
            <label v-for="shape in shapes" :key="shape.value" :class="'shape-' + shape.value">
              <input type="radio" name="appearance-shape" :value="shape.value" :checked="preference.shape === shape.value"
                @change="update({ shape: shape.value })" />
              <span class="appearance-choice">
                <span v-if="shape.value === 'glass'" class="glass-shape-preview" aria-hidden="true"
                  :data-frost="preference.glassFrost" :data-opacity="preference.glassOpacity">
                  <span class="glass-preview-window"><b /><span /><span /><span /></span>
                </span>
                <span v-else-if="shape.value === 'glass-v2' || shape.value === 'glass-v3'" class="glass-v2-shape-preview" aria-hidden="true"
                  :data-frost="shape.value === 'glass-v3' ? preference.glassV3Frost : preference.glassV2Frost"
                  :data-opacity="shape.value === 'glass-v3' ? preference.glassV3Opacity : preference.glassV2Opacity"
                  :data-corners="shape.value === 'glass-v3' ? preference.glassV3Corners : undefined">
                  <span class="glass-v2-preview-rail"><b /><b /><b /></span>
                  <span class="glass-v2-preview-panel"><b /><i /><i /></span>
                </span>
                <span v-else-if="shape.value === 'electric-v1'" class="electric-preview" aria-hidden="true">
                  <span class="electric-preview-header" />
                  <span class="electric-preview-rail"><i /><i /><i /></span>
                </span>
                <svg v-else-if="shape.value === 'electric-v2'" class="instrument-preview" viewBox="0 0 168 68"
                  preserveAspectRatio="none" aria-hidden="true" focusable="false">
                  <path fill="var(--mini-panel)" d="M0 0H168V11H0ZM0 12H27V68H0Z" />
                  <path stroke="var(--mini-accent)" stroke-width="2" d="M5 6H21M36 6H47M53 6H64M70 6H81M0 24H22" />
                  <path stroke="var(--mini-ink)" stroke-width="2" d="M6 17H22M6 31H22M6 38H22M6 45H18M6 52H22" />
                  <path fill="var(--mini-panel)" stroke="var(--mini-edge)" d="M32 17H115V62H32ZM120 17H163V62H120Z" />
                  <path stroke="var(--mini-edge)" d="M32 29H115M32 40H115M32 51H115M53 29V61M74 29V61M95 29V61M120 29H163" />
                  <path stroke="var(--mini-accent)" stroke-width="2" d="M36 23H56M124 23H144" />
                  <path class="sample-trace" fill="none" stroke="var(--mini-accent)" stroke-width="1.8" stroke-linejoin="round"
                    d="M36 51L46 45 54 49 68 36 76 40 82 38 90 46 95 43 99 46 105 38 111 36" />
                  <path stroke="var(--mini-accent)" stroke-width="4" d="M127 56V47M134 56V40M141 56V45M148 56V35M155 56V42" />
                </svg>
                <svg v-else-if="shape.value === 'clarity'" class="clarity-preview" viewBox="0 0 168 68"
                  preserveAspectRatio="none" aria-hidden="true" focusable="false">
                  <g fill="var(--mini-panel)">
                    <rect x="4" y="4" width="29" height="60" rx="5" />
                    <rect x="38" y="15" width="76" height="49" rx="6" />
                    <rect x="119" y="15" width="45" height="49" rx="6" />
                  </g>
                  <g fill="var(--mini-accent)">
                    <circle cx="12" cy="12" r="3.5" />
                    <rect x="7" y="20" width="23" height="7" rx="3.5" />
                    <path opacity=".16" d="M44 48C52 50 57 35 65 43S75 49 83 40 96 46 108 33V57H44Z" />
                  </g>
                  <path stroke="var(--mini-ink)" stroke-width="2.5" stroke-linecap="round" d="M11 34H26M11 42H26M11 50H22M40 8H64M46 23H64M126 23H141" />
                  <path class="sample-trace" fill="none" stroke="var(--mini-accent)" stroke-width="2"
                    d="M44 48C52 50 57 35 65 43S75 49 83 40 96 46 108 33" />
                  <circle cx="141" cy="43" r="12" stroke="var(--mini-accent)" fill="none" stroke-width="5" />
                  <circle cx="141" cy="43" r="12" stroke="#22c6a1" stroke-dasharray="29 47" fill="none" stroke-width="5" />
                </svg>
                <span v-else class="shape-preview" aria-hidden="true">
                  <span class="shape-preview-header" />
                  <span class="shape-preview-sidebar" />
                  <span class="shape-preview-panels"><i /><i /><i /></span>
                </span>
                <span class="choice-label">{{ shape.label }}<Check :size="14" aria-hidden="true" /></span>
              </span>
            </label>
          </div>
        </fieldset>
        <fieldset class="appearance-display">
          <legend>显示模式</legend>
          <div class="appearance-options appearance-modes">
            <label v-for="mode in modes" :key="mode.value" :class="'mode-' + mode.value">
              <input type="radio" name="appearance-mode" :value="mode.value" :checked="preference.mode === mode.value"
                @change="update({ mode: mode.value })" />
              <span class="appearance-choice">
                <span class="mode-preview" aria-hidden="true"><component :is="mode.icon" :size="19" :stroke-width="1.6" /></span>
                <span class="choice-label">{{ mode.label }}<Check :size="14" aria-hidden="true" /></span>
              </span>
            </label>
          </div>
        </fieldset>
        <fieldset v-if="material && !industrialPreview" class="appearance-glass">
          <legend>{{ material.label }}</legend>
          <div class="glass-tuning" :class="{ 'glass-v3-tuning': glassV3 }">
            <div class="glass-tuning-item">
              <span>模糊强度</span>
              <div class="business-segments glass-tuning-options" role="group" aria-label="模糊强度">
                <button v-for="level in frostLevels" :key="level.value" type="button"
                  :aria-pressed="preference[material.frost] === level.value"
                  @click="update({ [material.frost]: level.value })">{{ level.label }}</button>
              </div>
            </div>
            <div class="glass-tuning-item">
              <span>底色不透明度</span>
              <div class="business-segments glass-tuning-options" role="group" aria-label="底色不透明度">
                <button v-for="level in opacityLevels" :key="level.value" type="button"
                  :aria-pressed="preference[material.opacity] === level.value"
                  @click="update({ [material.opacity]: level.value })">{{ level.label }}</button>
              </div>
            </div>
            <div v-if="glassV3" class="glass-tuning-item">
              <span>边角</span>
              <div class="business-segments glass-tuning-options glass-corner-options" role="group" aria-label="边角">
                <button v-for="option in cornerOptions" :key="option.value" type="button"
                  :aria-pressed="preference.glassV3Corners === option.value"
                  @click="update({ glassV3Corners: option.value })">{{ option.label }}</button>
              </div>
            </div>
            <button type="button" class="button outline glass-tuning-reset"
              :disabled="preference[material.frost] === 'balanced' && preference[material.opacity] === 'balanced' &&
                (!glassV3 || preference.glassV3Corners === 'round')"
              @click="resetGlass">恢复材质默认</button>
          </div>
          <div v-if="wallpaperShape && wallpaper" class="glass-local-background" :key="wallpaperShape">
            <div>
              <span>背景来源</span>
              <div class="business-segments glass-tuning-options" role="group" aria-label="背景来源">
                <button v-for="background in backgrounds" :key="background.value" type="button"
                  :aria-pressed="preference[backgroundKeys[wallpaperShape]] === background.value" :disabled="wallpaper.pending"
                  @click="chooseBackground(wallpaperShape, background.value)">{{ background.label }}</button>
              </div>
            </div>
            <div class="glass-background-actions">
              <input ref="wallpaperField" type="file" accept="image/jpeg,image/png,image/webp" hidden
                @change="chooseWallpaper(wallpaperShape, $event)" />
              <button type="button" class="button outline" :disabled="wallpaper.pending" @click="wallpaperField?.click()">选择图片</button>
              <button type="button" class="button outline" :disabled="wallpaper.pending || !wallpaper.hasSaved"
                @click="clearWallpaper(wallpaperShape)">清除本机图片</button>
              <small>仅本机保存</small>
            </div>
            <p class="glass-background-status" role="status">{{ wallpaper.pending ? '正在处理本机图片…' : wallpaper.message }}</p>
          </div>
        </fieldset>
        <fieldset v-if="!industrialPreview && customPalette" class="appearance-colors">
          <legend>主题色</legend>
          <div class="appearance-options appearance-palettes">
            <label v-for="palette in palettes" :key="palette.value">
              <input type="radio" name="appearance-accent" :value="palette.value" :checked="preference.accent === palette.value"
                @change="update({ accent: palette.value })" />
              <span class="appearance-choice"><i :style="{ background: palette.swatch }" aria-hidden="true" />{{ palette.label }}
                <Check :size="14" aria-hidden="true" />
              </span>
            </label>
          </div>
        </fieldset>
      </div>
      <div v-if="!industrialPreview" class="appearance-reset">
        <button type="button" class="button outline" @click="reset">恢复默认外观</button>
      </div>
    </section>
    <section class="business-surface settings-appearance-surface appearance-behavior" aria-label="使用习惯">
      <div class="appearance-setting">
        <span>动效</span>
        <div class="business-segments appearance-motion" role="group" aria-label="动效">
          <button type="button" :aria-pressed="preference.motion === 'system'" @click="update({ motion: 'system' })">跟随系统</button>
          <button type="button" :aria-pressed="preference.motion === 'reduce'" @click="update({ motion: 'reduce' })">减少动效</button>
        </div>
      </div>
      <label class="appearance-setting">
        <span>启动首页</span>
        <select aria-label="启动首页" data-select-search-label="搜索启动页面"
          :value="preferredStartRoute ?? (savedStartRouteUnavailable ? 'unavailable' : '')" @change="chooseStartup">
          <option value="">默认页面{{ defaultStart ? ' · ' + defaultStart.label : '' }}</option>
          <option v-if="savedStartRouteUnavailable" value="unavailable" disabled>已保存页面暂不可用</option>
          <optgroup v-for="group in startupOptions" :key="group.id" :label="group.label">
            <option v-for="link in group.links" :key="link.route" :value="link.route">{{ link.label }}</option>
          </optgroup>
        </select>
      </label>
    </section>
    <p class="appearance-feedback" role="status">{{ feedback }}</p>
  </div>
</template>

<style scoped>
.industrial-preview { display: grid; align-content: start; justify-items: start; gap: 8px; }
.industrial-preview span { color: var(--theme-text-muted); }
.industrial-preview-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.settings-appearance { container: appearance-options / inline-size; display: grid; gap: 16px; min-width: 0; }
.settings-appearance-surface { min-width: 0; padding: 16px; }
.appearance-visuals { display: grid; grid-template-columns: minmax(0, 4fr) minmax(194px, 1fr); gap: 20px; }
.appearance-visuals fieldset { min-inline-size: 0; margin: 0; padding: 0; border: 0; }
.appearance-visuals legend, .appearance-setting > span { color: var(--theme-text); font-size: 14px; font-weight: 650; }
.appearance-visuals legend { margin-bottom: 8px; padding: 0; }
.appearance-colors, .appearance-glass { grid-column: 1 / -1; }
.appearance-glass { container: glass-material / inline-size; }
.appearance-options { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.appearance-shapes { --sample-height: clamp(58px, 6cqw, 84px); grid-template-columns: repeat(5, minmax(0, 1fr)); }
.appearance-shapes .appearance-choice { height: 100%; }
.appearance-options label { position: relative; min-width: 0; cursor: pointer; }
.appearance-options input { position: absolute; z-index: 1; inset-inline-start: 50%; inset-block-start: 50%; width: 1px; height: 1px; opacity: 0; }
.appearance-choice {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 40px;
  padding: 8px;
  border: 1px solid var(--theme-input-border);
  border-radius: var(--shape-component-radius);
  background: var(--theme-surface-muted);
  color: var(--theme-text-muted);
  font-size: 13px;
}
.appearance-options label:hover .appearance-choice { color: var(--theme-text); border-color: var(--theme-accent-border); }
.appearance-options input:checked + .appearance-choice { border-color: var(--theme-accent-border); background: var(--theme-accent-soft); color: var(--theme-link); }
.appearance-options input:focus-visible + .appearance-choice { outline: 2px solid var(--theme-focus); outline-offset: 1px; }
.choice-label { display: flex; align-items: center; justify-content: space-between; min-height: 20px; gap: 4px; overflow-wrap: anywhere; }
.appearance-choice svg { flex: none; }
.choice-label svg, .appearance-palettes svg { visibility: hidden; }
.appearance-options input:checked + .appearance-choice svg { visibility: visible; }
.appearance-shapes input:checked + .appearance-choice { border-color: var(--theme-accent); font-weight: 650; }
.appearance-shapes .choice-label svg {
  border-radius: 50%;
  padding: 2px;
  width: 16px;
  height: 16px;
  stroke-width: 3;
  background: var(--theme-accent);
  color: var(--theme-on-accent);
}
.instrument-preview, .clarity-preview {
  display: block;
  width: 100%;
  height: var(--sample-height);
  border: 1px solid var(--mini-edge);
}
.instrument-preview {
  --mini-edge: #27527b;
  --mini-panel: #0c2e4e;
  --mini-ink: #8ab4da;
  --mini-accent: #52e4ff;
  background: #06172a;
}
.clarity-preview {
  --mini-edge: #35394e;
  --mini-panel: #24293b;
  --mini-ink: #9fa6c1;
  --mini-accent: #9e99ff;
  background: #111624;
  border-radius: 7px;
}
html[data-theme="light"] .instrument-preview {
  --mini-edge: #9dc9e7;
  --mini-panel: #fafdff;
  --mini-ink: #6989ac;
  --mini-accent: #037fc9;
  background: #eaf3fc;
}
html[data-theme="light"] .clarity-preview {
  --mini-edge: #cdd6ec;
  --mini-panel: #fff;
  --mini-ink: #69789e;
  --mini-accent: #6258dc;
  background: #ebeffa;
}
@media (prefers-reduced-motion: no-preference) and (hover: hover) {
  html[data-motion="full"] .appearance-shapes .appearance-choice {
    transition: var(--motion-colors), transform .2s var(--motion-ease);
  }
  html[data-motion="full"] .appearance-shapes label:hover .appearance-choice { transform: translateY(-2px); }
  html[data-motion="full"] .appearance-shapes label:active .appearance-choice { transform: scale(.98); }
  html[data-motion="full"] label:hover .sample-trace {
    stroke-dasharray: 100;
    animation: trace-in .42s ease-out;
  }
}
@keyframes trace-in { from { stroke-dashoffset: 100; } to { stroke-dashoffset: 0; } }
.shape-round { --choice-round: 5px; }
.shape-preview {
  --theme-bg: #101216;
  --theme-surface-raised: #222834;
  --theme-accent: #71b7ff;
  --theme-input-border: #374252;
  display: grid;
  grid-template: 6px 1fr / 21% minmax(0, 1fr);
  gap: 4px;
  height: var(--sample-height);
  padding: 4px;
  border: 1px solid var(--theme-input-border);
  border-radius: var(--choice-round, 0);
  background: var(--theme-bg);
}
html[data-theme="light"] .shape-preview {
  --theme-bg: #edf2f7;
  --theme-surface-raised: #fff;
  --theme-accent: #2162a4;
  --theme-input-border: #c7d0dc;
}
.shape-flat .shape-preview { gap: 1px; padding: 0; grid-template-rows: 14% 1fr; }
.shape-flat .shape-preview-panels { gap: 1px; }
.shape-flat .shape-preview-sidebar { background: #16212d; }
html[data-theme="light"] .shape-flat .shape-preview-sidebar { background: #dce8f3; }
.shape-preview-header, .shape-preview-sidebar, .shape-preview-panels i { border-radius: var(--choice-round, 0); background: var(--theme-surface-raised); }
.shape-preview-header, .shape-preview-panels i:first-child { grid-column: 1 / -1; }
.shape-preview-sidebar { padding-block-start: 6px; }
.shape-preview-sidebar::before {
  display: block;
  height: 4px;
  margin-inline: 3px;
  background: var(--theme-accent);
  box-shadow: 0 8px color-mix(in srgb, var(--theme-accent) 34%, transparent), 0 16px color-mix(in srgb, var(--theme-accent) 34%, transparent);
  content: '';
}
.shape-preview-panels { display: grid; grid-template: 8px 1fr / minmax(0, 2fr) minmax(0, 1fr); gap: 4px; }
.shape-preview-panels i:first-child::before {
  content: '';
  display: block;
  height: 2px;
  width: 54%;
  margin: 3px 5px;
  background: repeating-linear-gradient(90deg, var(--theme-accent) 0 22%, transparent 22% 39%);
}
.shape-preview-panels i:nth-child(2), .glass-v2-preview-panel i:nth-child(2) { position: relative; }
.shape-preview-panels i:nth-child(2)::after, .glass-v2-preview-panel i:nth-child(2)::after {
  content: '';
  position: absolute;
  inset: 20% 10%;
  background: var(--theme-accent);
  opacity: .76;
  clip-path: polygon(0 86%, 0 48%, 9% 48%, 9% 86%, 15% 86%, 15% 18%, 24% 18%, 24% 86%, 30% 86%, 30% 37%, 39% 37%, 39% 86%, 45% 86%, 45% 56%, 54% 56%, 54% 86%, 60% 86%, 60% 35%, 69% 35%, 69% 86%, 75% 86%, 75% 5%, 84% 5%, 84% 86%, 90% 86%, 90% 20%, 99% 20%, 99% 86%);
}
.shape-preview-panels i:last-child, .glass-v2-preview-panel i:last-child { display: grid; place-items: center; }
.shape-preview-panels i:last-child::after, .glass-v2-preview-panel i:last-child::after {
  content: '';
  width: min(60%, calc(var(--sample-height) * .3));
  aspect-ratio: 1;
  border: 3px solid var(--theme-accent);
  border-inline-start-color: color-mix(in srgb, var(--theme-accent) 25%, transparent);
  border-radius: 50%;
}
.shape-industrial .shape-preview {
  --theme-bg: #091a2a;
  --theme-input-border: #456579;
  --theme-surface-raised: #1b3951;
  --theme-accent: #49dddc;
}
.shape-industrial .shape-preview-header { border-bottom: 2px solid #288f99; }
.shape-industrial .shape-preview-panels i:first-child { border-left: 3px solid var(--theme-accent); }
html[data-theme="light"] .shape-industrial .shape-preview {
  --theme-bg: #d9e6ee;
  --theme-surface-raised: #f6fbfc;
  --theme-accent: #06888e;
}
.electric-preview {
  display: grid;
  grid-template: 7px 1fr / 23% 1fr;
  height: var(--sample-height);
  border: 1px solid #4779ac;
  background: #071b35 url('/grid-valley.webp') 68% 26% / cover;
}
.electric-preview-header {
  grid-column: 1 / -1;
  background: linear-gradient(90deg, #2587ff33, #76eaff 37%, #1691ff 73%, #2587ff33) bottom / 100% 1px no-repeat, #041932d9;
  box-shadow: 0 2px 5px #007fff8c;
}
.electric-preview-rail {
  display: grid;
  align-content: start;
  gap: 5px;
  padding: 6px 3px;
  background: #03162fc7;
  border-right: 1px solid #61c4ff57;
}
.electric-preview-rail i { height: 2px; background: #81b6e2; }
.electric-preview-rail i:first-child { background: #77e5ff; box-shadow: 0 0 4px #2eaaff; }
.glass-shape-preview {
  --preview-blur: 3px;
  --preview-alpha: 45%;
  --preview-fill: #2c465e;
  --preview-ink: #d6ebfc;
  position: relative;
  isolation: isolate;
  display: block;
  height: var(--sample-height);
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--theme-accent) 28%, var(--theme-input-border));
  border-radius: 6px;
  background: linear-gradient(150deg, #143041, #668da8 62%, #3a536d);
}
.glass-shape-preview::before {
  position: absolute;
  inset: -70% -24% -55% 22%;
  transform: rotate(-27deg);
  border-inline-start: 2px solid #bfe2ee75;
  background: linear-gradient(115deg, #6fb5c0b0, #314b6b72 45%, #99c8dc87 72%, #d4dce466);
  content: '';
}
html[data-theme="light"] .glass-shape-preview {
  --preview-fill: #ecf8ff;
  --preview-ink: #254c69;
  background: linear-gradient(150deg, #b8d8e6, #91b8d1 64%, #d9ebf0);
}
.glass-shape-preview[data-frost="low"] { --preview-blur: 1px; }
.glass-shape-preview[data-frost="high"] { --preview-blur: 6px; }
.glass-shape-preview[data-opacity="clear"] { --preview-alpha: 25%; }
.glass-shape-preview[data-opacity="solid"] { --preview-alpha: 83%; }
.glass-preview-window {
  position: absolute;
  inset: 6px 16%;
  display: grid;
  grid-template: 5px 1fr / minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.3fr);
  gap: 3px;
  padding: 4px;
  border: 1px solid #e9f8ff9c;
  border-radius: 5px;
  background: color-mix(in srgb, var(--preview-fill) var(--preview-alpha), transparent);
  box-shadow: inset 0 1px #e9f8ff38, 0 3px 10px #0f26353d;
  backdrop-filter: blur(var(--preview-blur));
}
.glass-preview-window b { grid-column: 1 / -1; border-radius: 2px; background: color-mix(in srgb, var(--preview-ink) 32%, transparent); }
.glass-preview-window span { border-radius: 2px; background: color-mix(in srgb, var(--preview-ink) 22%, transparent); }
.glass-v2-shape-preview {
  --theme-accent: #f3f8ff;
  --preview-v2-frost: 2px;
  --preview-v2-opacity: 34%;
  --preview-v2-base: #0e131b;
  --preview-v2-edge: #e4ebfc50;
  --preview-v2-ink: #e9eefb56;
  display: grid;
  position: relative;
  grid-template-columns: minmax(0, 1fr) minmax(0, 3fr);
  gap: 3px;
  height: var(--sample-height);
  padding: 5px;
  overflow: hidden;
  border-radius: 5px;
  border: 1px solid var(--preview-v2-edge);
  background: radial-gradient(ellipse at 72% 10%, #8794a7 0%, #576676 42%, #282f39 100%);
}
.glass-v2-shape-preview[data-frost="low"] { --preview-v2-frost: 1px; }
.glass-v2-shape-preview[data-frost="high"] { --preview-v2-frost: 5px; }
.glass-v2-shape-preview[data-opacity="clear"] { --preview-v2-opacity: 20%; }
.glass-v2-shape-preview[data-opacity="solid"] { --preview-v2-opacity: 74%; }
html[data-theme="light"] .glass-v2-shape-preview {
  --theme-accent: #265383;
  --preview-v2-base: #fff;
  --preview-v2-edge: #1d35535c;
  --preview-v2-ink: #24395868;
  background: radial-gradient(ellipse at 72% 10%, #f5f9fc, #adc0d2 48%, #a5adbc);
}
.glass-v2-preview-rail, .glass-v2-preview-panel {
  display: grid;
  gap: 3px;
  align-content: start;
  padding: 3px;
  border-radius: 4px;
  border: 1px solid var(--preview-v2-edge);
  background: color-mix(in srgb, var(--preview-v2-base) var(--preview-v2-opacity), transparent);
  -webkit-backdrop-filter: blur(var(--preview-v2-frost));
  backdrop-filter: blur(var(--preview-v2-frost));
}
.glass-v2-preview-panel { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.shape-glass-v3 .glass-v2-preview-panel { grid-template-columns: 3fr 2fr; }
.shape-glass-v3 .glass-v2-preview-panel i:first-of-type { order: 1; }
.glass-v2-preview-rail b, .glass-v2-preview-panel b { height: 3px; border-radius: 1px; background: var(--preview-v2-ink); }
.glass-v2-preview-panel b { grid-column: 1 / -1; }
.glass-v2-preview-panel i { height: calc(var(--sample-height) - 32px); border: 1px solid var(--preview-v2-edge); border-radius: 2px; background: var(--preview-v2-ink); }
.glass-v2-shape-preview[data-corners="square"], .glass-v2-shape-preview[data-corners="square"] * { border-radius: 0; }
@media (prefers-reduced-transparency: reduce) {
  .glass-preview-window { background: var(--preview-fill); backdrop-filter: none; }
}
@media (prefers-reduced-transparency: reduce), (forced-colors: active) {
  .glass-v2-preview-rail, .glass-v2-preview-panel {
    background: var(--preview-v2-base);
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }
}
@supports not (backdrop-filter: blur(1px)) {
  .glass-preview-window { background: color-mix(in srgb, var(--preview-fill) 82%, transparent); }
}
.glass-tuning { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)) auto; align-items: end; gap: 8px 16px; }
.glass-v3-tuning { grid-template-columns: repeat(2, minmax(0, 1fr)) minmax(0, .7fr) auto; }
.glass-tuning-item { display: grid; gap: 4px; color: var(--theme-text-muted); font-size: 13px; }
.glass-tuning-options { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); min-width: 0; }
.glass-corner-options { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.glass-tuning-options button { min-width: 0; min-height: 32px; padding-inline: 4px; }
.glass-tuning-reset { justify-self: end; }
.glass-local-background {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px 16px;
  padding-block-start: 12px;
  margin-block-start: 12px;
  border-top: 1px solid var(--theme-panel-border, var(--theme-border));
}
.glass-local-background span { display: block; margin-bottom: 4px; font-size: 13px; font-weight: 650; }
.glass-local-background > div:first-child { max-width: 340px; }
.glass-local-background small, .glass-background-status { color: var(--theme-text-muted); font-size: 12px; }
.glass-background-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.glass-background-status { grid-column: 1 / -1; margin: 0; }
.glass-background-status:empty { margin-block-start: -8px; }
.appearance-display { display: grid; grid-template-rows: 1fr; }
.appearance-modes { grid-template-columns: minmax(0,1fr); grid-template-rows: repeat(3, 1fr); }
.appearance-modes .appearance-choice { flex-direction: row; align-items: center; height: 100%; gap: 12px; }
.appearance-modes .choice-label { flex: 1; }
.mode-preview { display: grid; place-items: center; width: 36px; height: 36px; border-radius: var(--shape-component-radius); }
.mode-dark .mode-preview { background: #151a21; color: #c9d1de; }
.mode-light .mode-preview { background: #e8edf2; color: #374758; }
.mode-system .mode-preview { background: var(--theme-bg); color: var(--theme-text-muted); }
.appearance-palettes { grid-template-columns: repeat(6, minmax(0, 1fr)); }
.appearance-palettes .appearance-choice { flex-direction: row; align-items: center; }
.appearance-palettes i { flex: 0 0 12px; height: 12px; border: 1px solid #ffffff35; border-radius: 50%; }
.appearance-palettes svg { margin-inline-start: auto; }
.appearance-reset { display: flex; justify-content: flex-end; margin-top: 16px; }
.appearance-behavior { padding-block: 0; }
.appearance-setting { display: grid; grid-template-columns: minmax(0, 1fr) minmax(130px, 220px); gap: 12px; align-items: center; padding-block: 12px; }
.appearance-setting + .appearance-setting { border-block-start: 1px solid var(--theme-panel-border, var(--theme-border)); }
.appearance-setting small { display: block; margin-top: 4px; color: var(--theme-text-muted); font-size: 12px; font-weight: 400; }
.appearance-motion { justify-self: stretch; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.appearance-motion, .appearance-motion button { border-radius: var(--shape-component-radius); }
.appearance-motion button { padding-inline: 4px; }
.appearance-setting :deep(.select-enhancer-trigger) {
  width: 100%;
  min-width: 0;
  min-height: 40px;
  border-radius: var(--shape-component-radius);
}
.appearance-feedback { margin: 0; color: var(--theme-text-muted); font-size: 13px; }
.appearance-feedback:empty { margin-block-start: -16px; }
@container glass-material (max-width: 530px) {
  .glass-v3-tuning { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
}
@container appearance-options (max-width: 960px) {
  .appearance-visuals { grid-template-columns: minmax(0, 1fr); gap: 16px; }
  .appearance-modes { grid-template-columns: repeat(3, minmax(0, 1fr)); grid-template-rows: auto; height: auto; }
}
@container appearance-options (max-width: 695px) {
  .appearance-shapes { grid-template-columns: repeat(2, minmax(0, 1fr)); --sample-height: 56px; }
  .appearance-palettes { grid-template-columns: repeat(3,minmax(0,1fr)); }
}
@container appearance-options (max-width: 510px) {
  .appearance-modes .appearance-choice { flex-direction: column; gap: 4px; padding: 6px; }
  .appearance-modes .mode-preview { width: 100%; height: 30px; }
  .appearance-modes .choice-label { width: 100%; font-size: 12px; }
}
@container appearance-options (max-width: 420px) {
  .appearance-shapes .appearance-choice { padding-inline: 4px; font-size: 12px; }
  .appearance-shapes .choice-label svg { width: 14px; height: 14px; }
  .appearance-setting { grid-template-columns: minmax(0, 1fr); gap: 8px; }
}
@media (max-width: 820px) {
  .appearance-palettes { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@media (max-width: 480px) {
  .settings-appearance-surface { padding-inline: 12px; }
  .glass-tuning { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .glass-tuning-reset { grid-column: 1 / -1; }
  .glass-v3-tuning .glass-tuning-reset { grid-column: auto; }
  .glass-local-background { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 360px) {
  .appearance-choice { gap: 4px; padding-inline: 4px; }
  .appearance-palettes svg, .choice-label svg { width: 12px; }
}
</style>
