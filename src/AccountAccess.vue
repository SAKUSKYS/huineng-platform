<script setup lang="ts">
import './business-page.css'
import { computed, ref } from 'vue'
import { ArrowLeft, LockKeyhole } from 'lucide-vue-next'
import { navigateTo, routeHref } from './navigation'
import { session, updateSession } from './session'

const props = defineProps<{ mode: 'login' | 'setup' | 'password'; forced?: boolean; sectionOnly?: boolean }>()
const username = ref('')
const name = ref('')
const password = ref('')
const nextPassword = ref('')
const confirmation = ref('')
const busy = ref(false)
const error = ref('')
const feedback = ref('')
const heading = computed(() => ({ login: '登录汇能智能', setup: '启用账号管理', password: props.forced ? '修改密码' : '个人账号' })[props.mode])
const embedded = computed(() => props.mode === 'setup' || (props.mode === 'password' && !props.forced))

async function submit() {
  if (busy.value) return
  error.value = ''
  feedback.value = ''
  if (props.mode !== 'login' && confirmation.value !== (props.mode === 'setup' ? password.value : nextPassword.value)) {
    error.value = '两次输入的密码不一致。'
    return
  }
  busy.value = true
  try {
    if (props.mode === 'login') await updateSession('/login', { username: username.value, password: password.value })
    else if (props.mode === 'setup') {
      await updateSession('/setup', { username: username.value, name: name.value, password: password.value })
      navigateTo(routeHref('accounts'), { replace: true })
    } else {
      await updateSession('/password', { currentPassword: password.value, newPassword: nextPassword.value })
      feedback.value = '密码已更新。'
    }
    password.value = nextPassword.value = confirmation.value = ''
  } catch (cause) {
    error.value = cause instanceof TypeError || cause instanceof DOMException || !(cause instanceof Error)
      ? '暂时无法连接账号服务，请重试。' : cause.message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <component :is="sectionOnly ? 'div' : 'main'" class="account-access" :class="{ 'business-page': embedded && !sectionOnly, embedded }" :aria-labelledby="sectionOnly ? 'account-access-section' : 'account-access-title'">
    <header v-if="embedded && !sectionOnly" class="account-access-heading">
      <h1 id="account-access-title">{{ heading }}</h1>
    </header>
    <section class="account-access-panel" :class="{ 'business-surface': embedded }" :aria-labelledby="embedded ? 'account-access-section' : 'account-access-title'">
      <header class="account-access-panel-header">
        <h2 v-if="embedded" id="account-access-section">{{ mode === 'setup' ? '创建本站管理员' : '修改密码' }}</h2>
        <template v-else>
          <div class="account-access-brand">汇能智能 <span>配电监测平台</span></div>
          <h1 id="account-access-title"><LockKeyhole :size="20" aria-hidden="true" />{{ heading }}</h1>
        </template>
        <p v-if="mode === 'setup'">创建后，本站所有用户都需登录。演示账号仅保存在当前浏览器。</p>
        <p v-else-if="forced">请更新初始密码后继续使用。</p>
        <p v-else-if="mode === 'password'">{{ session?.user?.name }} · {{ session?.user?.username }} · {{ session?.user?.administrator ? '本站管理员' : '成员账号' }}</p>
      </header>
      <form class="account-access-form" @submit.prevent="submit">
        <div class="account-access-fields" :class="{ 'is-setup': mode === 'setup' }">
          <label v-if="mode !== 'password'">账号<input v-model.trim="username" autocomplete="username" minlength="3" maxlength="40" pattern="[A-Za-z0-9][A-Za-z0-9._\-]{2,39}" title="以英文字母或数字开头，允许点、下划线和连字符" required /></label>
          <label v-if="mode === 'setup'">姓名<input v-model.trim="name" autocomplete="name" maxlength="48" required /></label>
          <label>{{ mode === 'password' ? '当前密码' : '密码' }}
            <input v-model="password" type="password" :autocomplete="mode === 'setup' ? 'new-password' : 'current-password'" :minlength="mode === 'setup' ? 12 : undefined" maxlength="128" required />
          </label>
          <label v-if="mode === 'password'">新密码<input v-model="nextPassword" type="password" autocomplete="new-password" minlength="12" maxlength="128" required /></label>
          <label v-if="mode !== 'login'">确认密码<input v-model="confirmation" type="password" autocomplete="new-password" minlength="12" maxlength="128" required /></label>
        </div>
        <p v-if="error" class="account-access-error" role="alert">{{ error }}</p>
        <p v-if="feedback" role="status">{{ feedback }}</p>
        <div class="account-access-actions">
          <a v-if="mode === 'setup'" class="button outline" href="#/accounts"><ArrowLeft :size="14" :stroke-width="1.5" aria-hidden="true" />返回账号管理</a>
          <button v-if="forced" class="button outline" type="button" @click="updateSession('/logout', {}).catch(() => error = '暂时无法退出，请重试。')">退出登录</button>
          <button :disabled="busy" type="submit" class="button primary">{{ busy ? '请稍候…' : mode === 'login' ? '登录' : mode === 'setup' ? '创建管理员' : '保存新密码' }}</button>
        </div>
      </form>
    </section>
  </component>
</template>

<style scoped>
.account-access { min-height: 0; overflow: auto; color: var(--theme-text); }
.account-access:not(.embedded) { display: grid; justify-items: center; align-items: safe center; height: 100dvh; padding: 16px; background: var(--theme-bg); }
.account-access:not(.embedded) .account-access-panel { width: min(100%, 424px); padding: 24px; border: 1px solid var(--theme-border); background: var(--theme-surface); border-radius: var(--shape-component-radius, 12px); }
.account-access-heading { margin-block-end: var(--business-section-gap); }
.embedded .account-access-panel { overflow: hidden; container: account-panel / inline-size; }
.embedded .account-access-panel-header { padding: var(--business-header-space); border-block-end: 1px solid var(--business-rule); background: var(--theme-surface-muted); }
.account-access-panel-header h2 { margin: 0; font-size: 16px; font-weight: 650; }
.account-access-brand { margin-block-end: 16px; font-size: 15px; font-weight: 650; }
.account-access-brand span { margin-inline-start: 4px; color: var(--theme-text-muted); font-size: 12px; font-weight: 400; }
.account-access:not(.embedded) h1 { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 20px; }
.account-access-panel p { margin-block: 8px 0; color: var(--theme-text-muted); line-height: 1.5; }
.embedded .account-access-panel-header p { margin-block-start: 3px; font-size: 13px; }
.account-access-form { display: grid; gap: 12px; margin-block-start: 16px; }
.embedded .account-access-form { margin: 0; padding: 12px; }
.account-access-fields { display: grid; gap: 12px; }
.embedded .account-access-fields { max-width: 320px; }
.account-access-form label { display: grid; gap: 4px; min-width: 0; }
.account-access-form input { width: 100%; min-width: 0; min-height: 36px; padding-inline: 8px; border: 1px solid var(--theme-input-border); border-radius: var(--shape-component-radius, 8px); background: var(--theme-surface); color: inherit; }
.embedded .account-access-form input { border-radius: var(--business-control-radius); }
.account-access-form p { margin: 0; }
.account-access-form .account-access-error { color: var(--theme-danger); }
.account-access-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; }
.embedded .account-access-actions { justify-content: flex-start; padding-block-start: 8px; border-block-start: 1px solid var(--business-rule); }
@container account-panel (min-width: 600px) {
  .embedded .account-access-fields.is-setup { grid-template-columns: repeat(2, minmax(0, 1fr)); max-width: 652px; }
}
</style>
