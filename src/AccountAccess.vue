<script setup lang="ts">
import './business-page.css'
import { computed, ref } from 'vue'
import { ArrowLeft, Eye, EyeOff, LockKeyhole, UserRound } from 'lucide-vue-next'
import { navigateTo, routeHref } from './navigation'
import { platformTitle, projectName } from './projectProfile'
import { session, updateSession } from './session'

const props = defineProps<{ mode: 'login' | 'setup' | 'password'; forced?: boolean; sectionOnly?: boolean; standalone?: boolean }>()
const showPassword = ref(false)
const username = ref('')
const name = ref('')
const password = ref('')
const nextPassword = ref('')
const confirmation = ref('')
const busy = ref(false)
const error = ref('')
const feedback = ref('')
const heading = computed(() => ({ login: '登录汇能智能', setup: '启用账号管理', password: props.forced ? '修改密码' : '个人账号' })[props.mode])
const embedded = computed(() => (props.mode === 'setup' && !props.standalone) || (props.mode === 'password' && !props.forced))

async function submit() {
  if (busy.value) return
  error.value = ''
  feedback.value = ''
  if (props.mode === 'login' && session.value?.mode === 'demo') {
    error.value = '本站尚未启用账号，可直接进入演示站。'
    return
  }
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
    showPassword.value = false
    busy.value = false
  }
}
</script>

<template>
  <component :is="sectionOnly ? 'div' : 'main'" class="account-access" :class="{ 'business-page': embedded && !sectionOnly, embedded }" :aria-labelledby="sectionOnly ? 'account-access-section' : 'account-access-title'">
    <header v-if="!embedded" class="access-landscape">
      <span class="access-brand">汇能智能</span>
      <div class="access-project">
        <span v-if="projectName !== '汇能智能'">{{ projectName }}</span>
        <strong>{{ platformTitle }}</strong>
      </div>
    </header>
    <header v-if="embedded && !sectionOnly" class="account-access-heading">
      <h1 id="account-access-title">{{ heading }}</h1>
    </header>
    <section class="account-access-panel" :class="{ 'business-surface': embedded }" :aria-labelledby="embedded ? 'account-access-section' : 'account-access-title'">
      <header class="account-access-panel-header">
        <h2 v-if="embedded" id="account-access-section">{{ mode === 'setup' ? '创建本站管理员' : '修改密码' }}</h2>
        <template v-else>
          <h1 id="account-access-title">{{ heading }}</h1>
        </template>
        <p v-if="mode === 'setup'">{{ standalone ? '在本站创建首个管理员。密码至少 12 位。' : '创建后，本站所有用户都需登录。演示账号仅保存在当前浏览器。' }}</p>
        <p v-else-if="mode === 'login' && session?.mode === 'login' && session.canSetup">首次使用，请先创建本站管理员。</p>
        <p v-else-if="forced">请更新初始密码后继续使用。</p>
        <p v-else-if="mode === 'password'">{{ session?.user?.name }} · {{ session?.user?.username }} · {{ session?.user?.administrator ? '本站管理员' : '成员账号' }}</p>
      </header>
      <form class="account-access-form" @submit.prevent="submit">
        <div class="account-access-fields" :class="{ 'is-setup': mode === 'setup' }">
          <label v-if="mode !== 'password'" class="account-input">账号
            <input v-model.trim="username" autocomplete="username" autocapitalize="none" :spellcheck="false" :placeholder="mode === 'login' ? '请输入账号' : undefined" minlength="3" maxlength="40" pattern="[A-Za-z0-9][A-Za-z0-9._\-]{2,39}" title="以英文字母或数字开头，允许点、下划线和连字符" required />
            <UserRound v-if="mode === 'login'" :size="18" :stroke-width="1.6" aria-hidden="true" />
          </label>
          <label v-if="mode === 'setup'">姓名<input v-model.trim="name" autocomplete="name" maxlength="48" required /></label>
          <div class="password-input">
            <label for="access-password" class="account-input">{{ mode === 'password' ? '当前密码' : '密码' }}
              <input id="access-password" v-model="password" :type="showPassword ? 'text' : 'password'" :placeholder="mode === 'login' ? '请输入密码' : undefined" :autocomplete="mode === 'setup' ? 'new-password' : 'current-password'" :minlength="mode === 'setup' ? 12 : undefined" maxlength="128" required />
              <LockKeyhole v-if="mode === 'login'" :size="18" :stroke-width="1.6" aria-hidden="true" />
            </label>
            <button v-if="mode === 'login'" type="button" class="reveal-password" :aria-label="showPassword ? '隐藏密码' : '显示密码'" aria-controls="access-password" @click="showPassword = !showPassword">
              <component :is="showPassword ? EyeOff : Eye" :size="18" :stroke-width="1.6" aria-hidden="true" />
            </button>
          </div>
          <label v-if="mode === 'password'">新密码<input v-model="nextPassword" type="password" autocomplete="new-password" minlength="12" maxlength="128" required /></label>
          <label v-if="mode !== 'login'">确认密码<input v-model="confirmation" type="password" autocomplete="new-password" minlength="12" maxlength="128" required /></label>
        </div>
        <p v-if="error" class="account-access-error" role="alert">{{ error }}</p>
        <p v-if="feedback" role="status">{{ feedback }}</p>
        <div class="account-access-actions">
          <a v-if="mode === 'setup'" class="button outline" :href="standalone ? '#/login' : '#/accounts'"><ArrowLeft :size="14" :stroke-width="1.5" aria-hidden="true" />{{ standalone ? '返回登录' : '返回账号管理' }}</a>
          <button v-if="forced" class="button outline" type="button" @click="updateSession('/logout', {}).catch(() => error = '暂时无法退出，请重试。')">退出登录</button>
          <button :disabled="busy" type="submit" class="button primary">{{ busy ? '请稍候…' : mode === 'login' ? '登录' : mode === 'setup' ? '创建管理员' : '保存新密码' }}</button>
          <a v-if="mode === 'login' && session?.mode === 'demo'" class="button outline" href="#/">进入演示站</a>
        </div>
        <a v-if="mode === 'login' && session?.canSetup" class="access-setup" href="#/account-setup">{{ session.mode === 'demo' ? '启用本站账号' : '创建本站管理员' }}</a>
      </form>
    </section>
    <footer v-if="!embedded" class="access-filing">
      <a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">浙ICP备2026111753号-2</a>
      <a href="https://beian.mps.gov.cn/#/query/webSearch?code=33038202005207" target="_blank" rel="noopener noreferrer"><img src="/gongan.png" width="16" height="16" alt="" />浙公网安备33038202005207号</a>
    </footer>
  </component>
</template>

<style scoped>
.account-access { min-height: 0; overflow: auto; color: var(--theme-text); }
.account-access-heading { margin-block-end: var(--business-section-gap); }
.embedded .account-access-panel { overflow: hidden; container: account-panel / inline-size; }
.embedded .account-access-panel-header { padding: var(--business-header-space); border-block-end: 1px solid var(--business-rule); background: var(--theme-surface-muted); }
.account-access-panel-header h2 { margin: 0; font-size: 16px; font-weight: 650; }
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
.account-access:not(.embedded) {
  --access-bg: #101b2a;
  --access-text: #f2f6fc;
  --access-label: #b0c0d3;
  --access-border: #41536a;
  --access-accent: #85baff;
  display: grid;
  grid-template-columns: minmax(0, 1fr) clamp(448px, 41vw, 820px);
  grid-template-rows: 1fr auto;
  height: 100dvh;
  background: var(--access-bg);
  color: var(--access-text);
}
html[data-theme="light"] .account-access:not(.embedded) {
  --access-bg: #fff;
  --access-text: #132c48;
  --access-label: #50637a;
  --access-border: #b7c6d5;
  --access-accent: #165ebc;
}
.access-landscape {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: clamp(32px, 4vw, 80px) clamp(32px, 5vw, 96px) clamp(56px, 10vh, 124px);
  background: linear-gradient(180deg, #0d1d3d66, transparent 35%, transparent 52%, #051429a8), url('/glass-v2-wind.jpg') 73% 50% / cover;
  color: white;
}
.access-brand { font-size: clamp(22px, 1.65vw, 32px); letter-spacing: .06em; font-weight: 700; }
.access-project { display: grid; gap: 12px; overflow-wrap: anywhere; }
.access-project span { font-size: clamp(16px, 1.4vw, 26px); }
.access-project strong { font-size: clamp(32px, 3.2vw, 64px); line-height: 1.25; letter-spacing: .04em; }
.account-access:not(.embedded) .account-access-panel { width: min(100% - 80px, 376px); place-self: center; padding: 48px 0; }
.account-access:not(.embedded) h1 { margin: 0; font-size: 30px; font-weight: 650; line-height: 1.35; }
.account-access:not(.embedded) .account-access-form { margin-top: 36px; gap: 20px; }
.account-access:not(.embedded) .account-access-fields { gap: 20px; }
.account-access:not(.embedded) label { gap: 8px; font-size: 14px; font-weight: 500; }
.account-access:not(.embedded) input {
  height: 46px;
  background: transparent;
  border: 1px solid var(--access-border);
  border-radius: 5px;
  font-size: 15px;
  padding: 0 14px;
}
.account-access:not(.embedded) input::placeholder { color: var(--access-label); opacity: .82; }
.account-access:not(.embedded) input:focus { outline: 2px solid var(--access-accent); outline-offset: -1px; }
.account-input, .password-input { position: relative; }
.account-access .account-input:has(svg) input { padding-inline: 42px; }
.account-input svg { position: absolute; inset: auto auto 14px 14px; color: var(--access-label); pointer-events: none; }
.reveal-password {
  position: absolute; inset: auto 1px 1px auto; display: grid; place-items: center;
  width: 44px; height: 44px; padding: 0; color: var(--access-label); background: none; border: 0;
}
.reveal-password:hover { color: var(--access-accent); }
.password-input input::-ms-reveal { display: none; }
.account-access:not(.embedded) .account-access-actions { flex-direction: column; align-items: stretch; gap: 12px; margin-top: 8px; }
.account-access:not(.embedded) .button { height: 46px; border-radius: 5px; font-size: 15px; }
.account-access:not(.embedded) .button.primary { order: -1; background: #226acc; border-color: #226acc; color: white; }
.account-access:not(.embedded) .button.primary:hover { background: #175dbd; }
.account-access:not(.embedded) .button.outline { background: transparent; color: var(--access-text); border-color: var(--access-border); }
.account-access:not(.embedded) .button.outline:hover { border-color: var(--access-accent); }
.access-setup { justify-self: center; color: var(--access-accent); font-size: 14px; text-decoration: none; }
.access-filing { grid-column: 1 / -1; display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 4px 24px; padding: 14px 12px max(14px, env(safe-area-inset-bottom)); font-size: 12px; }
.access-filing a { display: inline-flex; align-items: center; gap: 5px; line-height: 20px; color: var(--access-label); text-decoration: none; }
.access-setup:hover, .access-filing a:hover { text-decoration: underline; }
@media (max-width: 800px) {
  .account-access:not(.embedded) { grid-template-columns: 100%; grid-template-rows: auto 1fr auto; }
  .access-landscape { min-height: clamp(136px, 24dvh, 224px); padding: 20px 24px; background-position: 74% 49%; }
  .access-brand { font-size: 18px; }
  .access-project { gap: 4px; }
  .access-project span { font-size: 14px; }
  .access-project strong { font-size: clamp(22px, 5.8vw, 30px); }
  .account-access:not(.embedded) .account-access-panel { width: min(100% - 48px, 400px); padding: 28px 0; }
  .account-access:not(.embedded) h1 { font-size: 24px; }
  .account-access:not(.embedded) .account-access-form { gap: 14px; margin-top: 20px; }
  .account-access:not(.embedded) .account-access-fields { gap: 14px; }
  .account-access:not(.embedded) input { font-size: 16px; }
}
@container account-panel (min-width: 600px) {
  .embedded .account-access-fields.is-setup { grid-template-columns: repeat(2, minmax(0, 1fr)); max-width: 652px; }
}
</style>
