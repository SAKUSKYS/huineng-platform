<script setup lang="ts">
import './business-page.css'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { Bell, X } from 'lucide-vue-next'
import { siteDateTime } from './energyCalendar'
import { recentInbox, type InboxMessage } from './inbox'
import { followLink, isPlainClick } from './navigation'
import { allows } from './permissions'
import { session } from './session'
import { currentStation } from './siteScope'
import { useAlarmFeed } from './useMonitoringFeed'
import { useInspectionRecordsFeed, useWorkOrdersFeed } from './useOperationFeeds'
import { alarmDetailHref, inspectionRecordHref, workOrderHref } from './useOperations'

const dialog = ref<HTMLDialogElement>()
const opened = ref(false)
const onlyUnread = ref(false)
const reference = ref(Date.now())
const scope = computed(() => {
  const current = session.value
  const account = current?.mode === 'demo' ? 'demo' : current?.user?.id
  return account ? `huineng.inbox-read.v1:${currentStation}:${account}` : ''
})
const read = shallowRef(new Set<string>())
const { data: alarms } = useAlarmFeed()
const work = useWorkOrdersFeed(opened)
const inspections = useInspectionRecordsFeed(opened)
const names = { alarm: '告警', workorder: '工单', inspection: '巡检' }
const messages = computed(() => recentInbox(
  allows('alarms.view') ? alarms.value?.events ?? [] : [],
  allows('workorders.view') ? work.data.value?.orders ?? [] : [],
  allows('inspections.view') ? inspections.data.value?.records ?? [] : [], reference.value,
))
const unreadCount = computed(() => messages.value.filter(message => !read.value.has(message.id)).length)
const visible = computed(() => onlyUnread.value ? messages.value.filter(message => !read.value.has(message.id)) : messages.value)
watch([alarms, work.data, inspections.data], () => { if (opened.value) reference.value = Date.now() })

function stored(key: string, backup = new Set<string>()) {
  if (!key) return backup
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(value) ? new Set(value.filter((id): id is string => typeof id === 'string')) : backup
  } catch { return backup }
}

watch(scope, key => { read.value = stored(key); dialog.value?.close() }, { immediate: true, flush: 'sync' })

function sync(event: StorageEvent) {
  if (event.key === scope.value || event.key === null) read.value = stored(scope.value)
}

onMounted(() => window.addEventListener('storage', sync))
onBeforeUnmount(() => window.removeEventListener('storage', sync))

function setRead(ids: string[], value: boolean) {
  const key = scope.value
  if (!key) return
  const updated = new Set(stored(key, read.value))
  for (const id of ids) {
    updated.delete(id)
    if (value) updated.add(id)
  }
  read.value = new Set([...updated].slice(-300))
  try { localStorage.setItem(key, JSON.stringify([...read.value])) } catch { /* Apply within this workbench. */ }
}

function open() {
  reference.value = Date.now()
  onlyUnread.value = false
  opened.value = true
  dialog.value?.showModal()
}

function href(message: InboxMessage) {
  if (message.kind === 'alarm') return alarmDetailHref(message.record)
  return message.kind === 'workorder' ? workOrderHref(message.record) : inspectionRecordHref(message.record)
}

function visit(event: MouseEvent, message: InboxMessage) {
  const close = isPlainClick(event)
  setRead([message.id], true)
  followLink(event, href(message))
  if (close) dialog.value?.close()
}
</script>

<template>
  <button type="button" class="inbox-trigger" aria-label="站内消息" title="站内消息" aria-haspopup="dialog" @click="open">
    <Bell :size="17" aria-hidden="true" />
  </button>
  <Teleport to="body">
    <dialog ref="dialog" class="message-inbox" aria-labelledby="message-inbox-title" @close="opened = false">
      <header class="inbox-heading"><div><h2 id="message-inbox-title">站内消息</h2><span>最近七日</span></div>
        <button type="button" class="inbox-close" aria-label="关闭站内消息" autofocus @click="dialog?.close()"><X :size="18" aria-hidden="true" /></button></header>
      <div class="inbox-filters">
        <div class="business-segments" role="group" aria-label="消息筛选">
          <button type="button" :aria-pressed="!onlyUnread" @click="onlyUnread = false">全部</button>
          <button type="button" :aria-pressed="onlyUnread" @click="onlyUnread = true">未读 {{ unreadCount }}</button>
        </div>
        <button type="button" class="button outline" :disabled="!unreadCount" @click="setRead(messages.map(message => message.id), true)">全部标为已读</button>
      </div>
      <p v-if="work.error.value || inspections.error.value" class="inbox-status" role="status">部分来源暂不可用。</p>
      <ol v-if="visible.length" class="inbox-list" aria-label="消息列表">
        <li v-for="message in visible" :key="message.id" :data-message-kind="message.kind" :data-read="read.has(message.id)">
          <div><small>{{ names[message.kind] }} · {{ message.state }}</small>
            <a :href="href(message)" class="detail-link" data-quiet @click="visit($event, message)">{{ message.title }}</a>
            <small>{{ siteDateTime(message.time, true) }}<template v-if="message.device"> · {{ message.device }}</template></small>
          </div>
          <button type="button" class="inbox-read" :aria-label="`${read.has(message.id) ? '标为未读' : '标为已读'} ${message.title}`"
            @click="setRead([message.id], !read.has(message.id))">{{ read.has(message.id) ? '标为未读' : '标为已读' }}</button>
        </li>
      </ol>
      <p v-else class="inbox-status" role="status">{{ work.pending.value || inspections.pending.value ? '正在读取消息…' : (onlyUnread ? '没有未读消息。' : '最近七日没有消息。') }}</p>
    </dialog>
  </Teleport>
</template>

<style scoped>
.inbox-trigger, .inbox-close { display: grid; place-items: center; width: 32px; height: 32px; padding: 0; border: 0; border-radius: var(--shape-component-radius, 6px); color: var(--theme-topbar-muted); background: transparent; }
.inbox-trigger:hover, .inbox-close:hover { color: var(--theme-topbar-text); background: var(--theme-topbar-hover); }
.message-inbox { inset: 64px 16px auto auto; margin: 0; width: min(410px, calc(100vw - 32px)); max-height: calc(100dvh - 82px); padding: 0; color: var(--theme-text); background: var(--theme-surface-raised); border: 1px solid var(--theme-border); border-radius: var(--shape-component-radius, 12px); }
.message-inbox::backdrop { background: #10182060; }
.inbox-heading, .inbox-filters { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; padding: 8px 16px; border-block-end: 1px solid var(--theme-border); }
.inbox-heading h2 { margin: 0; font-size: 18px; }
.inbox-heading span, .inbox-list small, .inbox-status { color: var(--theme-text-muted); font-size: 12px; }
.inbox-filters .button { min-height: 30px; font-size: 12px; }
.inbox-filters .business-segments { border-radius: var(--shape-component-radius, 8px); }
.inbox-filters .business-segments button { border-radius: var(--shape-component-radius, 5px); }
.inbox-list { margin: 0; padding: 0 16px; list-style: none; }
.inbox-list li { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 0; border-block-end: 1px solid var(--theme-border); }
.inbox-list li > div { display: grid; gap: 4px; min-width: 0; }
.inbox-list li a { overflow-wrap: anywhere; }
.inbox-list li[data-read="false"] a { font-weight: 700; }
.inbox-read { min-height: 28px; padding: 0 6px; border: 0; background: transparent; color: var(--theme-text-muted); white-space: nowrap; font-size: 12px; }
.inbox-read:hover { color: var(--theme-link); }
.inbox-status { margin: 0; padding: 12px 16px; }
@media (max-width: 760px) {
  .inbox-trigger, .inbox-close { width: 40px; height: 40px; }
  .message-inbox { inset: 62px 8px auto auto; width: calc(100vw - 16px); }
  .inbox-read, .inbox-filters .button { min-height: 36px; }
}
</style>
