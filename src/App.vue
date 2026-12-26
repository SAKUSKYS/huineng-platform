<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, watch } from 'vue'
import AccountAccess from './AccountAccess.vue'
import Workbench from './Workbench.vue'
import { navigateTo, useNavigation } from './navigation'
import { platformTitle, projectName } from './projectProfile'
import { refreshSession, session, sessionError } from './session'
import './industrial.css'

document.title = `${projectName} · ${platformTitle}`
const location = useNavigation()
const loginEntry = computed(() => location.value.hash.split('?')[0] === '#/login')
watch([loginEntry, () => session.value?.mode], ([entry, mode]) => {
  if (entry && mode === 'authenticated') navigateTo('#/', { replace: true })
}, { immediate: true })

const workbenchKey = computed(() => {
  const user = session.value?.user
  const scope = Array.isArray(user?.siteScope) ? [...user.siteScope].sort() : 'all'
  return user ? JSON.stringify([user.id, user.administrator, [...user.permissions].sort(), scope]) : 'demo'
})
watch(() => session.value?.mode, (mode, previous) => {
  if (mode === 'login' && previous === 'authenticated') navigateTo('#/', { replace: true })
})

let lastSessionCheck = -Infinity
function checkVisible() {
  const now = performance.now()
  if (document.hidden || now - lastSessionCheck < 500) return
  lastSessionCheck = now
  void refreshSession()
}

let sessionTimer: number | undefined
onMounted(() => {
  lastSessionCheck = performance.now()
  void refreshSession()
  sessionTimer = window.setInterval(checkVisible, 15_000)
  document.addEventListener('visibilitychange', checkVisible)
  window.addEventListener('hashchange', checkVisible)
})
onBeforeUnmount(() => {
  window.clearInterval(sessionTimer)
  document.removeEventListener('visibilitychange', checkVisible)
  window.removeEventListener('hashchange', checkVisible)
})
</script>

<template>
  <AccountAccess v-if="session?.mode === 'login' && session.canSetup && location.route === 'account-setup'" key="first-setup" mode="setup" standalone />
  <AccountAccess v-else-if="session?.mode === 'login' || (session?.mode === 'demo' && loginEntry)" key="login" mode="login" />
  <AccountAccess v-else-if="session?.user?.mustChangePassword" mode="password" forced />
  <Workbench v-else-if="session" :key="workbenchKey" />
  <main v-else class="session-status">
    <p :role="sessionError ? 'alert' : 'status'">{{ sessionError || '正在检查登录状态…' }}</p>
    <button v-if="sessionError" class="button outline" type="button" @click="refreshSession">重试</button>
  </main>
</template>

<style scoped>
.session-status { display: flex; align-items: center; justify-content: center; gap: 8px; min-height: 100dvh; }
</style>
