<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { demoAssetDirectory } from './assetManagement'
import { demoWeather, demoWeatherLocation, demoWeatherStep } from './demoWeather'
import { apiFetch } from './session'
import { qweatherAttributions } from './weatherAttribution'

type Weather = {
  condition: string; temperature: number; humidity: number
  wind: { speed: number | null; direction: number | null; scale: number | null }
  validTime: string; attributions: string[]
}

const props = defineProps<{ siteId: string; demo?: boolean; locationRevision?: number }>()
const current = ref<Weather>()
const simulated = ref(false)
const state = ref<'loading' | 'unconfigured' | 'unlocated' | 'unavailable' | 'ok'>('loading')
const refresh = ref(0)
const savedPosition = computed(() => props.demo ? demoAssetDirectory().positions.find(item => item.siteId === props.siteId) : undefined)
const coordinates = computed(() => {
  const position = savedPosition.value
  if (position?.latitude == null || position.longitude == null) return ''
  return new URLSearchParams({ latitude: String(position.latitude), longitude: String(position.longitude),
    coordinateSystem: position.coordinateSystem }).toString()
})
let timer: number | undefined

const temperature = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })
const humidity = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 0 })
const beijingTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const directions = ['北风', '北偏东北风', '东北风', '东偏东北风', '东风', '东偏东南风', '东南风', '南偏东南风',
  '南风', '南偏西南风', '西南风', '西偏西南风', '西风', '西偏西北风', '西北风', '北偏西北风']
const windText = computed(() => {
  const wind = current.value?.wind
  if (!wind) return ''
  const direction = wind.scale === 0 ? '静风' : wind.direction == null ? '' : directions[Math.round(wind.direction / 22.5) % 16]
  const force = wind.scale != null ? wind.scale + ' 级' : wind.speed != null ? temperature.format(wind.speed) + ' m/s' : ''
  return [direction, force].filter(Boolean).join(' ')
})
const messages = { loading: '正在读取天气', unconfigured: '天气服务未配置', unlocated: '站点未定位', unavailable: '天气暂不可用' }
const attributions = computed(() => qweatherAttributions(current.value?.attributions ?? []))

function isWeather(value: Weather | undefined): value is Weather {
  return Boolean(value && typeof value.condition === 'string' && Number.isFinite(value.temperature) &&
    Number.isFinite(value.humidity) && value.humidity >= 0 && value.humidity <= 1 && value.wind &&
    typeof value.validTime === 'string' && Number.isFinite(Date.parse(value.validTime)) &&
    Array.isArray(value.attributions) && value.attributions.every(item => typeof item === 'string'))
}

watch([() => props.siteId, () => props.locationRevision, coordinates, () => props.demo, refresh], async ([siteId, revision, location, demo], previous, cleanup) => {
  const showLoading = siteId !== previous?.[0] || revision !== previous?.[1] || location !== previous?.[2] || demo !== previous?.[3] || !current.value
  function fallback(status: 'unconfigured' | 'unlocated' | 'unavailable' | 'loading') {
    state.value = status
    simulated.value = Boolean(demo && siteId)
    current.value = simulated.value ? demoWeather(Math.floor(Date.now() / demoWeatherStep) * demoWeatherStep, demoWeatherLocation(siteId, savedPosition.value)) : undefined
  }
  if (!siteId || (demo && !location)) { fallback('unlocated'); return }
  if (showLoading || simulated.value) fallback('loading')
  const controller = new AbortController()
  cleanup(() => controller.abort())
  const query = new URLSearchParams(location)
  query.set('siteId', siteId)
  try {
    const response = await apiFetch('/api/site-weather?' + query,
      { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(7500)]), cache: 'no-store' })
    const incoming = response.ok ? await response.json() as { status?: string; weather?: Weather } : {}
    if (controller.signal.aborted) return
    if (incoming.status === 'ok' && isWeather(incoming.weather)) {
      current.value = incoming.weather
      simulated.value = false
      state.value = 'ok'
    } else {
      fallback(incoming.status === 'unlocated' || incoming.status === 'unconfigured' ? incoming.status : 'unavailable')
    }
  } catch {
    if (controller.signal.aborted) return
    fallback('unavailable')
  }
}, { immediate: true })

onMounted(() => { timer = window.setInterval(() => { if (!document.hidden) refresh.value++ }, 10 * 60_000) })
onBeforeUnmount(() => window.clearInterval(timer))
</script>

<template>
  <section class="asset-site-weather" aria-label="站点天气" aria-live="polite">
    <template v-if="current">
      <div class="asset-site-weather-data">
        <strong>{{ temperature.format(current.temperature) }} °C</strong>
        <span>{{ current.condition }}</span>
        <span>湿度 {{ humidity.format(current.humidity) }}</span>
        <span v-if="windText">{{ windText }}</span>
      </div>
      <div class="asset-site-weather-source">
        <span>北京时间 <time :datetime="current.validTime">{{ beijingTime.format(new Date(current.validTime)) }}</time></span>
        <span v-if="simulated" class="asset-weather-simulation">气象参考值</span>
        <span v-if="simulated && state === 'unavailable'">实况暂未获取</span>
        <template v-if="!simulated">
          <a href="https://www.qweather.com/" target="_blank" rel="noopener noreferrer">和风天气</a>
          <template v-for="item in attributions" :key="item.value">
            <a v-if="item.href" :href="item.href" target="_blank" rel="noopener noreferrer">{{ item.label }}</a>
            <span v-else>{{ item.label }}</span>
          </template>
          <span v-if="demo">按参考坐标</span>
        </template>
      </div>
    </template>
    <span v-else class="asset-site-weather-empty">天气 · {{ state === 'ok' ? messages.unavailable : messages[state] }}</span>
  </section>
</template>

<style scoped>
.asset-site-weather { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 12px; min-width: 0; padding: 8px 16px; font-variant-numeric: tabular-nums; }
.asset-site-weather-data, .asset-site-weather-source { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 8px; }
.asset-site-weather-data { font-size: 13px; }
.asset-site-weather-data strong { font-weight: 650; font-size: 15px; }
.asset-site-weather-empty, .asset-site-weather-source { color: var(--theme-text-muted); font-size: 12px; }
.asset-site-weather-source { min-width: 0; overflow-wrap: anywhere; }
.asset-site-weather-source a { color: var(--theme-link); }
.asset-weather-simulation { color: var(--theme-warning); }
@media (max-width: 640px) { .asset-site-weather { padding-inline: 8px; } }
</style>
