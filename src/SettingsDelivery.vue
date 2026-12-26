<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Mail, MessageSquare, Save, Smartphone } from 'lucide-vue-next'
import { alarmLevelNames } from './alarmLevels'
import { allows } from './permissions'
import { apiFetch, session } from './session'
import { useMonitorQuery } from './navigation'
import { stationPolicyEvents, summarizeSettings, type NotificationSettings } from './stationNotifications'
import type { AlarmLevel } from './useMonitoringFeed'

type Channel = 'email' | 'sms' | 'wecom' | 'dingtalk'
type ChannelPreference = { available: boolean; enabled: boolean; address?: string }
type DeliveryPreferences = {
  channels: Record<Channel, ChannelPreference>
  levels: AlarmLevel[]
  includeRecovery: boolean
  stationSettings?: NotificationSettings
  effective?: NotificationSettings
}

const levels = [3, 2, 1] as const
const channels = [
  { id: 'email', title: '邮件', icon: Mail, contact: '接收邮箱', type: 'email', example: 'name@example.com' },
  { id: 'sms', title: '短信', icon: Smartphone, contact: '接收手机号', type: 'tel', example: '手机号或带区号的号码' },
  { id: 'wecom', title: '企业微信', icon: MessageSquare },
  { id: 'dingtalk', title: '钉钉', icon: MessageSquare },
] as const

const remote = ref<DeliveryPreferences>()
const savedRemote = ref<DeliveryPreferences>()
const busy = ref(false)
const remoteMessage = ref('')
const remoteError = ref(false)
const request = new AbortController()
const remoteDirty = computed(() => JSON.stringify(remote.value) !== JSON.stringify(savedRemote.value))
const query = useMonitorQuery('settings', 'notifications')
let refreshPending = false
function refreshPolicy() {
  if (busy.value) refreshPending = true
  else void syncRemote()
}
watch(() => query.value.get('tab'), tab => {
  if (tab === 'delivery' && remote.value?.stationSettings) refreshPolicy()
})

async function syncRemote(value?: DeliveryPreferences) {
  if (busy.value || !allows('notifications.manage')) return
  busy.value = true
  remoteMessage.value = ''
  remoteError.value = false
  try {
    const headers = new Headers({ 'X-Role': 'operator' })
    if (value) headers.set('Content-Type', 'application/json')
    const body = value && {
      channels: Object.fromEntries(channels.map(({ id }) => {
        const { enabled, address } = value.channels[id]
        return [id, { enabled, ...((id === 'email' || id === 'sms') && { address: address?.trim() ?? '' }) }]
      })),
      levels: [...value.levels].sort(), includeRecovery: value.includeRecovery,
    }
    const response = await apiFetch('/api/notifications/preferences', {
      method: value ? 'PUT' : 'GET', headers, body: body && JSON.stringify(body),
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(7000)]),
    })
    const data = await response.json().catch(() => null)
    if (!response.ok || !data) throw new Error(typeof data?.error === 'string' ? data.error : (value ? '未能保存订阅，请重试。' : '未能读取订阅设置，请重试。'))
    if (!value && remote.value && remoteDirty.value) {
      // A policy refresh changes availability, never the user's unsaved contacts or subscription choices.
      const draft = remote.value
      for (const { id } of channels) draft.channels[id].available = data.channels[id].available
      draft.stationSettings = data.stationSettings
      draft.effective = data.effective
    } else remote.value = data
    savedRemote.value = JSON.parse(JSON.stringify(data))
    if (value) remoteMessage.value = '已保存订阅设置。'
  } catch (error) {
    if (request.signal.aborted) return
    remoteError.value = true
    remoteMessage.value = error instanceof TypeError || error instanceof DOMException || !(error instanceof Error)
      ? '暂时无法连接通知设置，请重试。' : error.message
  } finally {
    busy.value = false
    if (refreshPending && !request.signal.aborted) {
      refreshPending = false
      void syncRemote()
    }
  }
}

onMounted(() => {
  stationPolicyEvents.addEventListener('change', refreshPolicy, { signal: request.signal })
  void syncRemote()
})
onBeforeUnmount(() => request.abort())
</script>

<template>
  <section class="business-surface notification-panel" aria-labelledby="remote-notifications-title">
    <header class="notification-section-heading">
      <h2 id="remote-notifications-title">站外订阅</h2>
      <p>{{ session?.mode === 'demo' ? '演示站 · ' : '' }}{{ remote?.stationSettings ? '受站点策略限制 · ' : '主平台开通渠道 · ' }}暂不发送站外消息</p>
    </header>
    <form v-if="remote" class="notification-form" @submit.prevent="syncRemote(remote)">
      <div v-if="remote.stationSettings && remote.effective && !remoteError" class="notification-feedback">
        <div>本站允许　{{ summarizeSettings(remote.stationSettings) }}</div>
        <div>已保存订阅的生效范围　{{ summarizeSettings(remote.effective) }}</div>
      </div>
      <div class="notification-channel-list" aria-label="站外通知渠道">
        <div v-for="channel in channels" :key="channel.id" class="notification-channel" :data-notification-channel="channel.id">
          <div class="notification-channel-name"><component :is="channel.icon" :size="18" aria-hidden="true" /><div>
            <strong>{{ channel.title }}</strong>
            <span :class="{ available: remote.channels[channel.id].available }">{{ remote.stationSettings
              ? (remote.channels[channel.id].available ? '本站允许' : '本站关闭')
              : (remote.channels[channel.id].available ? '已开通' : '待平台开通') }}</span>
          </div></div>
          <label v-if="'contact' in channel" class="notification-address">
            <span>{{ channel.contact }}</span>
            <input v-model="remote.channels[channel.id].address" :type="channel.type" :autocomplete="channel.type" :placeholder="channel.example" :maxlength="channel.id === 'email' ? 254 : 32" />
          </label>
          <label class="notification-check notification-subscribe"><input v-model="remote.channels[channel.id].enabled" type="checkbox" :aria-label="`订阅${channel.title}`" />订阅</label>
        </div>
      </div>
      <fieldset class="notification-choices">
        <legend>订阅内容</legend>
        <label v-for="level in levels" :key="level" class="notification-check">
          <input v-model="remote.levels" type="checkbox" :value="level" :aria-label="`订阅${alarmLevelNames[level]}告警`" />
          <span class="alarm-level-tag" :data-alarm-level="level">{{ alarmLevelNames[level] }}</span>
        </label>
        <label class="notification-check"><input v-model="remote.includeRecovery" type="checkbox" />恢复事件</label>
      </fieldset>
      <div class="notification-form-footer">
        <p v-if="remoteMessage" class="notification-feedback" :class="{ error: remoteError }" :role="remoteError ? 'alert' : 'status'">{{ remoteMessage }}</p>
        <button class="button primary" type="submit" :disabled="busy || !remoteDirty"><Save :size="15" aria-hidden="true" />{{ busy ? '正在保存…' : '保存订阅' }}</button>
      </div>
    </form>
    <div v-else class="notification-empty">
      <p :role="remoteError ? 'alert' : 'status'">{{ busy ? '正在读取订阅设置…' : remoteMessage }}</p>
      <button v-if="remoteError && !busy" class="button outline" type="button" @click="syncRemote()">重新加载</button>
    </div>
  </section>
</template>

<style scoped src="./notification-settings.css"></style>

