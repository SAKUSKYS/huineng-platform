<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { Bell, ChevronRight, CircleAlert, CircleCheck, Layers, TriangleAlert, WifiOff, X, Zap } from 'lucide-vue-next'
import { alarmLevelNames } from './alarmLevels'
import { clockTime } from './useMonitoringFeed'
import type { EventNotice } from './eventFeed'
import { popupDurationMs, type PopupDuration, type PopupPosition } from './popupPreferences'
import './event-notices.css'

const props = withDefaults(defineProps<{ updates: readonly EventNotice[]; duration?: PopupDuration; position?: PopupPosition }>(), {
  duration: 'auto', position: 'auto',
})
const emit = defineEmits<{ 'open-alarm': [id: string]; 'open-alarms': []; 'open-automation': [id?: string] }>()

type Card = { key: string; notices: EventNotice[]; expiresAt: number; saturated?: boolean; mixed?: boolean }
const summaryKey = 'summary'
const previewKey = 'preview'
const noticeLimit = 100
const compactQuery = '(max-width: 640px), (max-height: 560px)'

const cards = shallowRef<Card[]>([])
const stack = ref<HTMLElement>()
const compact = ref(false)
const hovering = ref(false)
const focused = ref(false)
const paused = computed(() => hovering.value || focused.value)
const announcement = ref('')
const announcementVersion = ref(0)
let pausedAt: number | undefined
let timer: number | undefined
let media: MediaQueryList | undefined
let returnFocus: HTMLElement | undefined

const maxIndividual = computed(() => compact.value ? 1 : 2)
const position = computed(() => cards.value.find(card => card.key === previewKey)?.notices[0].previewDisplay?.position ?? props.position)
const individualCard = (card: Card) => card.key !== summaryKey && card.key !== previewKey
function appearance(notice: EventNotice) {
  switch (notice.kind) {
    case 'recovery': return { icon: CircleCheck, tone: 'success', label: '告警恢复' }
    case 'communication-restored': return { icon: CircleCheck, tone: 'success', label: '通信恢复' }
    case 'communication-lost': return { icon: WifiOff, tone: 'alarm', label: `${alarmLevelNames[notice.level]} · 通信故障` }
    case 'initial': return { icon: Bell, tone: 'alarm', label: '告警概况' }
    case 'automation': return { icon: Zap, tone: 'alarm', label: `联动模拟 · ${alarmLevelNames[notice.level]}` }
    default: return {
      icon: notice.level === 3 ? CircleAlert : notice.level === 2 ? TriangleAlert : Bell,
      tone: 'alarm',
      label: `${alarmLevelNames[notice.level]}告警${notice.preview ? ' · 本机预览' : ''}`,
    }
  }
}

const visibleCards = computed(() => cards.value.map(card => {
  if (card.key === summaryKey) {
    const automation = !card.mixed && card.notices.every(notice => notice.kind === 'automation')
    return {
      key: card.key,
      kind: 'summary',
      icon: Layers,
      tone: 'info',
      label: '事件汇总',
      title: card.notices.length + (card.saturated ? '+' : '') + ' 条事件更新',
      message: '',
      time: Math.max(...card.notices.map(notice => notice.time)),
      action: automation ? '查看联动记录' : '查看告警',
      automation,
      alarmId: undefined,
      executionId: undefined,
      alarmLevel: undefined,
    }
  }

  const notice = card.notices[0]
  const style = appearance(notice)
  return {
    ...notice,
    ...style,
    key: card.key,
    automation: notice.kind === 'automation',
    action: notice.preview ? '' : notice.kind === 'automation' ? '查看执行记录' : notice.alarmId ? '查看详情' : '查看告警',
    alarmLevel: style.tone === 'alarm' ? notice.level : undefined,
  }
}))

function stopTimer() {
  window.clearTimeout(timer)
  timer = undefined
}

function schedule() {
  stopTimer()
  if (paused.value || !cards.value.length) return
  const nextExpiry = Math.min(...cards.value.map(card => card.expiresAt))
  if (!Number.isFinite(nextExpiry)) return
  timer = window.setTimeout(() => {
    cards.value = cards.value.filter(card => card.expiresAt > performance.now())
  }, Math.max(0, nextExpiry - performance.now()))
}

watch(cards, () => {
  if (!cards.value.length) hovering.value = false
  schedule()
})

watch(paused, value => {
  if (value) {
    pausedAt = performance.now()
    stopTimer()
    return
  }
  if (pausedAt !== undefined) {
    const elapsed = performance.now() - pausedAt
    cards.value = cards.value.map(card => ({ ...card, expiresAt: card.expiresAt + elapsed }))
    pausedAt = undefined
  }
})

function mergeSummary(items: Card[], notices: EventNotice[], expiresAt: number) {
  const index = items.findIndex(card => card.key === summaryKey)
  const current = items[index]
  const merged = new Map((current?.notices ?? []).map(notice => [notice.id, notice]))
  for (const notice of notices) merged.set(notice.id, notice)
  const summary = { key: summaryKey, notices: [...merged.values()].slice(-noticeLimit),
    expiresAt: current?.expiresAt === Infinity ? Infinity : expiresAt,
    saturated: current?.saturated || merged.size > noticeLimit,
    mixed: current?.mixed || notices.some(notice => notice.kind !== 'automation'),
  }
  if (current) items[index] = summary
  else items.push(summary)
}

watch(() => props.updates, updates => {
  if (!updates.length) return
  const now = pausedAt ?? performance.now()
  const items = [...cards.value]
  for (const notice of updates) {
    const key = notice.preview ? previewKey : 'notice:' + notice.id
    const index = items.findIndex(card => card.key === key)
    const duration = notice.previewDisplay?.duration ?? props.duration
    const expiresAt = now + popupDurationMs(duration, notice.level >= 2 || notice.kind === 'initial')
    if (notice.preview) {
      const card = { key, notices: [notice], expiresAt }
      if (index >= 0) items[index] = card
      else items.push(card)
      continue
    }
    const inSummary = items.some(card => card.key === summaryKey && card.notices.some(item => item.id === notice.id))
    if (inSummary || (index < 0 && items.filter(individualCard).length >= maxIndividual.value)) {
      mergeSummary(items, [notice], now + popupDurationMs(props.duration, true))
    } else {
      const card = { key, notices: [notice], expiresAt }
      if (index >= 0) items[index] = card
      else {
        const end = items.findIndex(item => !individualCard(item))
        items.splice(end < 0 ? items.length : end, 0, card)
      }
    }
  }
  cards.value = items

  const first = updates[0]
  announcement.value = updates.length === 1
    ? [appearance(first).label, first.title, first.message].filter(Boolean).join('。')
    : updates.length + ' 条事件更新'
  announcementVersion.value += 1
}, { immediate: true })

function updateCompact() {
  compact.value = Boolean(media?.matches)
  if (!compact.value) return

  const individual = cards.value.filter(individualCard)
  if (individual.length <= maxIndividual.value) return
  const activeKey = document.activeElement?.closest<HTMLElement>('[data-notice-key]')?.dataset.noticeKey
  const remaining = individual.find(card => card.key === activeKey) ?? individual[0]
  const items = cards.value.filter(card => card.key === remaining.key || !individualCard(card))
  const overflow = individual.filter(card => card !== remaining)
  const summaryExpiry = items.find(card => card.key === summaryKey)?.expiresAt ?? 0
  mergeSummary(items, overflow.flatMap(card => card.notices), Math.max(summaryExpiry, ...overflow.map(card => card.expiresAt)))
  cards.value = items
}

function onFocusIn(event: FocusEvent) {
  if (event.relatedTarget instanceof HTMLElement && !stack.value?.contains(event.relatedTarget)) {
    returnFocus = event.relatedTarget
  }
  focused.value = true
}

function onFocusOut(event: FocusEvent) {
  focused.value = event.relatedTarget instanceof Node && Boolean(stack.value?.contains(event.relatedTarget))
}

function afterCardRemoval() {
  // Removing a focused or hovered element need not dispatch its corresponding leave event.
  focused.value = Boolean(stack.value?.contains(document.activeElement))
  if (hovering.value) hovering.value = Boolean(stack.value?.matches(':hover'))
}

async function removeCard(key: string, restoreFocus = false) {
  if (restoreFocus && document.activeElement?.closest<HTMLElement>('[data-notice-key]')?.dataset.noticeKey === key) {
    const index = cards.value.findIndex(card => card.key === key)
    const nextCard = cards.value[index + 1] ?? cards.value[index - 1]
    const target = nextCard
      ? stack.value?.querySelector<HTMLElement>(`[data-notice-key="${CSS.escape(nextCard.key)}"]:not([inert]) [data-notice-close]`)
      : returnFocus?.isConnected ? returnFocus : undefined
    target?.focus({ preventScroll: true })
  }
  cards.value = cards.value.filter(card => card.key !== key)
  await nextTick()
  afterCardRemoval()
}

function openCard(card: typeof visibleCards.value[number]) {
  void removeCard(card.key)
  if (card.automation) emit('open-automation', card.executionId)
  else if (card.alarmId) emit('open-alarm', card.alarmId)
  else emit('open-alarms')
}

function stopLeaving(element: Element) {
  if (element instanceof HTMLElement) element.inert = true
}

onMounted(() => {
  media = window.matchMedia(compactQuery)
  updateCompact()
  media.addEventListener('change', updateCompact)
})

onBeforeUnmount(() => {
  stopTimer()
  media?.removeEventListener('change', updateCompact)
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
      @pointerenter="hovering = $event.pointerType !== 'touch'"
      @pointerleave="hovering = false"
      @focusin="onFocusIn"
      @focusout="onFocusOut"
    >
      <TransitionGroup name="event-notice" @before-leave="stopLeaving" @after-leave="afterCardRemoval">
        <article
          v-for="card in visibleCards"
          :key="card.key"
          class="event-notice"
          :data-notice-key="card.key"
          :data-notice-kind="card.kind"
          :data-notice-preview="'preview' in card && card.preview ? '' : undefined"
          :data-notice-alarm="card.alarmId"
          :data-notice-execution="card.executionId"
          :data-alarm-level="card.alarmLevel"
          :data-tone="card.tone"
        >
          <div class="event-notice-meta">
            <span class="event-notice-level"><component :is="card.icon" :size="16" :stroke-width="1.65" aria-hidden="true" />{{ card.label }}</span>
            <time :datetime="new Date(card.time).toISOString()">{{ clockTime(card.time) }}</time>
          </div>
          <button type="button" class="event-notice-close" data-notice-close :aria-label="'关闭通知：' + card.title" title="关闭通知" @click="removeCard(card.key, true)">
            <X :size="16" :stroke-width="1.65" aria-hidden="true" />
          </button>
          <div class="event-notice-copy">
            <button v-if="card.action" type="button" class="event-notice-action" data-notice-open :title="card.title"
              :aria-label="card.action + '：' + card.title" @click="openCard(card)">
              <strong>{{ card.title }}</strong><ChevronRight :size="15" :stroke-width="1.7" aria-hidden="true" />
            </button>
            <strong v-else :title="card.title">{{ card.title }}</strong>
            <p v-if="card.message" :title="card.message">{{ card.message }}</p>
          </div>
        </article>
      </TransitionGroup>
    </div>
  </aside>
</template>
