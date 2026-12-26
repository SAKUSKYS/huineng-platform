<script setup lang="ts">
import { computed, inject, ref } from 'vue'
import { Bell, Save, Volume2 } from 'lucide-vue-next'
import { alarmLevelNames } from './alarmLevels'
import { popupDurations, popupSettingsKey, writePopupPreferences, type PopupDuration } from './popupPreferences'

const settings = inject(popupSettingsKey)!
const { preferences, previewPopup, previewSound } = settings
const local = ref({ ...preferences.value, levels: [...preferences.value.levels] })
const localMessage = ref('')
const localError = ref(false)
const levels = [3, 2, 1] as const
const durationLabels: Record<PopupDuration, string> = {
  auto: '自动（10／15 秒）', '5': '5 秒', '10': '10 秒', '15': '15 秒', '30': '30 秒', manual: '手动关闭',
}
const normalized = computed(() => ({ ...local.value, levels: [...local.value.levels].sort() }))
const localDirty = computed(() => JSON.stringify(normalized.value) !== JSON.stringify(preferences.value))

function saveLocal() {
  const value = normalized.value
  localError.value = !writePopupPreferences(value)
  if (!localError.value) preferences.value = value
  localMessage.value = localError.value ? '浏览器无法保存设置，请检查存储权限后重试。' : '已保存本机设置。'
}

async function trySound() {
  if (local.value.volume === 0) {
    localError.value = false
    localMessage.value = '音量为 0%，已静音。'
    return
  }
  localError.value = !await previewSound(local.value.volume)
  localMessage.value = localError.value ? '当前浏览器无法播放提示音。' : ''
}
</script>

<template>
  <section class="business-surface notification-panel" aria-labelledby="local-notifications-title">
    <header class="notification-section-heading">
      <h2 id="local-notifications-title">本机提醒</h2>
    </header>
    <form class="notification-form" @submit.prevent="saveLocal" @input="localMessage = ''; localError = false">
      <div class="notification-local-rows">
        <div class="notification-local-setting">
          <label class="notification-local-option"><Bell :size="16" aria-hidden="true" /><span>角落弹窗</span><input v-model="local.enabled" type="checkbox" role="switch" aria-label="角落弹窗" /></label>
          <div class="notification-popup-controls">
            <label>弹窗停留时间
              <select v-model="local.duration" aria-label="弹窗停留时间" aria-describedby="notification-pause">
                <option v-for="duration in popupDurations" :key="duration" :value="duration">{{ durationLabels[duration] }}</option>
              </select>
            </label>
            <label>弹窗位置
              <select v-model="local.position" aria-label="弹窗位置">
                <option value="auto">随屏幕自动</option><option value="top">右上角</option><option value="bottom">右下角</option>
              </select>
            </label>
          </div>
          <p id="notification-pause" class="notification-feedback">悬停或聚焦时暂停</p>
        </div>
        <div class="notification-local-setting">
          <label class="notification-local-option"><Volume2 :size="16" aria-hidden="true" /><span>提示音</span><input v-model="local.soundEnabled" type="checkbox" role="switch" aria-label="提示音" /></label>
          <div class="notification-sound-preview">
            <label class="notification-volume"><span>提示音音量</span><input v-model.number="local.volume" type="range" min="0" max="100" step="5" aria-label="提示音音量" :aria-valuetext="`${local.volume}%`" :style="{ '--notification-volume': `${local.volume}%` }" /><output>{{ local.volume }}%</output></label>
            <button class="button outline" type="button" @click="trySound"><Volume2 :size="14" aria-hidden="true" />试听</button>
          </div>
        </div>
      </div>
      <fieldset class="notification-choices">
        <legend>提醒内容</legend>
        <label v-for="level in levels" :key="level" class="notification-check">
          <input v-model="local.levels" type="checkbox" :value="level" :aria-label="`${alarmLevelNames[level]}本机提醒`" />
          <span class="alarm-level-tag" :data-alarm-level="level">{{ alarmLevelNames[level] }}</span>
        </label>
        <label class="notification-check"><input v-model="local.includeRecovery" type="checkbox" />恢复事件</label>
      </fieldset>
      <div class="notification-preview" role="group" aria-label="本机预览">
        <button v-for="level in levels" :key="level" class="button outline" type="button" :data-alarm-level="level" @click="previewPopup(level, local)">
          <i aria-hidden="true" />试弹{{ alarmLevelNames[level] }}
        </button>
      </div>
      <div class="notification-form-footer">
        <p v-if="localMessage" class="notification-feedback" :class="{ error: localError }" :role="localError ? 'alert' : 'status'">{{ localMessage }}</p>
        <button class="button primary" type="submit" :disabled="!localDirty"><Save :size="15" aria-hidden="true" />保存本机设置</button>
      </div>
    </form>
  </section>
</template>

<style scoped src="./notification-settings.css"></style>
