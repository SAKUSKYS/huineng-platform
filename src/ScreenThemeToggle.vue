<script setup lang="ts">
import { computed } from 'vue'
import { Palette } from 'lucide-vue-next'
import type { ScreenTheme } from './screenTheme'

const theme = defineModel<ScreenTheme>({ required: true })
const target = computed(() => theme.value === 'electric' ? 'classic' : 'electric')
const label = computed(() => target.value === 'classic' ? '原版' : '电气')
const action = computed(() => '切换到' + label.value + '主题')
</script>

<template>
  <button type="button" class="screen-theme-toggle ov-control" :aria-label="action" :title="action"
    @click="theme = target">
    <Palette :size="15" :stroke-width="1.65" aria-hidden="true" />
    <span>{{ label }}</span>
  </button>
</template>

<style scoped>
.screen-theme-toggle {
  width:clamp(64px,4.6cqw,84px);
  flex:none;
  white-space:nowrap;
}
.screen-theme-toggle svg {
  flex:none;
  color:var(--blue,#65d1fb);
}
.screen-theme-toggle:focus-visible { outline:2px solid var(--blue,#65d1fb); outline-offset:1px; }
@container (max-width:1350px) {
  .screen-theme-toggle { width:32px; }
  .screen-theme-toggle span { display:none; }
}
@container (max-width:720px) {
  .screen-theme-toggle.ov-control { width:38px; min-height:38px; }
  .screen-theme-toggle svg { width:17px; height:17px; }
}
@container (max-width:365px) {
  .screen-theme-toggle.ov-control { width:34px; }
}
</style>
