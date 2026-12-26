<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Bell, ChevronRight, CircleAlert, CircleCheck, TriangleAlert, WifiOff, X, Zap } from 'lucide-vue-next'
import { alarmLevelNames } from './alarmLevels'
import { clockTime } from './useMonitoringFeed'
import type { EventNotice } from './eventFeed'
import { popupDurationMs, type PopupDuration, type PopupPosition } from './popupPreferences'
import './event-notices.css'

const props = withDefaults(defineProps<{ updates: readonly EventNotice[]; duration?: PopupDuration; position?: PopupPosition }>(), {
  duration: 'auto', position: 'auto',
})
const emit = defineEmits<{ 'open-alarm': [id: string]; 'open-alarms': []; 'open-automation': [id?: string] }>()

type Card = {
  key: string
  notice: EventNotice
  lifetime: number
  remaining: number
  expiresAt?: number
  offset?: number
}
const cards = ref<Card[]>([])
const pending: Card[] = []
const waiting = ref(0)
const stack = ref<HTMLElement>()
const announcement = ref('')
const announcementVersion = ref(0)
const hoverKey = ref('')
const focusKey = ref('')
let timer: number | undefined
let returnFocus: HTMLElement | undefined
let sequence = 0

const previewPosition = ref<PopupPosition>()
const position = computed(() => previewPosition.value ?? props.position)
const paused = (key: string) => hoverKey.value === key || focusKey.value === key
function appearance(notice: EventNotice) {
  switch (notice.kind) {
    case 'recovery': return { icon: CircleCheck, tone: 'success', label: '告警恢复' }
    case 'communication-restored': return { icon: CircleCheck, tone: 'success', label: '通信恢复' }
    case 'communication-lost': return { icon: WifiOff, tone: 'alarm', label: `${alarmLevelNames[notice.level]} · 通信故障` }
    case 'automation': return { icon: Zap, tone: 'alarm', label: `本机联动 · ${alarmLevelNames[notice.level]}` }
    default: return {
      icon: notice.level === 3 ? CircleAlert : notice.level === 2 ? TriangleAlert : Bell,
      tone: 'alarm',
      label: `${alarmLevelNames[notice.level]}告警${notice.preview ? ' · 本机预览' : ''}`,
    }
  }
}

const visibleCards = computed(() => cards.value.map(card => {
  const notice = card.notice
  const style = appearance(notice)
  return {
    ...notice, ...style, key: card.key, lifetime: card.lifetime, offset: card.offset ?? 0,
    automation: notice.kind === 'automation',
    action: notice.preview ? '' : notice.kind === 'automation' ? '查看执行记录' : notice.alarmId ? '查看详情' : '查看告警',
    alarmLevel: style.tone === 'alarm' ? notice.level : undefined,
  }
}))

function capacity() {
  // Reserve the shell, a pending count, and enough room for two lines of detail per card.
  const height = window.visualViewport?.height ?? window.innerHeight
  const compact = window.matchMedia('(max-width: 640px), (max-height: 560px)').matches
  const top = position.value === 'top' || (position.value === 'auto' && !compact)
  const usable = height - (top ? (compact ? 92 : 176) : 64) - 38
  return Math.max(1, Math.min(compact ? 3 : 5, Math.floor(usable / 145)))
}

// A waiting card has no running clock. Resizing or pausing retains its unused time.
function hold(card: Card, now: number) {
  if (card.expiresAt !== undefined) {
    card.remaining = Math.max(0, card.expiresAt - now)
    card.expiresAt = undefined
  }
}
function arrange() {
  window.clearTimeout(timer)
  const now = performance.now()
  const limit = capacity()
  if (cards.value.length > limit) {
    const overflow = cards.value.splice(limit)
    overflow.forEach(card => {
      clearInteraction(card.key)
      hold(card, now)
      card.offset = Number.isFinite(card.lifetime) ? card.remaining - card.lifetime : 0
    })
    pending.unshift(...overflow)
  }
  if (pending.length && cards.value.length < limit) {
    const arrived = pending.splice(0, limit - cards.value.length)
    cards.value.push(...arrived)
    announcement.value = arrived.map(({ notice }) => [appearance(notice).label, notice.title, notice.message].filter(Boolean).join('。')).join('。')
    announcementVersion.value++
  }
  waiting.value = pending.length
  if (previewPosition.value && !cards.value.some(card => card.notice.preview) && !pending.some(card => card.notice.preview)) {
    previewPosition.value = undefined
  }
  let next = Infinity
  for (const card of cards.value) {
    if (paused(card.key)) hold(card, now)
    else {
      card.expiresAt ??= now + card.remaining
      next = Math.min(next, card.expiresAt)
    }
  }
  if (Number.isFinite(next)) timer = window.setTimeout(() => {
    const at = performance.now()
    cards.value = cards.value.filter(card => card.expiresAt === undefined || card.expiresAt > at)
    arrange()
  }, Math.max(1, Math.ceil(next - now)))
}

watch(() => props.updates, updates => {
  for (const notice of updates) {
    if (notice.preview) previewPosition.value = notice.previewDisplay?.position
    const lifetime = popupDurationMs(notice.previewDisplay?.duration ?? props.duration, notice.level >= 2)
    // The tracker deduplicates polling. Recovery and repeated previews must keep distinct identities.
    pending.push({ key: 'notice-' + ++sequence, notice, lifetime, remaining: lifetime })
  }
  if (updates.length) arrange()
}, { immediate: true })
watch([hoverKey, focusKey, position], arrange)

function onFocusIn(event: FocusEvent) {
  if (event.relatedTarget instanceof HTMLElement && !stack.value?.contains(event.relatedTarget)) {
    returnFocus = event.relatedTarget
  }
  focusKey.value = (event.target as HTMLElement).closest<HTMLElement>('[data-notice-key]')?.dataset.noticeKey ?? ''
}

function clearInteraction(key: string) {
  if (hoverKey.value === key) hoverKey.value = ''
  if (focusKey.value === key) focusKey.value = ''
}

async function removeCard(key: string, restoreFocus = false) {
  const index = cards.value.findIndex(card => card.key === key)
  if (index < 0) return
  const restore = restoreFocus && focusKey.value === key && document.activeElement?.matches(':focus-visible')
  clearInteraction(key)
  cards.value.splice(index, 1)
  arrange()
  if (!restore) return
  await nextTick()
  const nextCard = cards.value[index] ?? cards.value[index - 1]
  const target = nextCard
    ? stack.value?.querySelector<HTMLElement>(`[data-notice-key="${nextCard.key}"] [data-notice-close]`)
    : returnFocus?.isConnected ? returnFocus : undefined
  target?.focus({ preventScroll: true })
}

function openCard(card: typeof visibleCards.value[number]) {
  void removeCard(card.key)
  if (card.automation) emit('open-automation', card.executionId)
  else if (card.alarmId) emit('open-alarm', card.alarmId)
  else emit('open-alarms')
}

onMounted(() => {
  window.addEventListener('resize', arrange)
  window.visualViewport?.addEventListener('resize', arrange)
})
onBeforeUnmount(() => {
  window.clearTimeout(timer)
  window.removeEventListener('resize', arrange)
  window.visualViewport?.removeEventListener('resize', arrange)
})
</script>

<template>
  <aside class="event-notices" aria-label="事件通知" :data-position="position">
    <p class="sr-only" role="status" aria-live="polite" aria-atomic="true">
      <span :key="announcementVersion">{{ announcement }}</span>
    </p>

    <div
      ref="stack"
      class="event-notice-stack"
      data-notice-stack
      @focusin="onFocusIn"
      @focusout="focusKey = ''"
    >
      <TransitionGroup name="event-notice" @before-leave="element => element.setAttribute('inert', '')">
        <article
          v-for="card in visibleCards"
          :key="card.key"
          class="event-notice"
          :data-notice-key="card.key"
          :data-notice-kind="card.kind"
          :data-paused="paused(card.key) || undefined"
          @pointerenter="hoverKey = $event.pointerType === 'touch' ? '' : card.key"
          @pointerleave="hoverKey = ''"
          :data-notice-preview="card.preview ? '' : undefined"
          :data-notice-alarm="card.alarmId"
          :data-notice-execution="card.executionId"
          :data-alarm-level="card.alarmLevel"
          :data-tone="card.tone"
        >
          <div class="event-notice-meta">
            <span class="event-notice-level"><component :is="card.icon" :size="17" :stroke-width="1.8" aria-hidden="true" />{{ card.label }}</span>
            <time :datetime="new Date(card.time).toISOString()">{{ clockTime(card.time) }}</time>
          </div>
          <button type="button" class="event-notice-close" data-notice-close :aria-label="'关闭通知：' + card.title" title="关闭通知" @click="removeCard(card.key, true)">
            <X :size="16" :stroke-width="1.65" aria-hidden="true" />
          </button>
          <component :is="card.action ? 'button' : 'div'" class="event-notice-copy"
            :type="card.action ? 'button' : undefined" :data-notice-open="card.action ? '' : undefined"
            :aria-label="card.action ? card.action + '：' + card.title : undefined"
            @click="card.action && openCard(card)">
            <span class="event-notice-text">
              <strong :title="card.title">{{ card.title }}</strong>
              <span v-if="card.message" class="event-notice-detail" :title="card.message">{{ card.message }}</span>
            </span>
            <ChevronRight v-if="card.action" :size="18" :stroke-width="1.7" aria-hidden="true" />
          </component>
          <span v-if="Number.isFinite(card.lifetime) && card.lifetime > 0" aria-hidden="true"
            class="event-notice-life" :style="{ animationDuration: card.lifetime + 'ms', animationDelay: card.offset + 'ms' }" />
        </article>
      </TransitionGroup>
      <span v-if="waiting" class="event-notice-waiting" data-notice-waiting>还有 {{ waiting }} 条待显示</span>
    </div>
  </aside>
</template>
