<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { ArrowLeft, Copy, Maximize, Minimize, MonitorPlay } from 'lucide-vue-next'
import { isSolarProject, project } from './projectProfile'
import ScreenTitle from './ScreenTitle.vue'
import ScreenThemeToggle from './ScreenThemeToggle.vue'
import { useScreenTheme } from './screenTheme'
import './screen-electric.css'
defineProps<{display: boolean, fullscreen: boolean}>()
defineEmits<{toggleFullscreen: []}>()
const screenTheme = useScreenTheme()
const status = ref('')
const link = '#/display'
let clearMessage:number|undefined
onBeforeUnmount(()=>window.clearTimeout(clearMessage))
async function copy() {
  const url = new URL(link, window.location.href).href
  window.clearTimeout(clearMessage)
  try {
    await navigator.clipboard.writeText(url)
    status.value = '已复制'
    clearMessage = window.setTimeout(()=>{status.value=''},2200)
  }
  catch { status.value = url }
}
</script>
<template>
  <div class="renewable-wall" :data-screen-theme="screenTheme">
    <header class="wall-tools">
      <a :href="display ? '#/screen' : '#/' + project.home"><ArrowLeft :size="15"/>{{ display ? '退出值守' : '返回监控' }}</a>
      <ScreenTitle name="汇能智能" :subject="isSolarProject ? '光伏' : '储能'" />
      <nav>
        <a v-if="!display" :href="link"><MonitorPlay :size="15"/>进入值守</a>
        <ScreenThemeToggle v-model="screenTheme" />
        <button type="button" @click="copy" aria-label="复制值守地址" title="复制值守地址"><Copy :size="15" /></button>
        <button type="button" @click="$emit('toggleFullscreen')" :aria-label="fullscreen ? '退出全屏' : '全屏显示'" :title="fullscreen ? '退出全屏' : '全屏显示'"><component :is="fullscreen ? Minimize : Maximize" :size="15" /></button>
      </nav>
      <span v-if="status" role="status" @click="status=''">{{ status }}</span>
    </header>
    <slot />
  </div>
</template>
<style scoped>
.renewable-wall { display:grid;grid-template:auto minmax(0,1fr) / minmax(0,1fr);container:wall / size;height:100%;min-height:0;min-width:0;overflow:auto;background:#061423;color:#ebf8ff; }
.renewable-wall :deep(main:is(.ess-wall,.solar-display)) { background:transparent; padding:0; height:100%; min-height:0; overflow:auto; color:inherit }
.wall-tools { position:relative;display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:8px;padding:8px 12px; font-size:13px }
.wall-tools nav { display:flex; gap:8px; justify-self:end; }
.wall-tools a,.wall-tools button {
  display:inline-flex; align-items:center; justify-content:center; justify-self:start; gap:4px; border:none;
  min-width:32px; min-height:32px; border-radius:5px; font:inherit; color:inherit; background:#142d46;
  padding:0 8px; text-decoration:none; cursor:pointer;
}
.wall-tools svg { color:#65d1fb; stroke-width:1.65; }
.wall-tools span {position:absolute;top:100%;right:8px;max-width:90%;z-index:3;padding:8px;background:#12304a;color:#73e5ff;overflow-wrap:anywhere}
.wall-tools a:hover,.wall-tools button:hover{color:#5adeff}
@container wall (max-width:720px) {
  .wall-tools {grid-template-columns:1fr auto;padding:8px}
  .wall-tools nav {gap:4px}
  .wall-tools button,.wall-tools a {min-height:38px;padding-inline:8px}
}
</style>
