<script setup lang="ts">
import './business-page.css'
import { computed, ref } from 'vue'
import { ArrowLeft, ArrowRight, Eye, EyeOff, LockKeyhole, UserRound } from 'lucide-vue-next'
import { navigateTo, routeHref } from './navigation'
import { platformTitle, projectName } from './projectProfile'
import { accountDisplayName, session, updateSession } from './session'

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
    error.value = '本站尚未启用账号，请选择访客访问。'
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
  <component :is="sectionOnly ? 'div' : 'main'" class="account-access" :class="{ 'business-page': embedded && !sectionOnly, embedded, 'access-entry': !embedded }" :aria-labelledby="sectionOnly ? 'account-access-section' : 'account-access-title'">
    <header v-if="!embedded" class="access-masthead">
      <span class="access-brand">汇能智能</span>
      <span class="access-platform">{{ platformTitle }}</span>
      <span class="access-language" data-hn-language></span>
    </header>
    <header v-if="embedded && !sectionOnly" class="account-access-heading">
      <h1 id="account-access-title">{{ heading }}</h1>
    </header>
    <section class="account-access-panel" :class="{ 'business-surface': embedded }" :aria-labelledby="embedded ? 'account-access-section' : 'account-access-title'">
      <header class="account-access-panel-header">
        <h2 v-if="embedded" id="account-access-section">{{ mode === 'setup' ? '创建本站管理员' : '修改密码' }}</h2>
        <template v-else>
          <h1 id="account-access-title" :aria-label="heading">{{ mode === 'login' ? '账号登录' : heading }}</h1>
          <p v-if="projectName !== '汇能智能' && mode === 'login'" class="access-site">{{ projectName }}</p>
        </template>
        <p v-if="mode === 'setup'">{{ standalone ? '在本站创建首个管理员。密码至少 12 位。' : '创建后，本站所有用户都需登录。本机账号仅保存在当前浏览器。' }}</p>
        <p v-else-if="mode === 'login' && session?.mode === 'login' && session.canSetup">首次使用，请先创建本站管理员。</p>
        <p v-else-if="forced">请更新初始密码后继续使用。</p>
        <p v-else-if="mode === 'password'">{{ session?.user ? accountDisplayName(session.user) : '' }} · {{ session?.user?.username }} · {{ session?.user?.administrator ? '本站管理员' : '成员账号' }}</p>
      </header>
      <form class="account-access-form" :class="{ 'is-login': mode === 'login' }" @submit.prevent="submit">
        <div class="account-access-fields" :class="{ 'is-setup': mode === 'setup' }">
          <label v-if="mode !== 'password'" class="account-input"><span :class="{ 'sr-only': mode === 'login' }">账号</span>
            <input v-model.trim="username" autocomplete="username" autocapitalize="none" :spellcheck="false" :placeholder="mode === 'login' ? '请输入账号' : undefined" minlength="3" maxlength="40" pattern="[A-Za-z0-9][A-Za-z0-9._\-]{2,39}" title="以英文字母或数字开头，允许点、下划线和连字符" required />
            <UserRound v-if="mode === 'login'" :size="18" :stroke-width="1.6" aria-hidden="true" />
          </label>
          <label v-if="mode === 'setup'">姓名<input v-model.trim="name" autocomplete="name" maxlength="48" required /></label>
          <div class="password-input">
            <label for="access-password" class="account-input"><span :class="{ 'sr-only': mode === 'login' }">{{ mode === 'password' ? '当前密码' : '密码' }}</span>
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
        </div>
        <div v-if="mode === 'login' && (session?.canSetup || session?.mode === 'demo')" class="access-options">
          <a v-if="session.canSetup" class="access-setup" href="#/account-setup">{{ session.mode === 'demo' ? '启用本站账号' : '创建本站管理员' }}</a>
          <a v-if="session.mode === 'demo'" href="#/" class="access-demo">访客访问<ArrowRight :size="16" :stroke-width="1.75" aria-hidden="true" /></a>
        </div>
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
.account-access.access-entry {
  --access-ink: #f5f9ff;
  --access-subtle: #bbccdf;
  --access-accent: #80c5ff;
  --access-panel: rgb(10 29 53 / 79%);
  --access-edge: rgb(190 218 251 / 23%);
  --access-input: rgb(197 221 255 / 7%);
  --access-danger: #ffafa3;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto 1fr auto;
  height: 100dvh;
  color: var(--access-ink);
  background:
    linear-gradient(180deg, rgb(0 12 31 / 40%), transparent 30%, transparent 65%, rgb(0 11 27 / 76%)),
    url('/access-campus.webp') center 46% / cover no-repeat #09192f;
}
html[data-theme="light"] .account-access.access-entry {
  --access-ink: #102943;
  --access-subtle: #495f77;
  --access-accent: #095ab4;
  --access-panel: rgb(247 251 255 / 94%);
  --access-edge: rgb(95 119 147 / 37%);
  --access-input: rgb(255 255 255 / 80%);
  --access-danger: #ae2522;
}
.access-masthead {
  display: flex;
  align-items: center;
  gap: 20px;
  padding: max(env(safe-area-inset-top), clamp(24px, 4.8vh, 64px)) 4.5vw 0;
  line-height: 1.25;
  color: #fff;
}
.access-brand { flex: none; font-size: clamp(25px, 2vw, 32px); font-weight: 700; letter-spacing: .035em; }
.access-platform {
  padding-left: 20px;
  border-left: 1px solid rgb(229 243 255 / 46%);
  font-size: clamp(17px, 1.25vw, 21px);
  font-weight: 500;
  color: #e5f0ff;
}
.access-entry .account-access-panel {
  place-self: center end;
  width: min(100% - 32px, clamp(408px, 28vw, 460px));
  margin: 32px clamp(48px, 10vw, 240px) 32px 0;
  padding: clamp(36px, 2.6vw, 44px);
  border: 1px solid var(--access-edge);
  border-radius: 14px;
  background: var(--access-panel);
  backdrop-filter: blur(24px);
  box-shadow: 0 20px 60px rgb(1 11 29 / 28%), inset 0 1px rgb(255 255 255 / 6%);
}
.access-entry h1 { margin: 0; font-size: 26px; line-height: 1.4; font-weight: 650; color: inherit; }
.access-entry .account-access-panel p { color: var(--access-subtle); font-size: 14px; }
.access-entry .account-access-panel .account-access-error { color: var(--access-danger); }
.access-entry .account-access-form { margin-top: 24px; gap: 18px; }
.access-entry .account-access-fields { gap: 16px; }
.access-entry .account-access-fields label { gap: 6px; font-size: 14px; color: var(--access-subtle); }
.access-entry .account-access-fields input {
  padding-inline: 14px;
  min-height: 44px;
  border: 1px solid var(--access-edge);
  border-radius: 6px;
  background: var(--access-input);
  font-size: 15px;
  color: var(--access-ink);
  transition: border-color .16s, box-shadow .16s;
}
.access-entry .account-access-fields input::placeholder { color: var(--access-subtle); }
.access-entry .account-access-fields input:focus {
  outline: none;
  border-color: var(--access-accent);
  box-shadow: 0 0 0 3px rgb(63 156 255 / 18%);
}
.access-entry .is-login { margin-top: 30px; gap: 20px; }
.is-login .account-input, .is-login .password-input { position: relative; }
.is-login .sr-only { position: absolute; width: 1px; height: 1px; clip-path: inset(50%); overflow: hidden; }
.access-entry .is-login input { padding-left: 44px; min-height: 48px; }
.access-entry .is-login .password-input input { padding-right: 48px; }
.is-login .account-input svg { position: absolute; left: 15px; top: calc(50% - 9px); pointer-events: none; }
.is-login input:focus + svg { color: var(--access-accent); }
.reveal-password {
  display: grid;
  place-items: center;
  position: absolute;
  inset: 2px 2px 2px auto;
  width: 44px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--access-subtle);
  cursor: pointer;
}
.reveal-password:hover { color: var(--access-ink); }
.access-entry .account-access-actions .button { min-height: 44px; border-radius: 6px; padding-inline: 16px; font-size: 15px; }
.access-entry .is-login .button.primary { width: 100%; margin-top: 6px; min-height: 48px; font-size: 17px; letter-spacing: .18em; text-indent: .18em; }
.access-entry .button.primary { background: #1469df; color: #fff; border: 1px solid rgb(160 209 255 / 18%); }
.access-entry .button.primary:hover { background: #1b76eb; }
.access-entry .button.primary:active { background: #115bc2; }
.access-entry .button.outline { color: var(--access-ink); border-color: var(--access-edge); background: transparent; }
.access-entry .button.outline:hover { border-color: var(--access-accent); }
.access-entry :is(a, button):focus-visible { outline: 2px solid var(--access-accent); outline-offset: 3px; }
.access-options { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 12px; }
.access-options a { color: var(--access-subtle); text-decoration: none; font-size: 14px; line-height: 24px; }
.access-options .access-demo { display: inline-flex; align-items: center; gap: 6px; margin-left: auto; color: var(--access-accent); font-weight: 500; }
.access-filing {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 4px 24px;
  padding: 12px 12px max(22px, env(safe-area-inset-bottom));
  font-size: 12px;
}
.access-filing a { display: inline-flex; align-items: center; gap: 5px; line-height: 20px; color: #c4d4e5; text-decoration: none; }
.access-options a:hover, .access-filing a:hover { text-decoration: underline; text-underline-offset: 4px; }
@media (max-width: 960px) {
  .access-entry .account-access-panel { margin-right: 5vw; }
}
@media (max-width: 760px) {
  .account-access.access-entry { background-position: center, 17% center; }
  .access-masthead { gap: 12px; padding-inline: 6vw; }
  .access-brand { font-size: 22px; }
  .access-platform { padding-left: 12px; font-size: 15px; }
  .access-entry .account-access-panel { justify-self: center; margin: 28px 0; padding: 28px 24px; }
  .access-entry h1 { font-size: 23px; }
  .access-entry .account-access-fields input { font-size: 16px; }
  .access-entry .account-access-form { margin-top: 20px; gap: 16px; }
  .access-entry .account-access-fields { gap: 12px; }
  .access-filing { padding-bottom: max(14px, env(safe-area-inset-bottom)); }
}
@media (max-width: 360px), (max-height: 560px) {
  .access-masthead { gap: 10px; padding-top: max(16px, env(safe-area-inset-top)); }
  .access-brand { font-size: 20px; }
  .access-platform { padding-left: 10px; font-size: 14px; }
  .access-entry .account-access-panel { padding: 20px 18px; margin-block: 18px; }
  .access-entry .account-access-actions .button { padding-inline: 10px; font-size: 14px; }
  .access-options a { font-size: 13px; }
}
@media (min-width: 660px) and (max-height: 500px) {
  .account-access.access-entry {
    grid-template-columns: 1fr minmax(340px, min(51vw, 408px));
    grid-template-rows: 1fr auto;
    padding-inline: 4vw;
    gap: 0 16px;
    background-position: center;
  }
  .access-masthead { align-self: start; flex-wrap: wrap; padding: 14px 0; }
  .access-entry .account-access-panel { grid-area: 1 / 2 / 3; margin: 12px 0; padding: 18px 22px; width: 100%; }
  .access-entry .account-access-form { margin-top: 14px; gap: 12px; }
  .access-entry h1 { font-size: 21px; }
  .access-entry .account-access-fields { gap: 10px; }
  .access-entry .account-access-fields input, .access-entry .is-login .button.primary { min-height: 44px; margin: 0; }
  .access-entry form:not(.is-login) .account-access-fields:not(.is-setup) label { grid-template-columns: 64px 1fr; align-items: center; }
  .access-filing { align-items: flex-start; flex-direction: column; padding: 10px 0 14px; }
}
@container account-panel (min-width: 600px) {
  .embedded .account-access-fields.is-setup { grid-template-columns: repeat(2, minmax(0, 1fr)); max-width: 652px; }
}
</style>
