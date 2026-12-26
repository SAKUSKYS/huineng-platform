<script setup lang="ts">
import { computed, onBeforeMount, onBeforeUnmount, ref, watch } from 'vue'
import { RefreshCw } from 'lucide-vue-next'
import { session } from './session'
import { localProviderAvailable, localProviderCustomer, providerOrigin } from './localProviderBridge'

const props = defineProps<{ startNew: boolean; readOnly: boolean }>()
const supported = computed(() => localProviderAvailable.value && session.value?.serviceTicketsDemo === true)
const frame = ref<HTMLIFrameElement>()
const frameUrl = ref('')
const requestNumber = ref(0)
const height = ref(460)
const state = ref<'loading' | 'ready' | 'unavailable'>('loading')
let timeout: number | undefined

function readTheme() {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'
}

function updateTheme() {
  if (state.value === 'ready') frame.value?.contentWindow?.postMessage({ type: 'huineng:customer-ticket-theme', theme: readTheme() }, providerOrigin)
}

function openTicketPage() {
  window.clearTimeout(timeout)
  if (!supported.value) return
  const target = new URL('/tickets.html', providerOrigin)
  target.search = new URLSearchParams({ customer: localProviderCustomer, parentOrigin: window.location.origin, embed: '1', theme: readTheme() }).toString()
  if (props.readOnly) target.searchParams.set('readonly', '1')
  else if (props.startNew) target.searchParams.set('new', '1')
  frameUrl.value = target.href
  requestNumber.value += 1
  height.value = 460
  state.value = 'loading'
  timeout = window.setTimeout(() => { state.value = 'unavailable' }, 5000)
}

function onFrameMessage(event: MessageEvent) {
  const source = frame.value?.contentWindow
  if (!source || event.origin !== providerOrigin || event.source !== source || !event.data || typeof event.data !== 'object') return
  const { type, height: reportedHeight } = event.data
  if (type === 'huineng:customer-ticket-ready' && state.value === 'loading') {
    window.clearTimeout(timeout)
    state.value = 'ready'
    updateTheme()
  } else if (type === 'huineng:customer-ticket-height' && typeof reportedHeight === 'number' && Number.isFinite(reportedHeight) && reportedHeight > 0) {
    height.value = Math.min(1800, Math.max(360, Math.ceil(reportedHeight)))
  }
}

watch([supported, () => props.startNew, () => props.readOnly], openTicketPage, { immediate: true })

onBeforeMount(() => {
  window.addEventListener('message', onFrameMessage)
  window.addEventListener('huineng-appearance', updateTheme)
})
onBeforeUnmount(() => {
  window.clearTimeout(timeout)
  window.removeEventListener('message', onFrameMessage)
  window.removeEventListener('huineng-appearance', updateTheme)
})
</script>

<template>
  <section class="business-surface service-tickets" aria-label="汇能服务工单">
    <div class="service-tickets-header">
      <div><h2>汇能服务工单</h2><p>本机演示 · 仅填写示例内容</p></div>
      <span v-if="readOnly" class="service-tickets-readonly">只读</span>
    </div>
    <div v-if="!supported" class="service-tickets-placeholder" role="status">
      <p>本站尚未连接汇能服务台，内部工单可正常使用。</p>
    </div>
    <div v-else class="service-tickets-frame">
      <div v-if="state !== 'ready'" class="service-tickets-placeholder" role="status">
        <p>{{ state === 'loading' ? '正在打开汇能服务工单…' : '暂时无法打开本机汇能服务台，请重试。' }}</p>
        <button v-if="state === 'unavailable'" class="ops-button" type="button" @click="openTicketPage"><RefreshCw :size="14" />重试</button>
      </div>
      <iframe v-if="state !== 'unavailable'" :key="requestNumber" ref="frame" :src="frameUrl" title="汇能服务工单演示"
        :class="{ 'is-loading': state === 'loading' }" :style="{ height: `${height}px` }" :tabindex="state === 'loading' ? -1 : undefined"
        sandbox="allow-forms allow-same-origin allow-scripts" referrerpolicy="no-referrer" />
    </div>
  </section>
</template>

<style scoped>
.service-tickets { overflow: hidden; }
.service-tickets-header { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; padding: 12px 16px; border-block-end: 1px solid var(--business-rule); }
.service-tickets-header h2 { margin: 0 0 4px; font-size: 15px; }
.service-tickets-header p { margin: 0; color: var(--theme-text-muted); line-height: 1.5; }
.service-tickets-readonly { padding: 2px 6px; background: var(--theme-surface-muted); color: var(--theme-text-muted); }
.service-tickets-frame { position: relative; }
.service-tickets-frame iframe { display: block; width: 100%; border: 0; }
.service-tickets-frame iframe.is-loading { position: absolute; inset: 0; visibility: hidden; }
.service-tickets-placeholder { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 16px; min-height: 64px; padding: 12px 16px; color: var(--theme-text-muted); }
.service-tickets-placeholder p { margin: 0; }
</style>
