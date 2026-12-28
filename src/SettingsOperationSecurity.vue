<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { Check, KeyRound, Mail, MessageSquare, RefreshCw, ShieldCheck, Smartphone } from 'lucide-vue-next'
import { dismissModal } from './dialogMotion'
import OpsDialog from './OpsDialog.vue'
import { securityMessage, securityRequest, type SecurityAction, type SecurityProfile, type TemplateCandidate } from './operationSecurity'
import { session, accountDisplayName } from './session'

type Editor = 'password' | 'phone' | 'method'
const editors = [
  { key: 'password', label: '操作密码', icon: KeyRound },
  { key: 'phone', label: '验证手机', icon: Smartphone },
  { key: 'method', label: '验证方式', icon: ShieldCheck },
] as const
const templates = [
  { key: 'controlSms', label: '操作验证码', icon: MessageSquare },
  { key: 'alarmSms', label: '告警短信', icon: MessageSquare },
  { key: 'recoverySms', label: '恢复短信', icon: MessageSquare },
  { key: 'alarmEmail', label: '告警邮件', icon: Mail },
  { key: 'recoveryEmail', label: '恢复邮件', icon: Mail },
] as const
const chosen = ref<typeof templates[number]['key']>('controlSms')
const profile = shallowRef<SecurityProfile>()
const preview = computed(() => profile.value?.templates[chosen.value])
const candidate = shallowRef<TemplateCandidate>()
const controlAccepted = ref(false)
const syncStatus = ref('')
const fields = [
  { key:'signature', label:'短信签名' }, { key:'templateId', label:'模板编号' },
  { key:'subject', label:'邮件主题' }, { key:'body', label:'正文' },
] as const
const changes = computed(() => {
  const installed = profile.value?.templates
  const published = candidate.value?.templates
  if (!installed || !published) return []
  return templates.map(item => ({
    ...item, rows:fields.filter(({ key }) => installed[item.key][key] !== published[item.key][key]).map(field => ({
      ...field, current:installed[item.key][field.key], incoming:published[item.key][field.key],
    })),
  })).filter(item => item.rows.length)
})
const editor = ref<Editor>()
const passwordForm = ref<HTMLFormElement>()
const current = ref('')
const next = ref('')
const confirm = ref('')
const phone = ref('')
const smsCode = ref('')
const challenge = ref('')
const expires = ref(0)
const now = ref(Date.now())
const resendAt = ref({ binding: 0, current: 0 })
const pendingPhone = ref(false)
const busy = ref(false)
const failure = ref('')
const result = ref('')
const smsActive = computed(() => profile.value?.method === 'sms')
const needsCurrent = computed(() => smsActive.value && editor.value !== 'password' && !pendingPhone.value)
const codeValid = computed(() => challenge.value && seconds.value > 0 && /^\d{6}$/.test(smsCode.value))
const seconds = computed(() => Math.max(0, Math.ceil((expires.value - now.value) / 1000)))
const cooling = computed(() => Math.max(0, Math.ceil((resendAt.value[needsCurrent.value ? 'current' : 'binding'] - now.value) / 1000)))
const currentRequired = computed(() => editor.value !== 'password' || profile.value?.passwordSet || profile.value?.loginRequired)
const currentLabel = computed(() => profile.value?.passwordSet ? '原操作密码' : '登录密码')
const passwordIssue = computed(() => {
  if (!next.value) return ''
  if (!next.value.trim()) return '操作密码不能全为空格'
  if (current.value === next.value) return '新操作密码不能与' + currentLabel.value + '相同'
  return ''
})
const mismatched = computed(() => !!confirm.value && next.value !== confirm.value)
const phoneReady = computed(() => /^\+?[0-9]{7,15}$/.test(phone.value))
const smsStatus = computed(() => profile.value?.smsReady ? '短信服务已开通' : profile.value?.loginRequired ? '短信服务未开通' : '短信验证需本站账号')
const ready = computed(() => {
  if (busy.value || !profile.value?.canConfigure) return false
  if (pendingPhone.value) return !!codeValid.value
  if (currentRequired.value && !current.value) return false
  if (editor.value === 'password') return !passwordIssue.value && Array.from(next.value).length >= 8 && next.value === confirm.value
  if (!profile.value.passwordSet || !profile.value.smsReady || (needsCurrent.value && !codeValid.value)) return false
  if (editor.value === 'phone') return phoneReady.value && now.value >= resendAt.value.binding
  return !!profile.value.phone
})
const state = computed(() => ({
  password: profile.value?.passwordSet ? '已设置' : '未设置',
  phone: profile.value?.phone || '未绑定',
  method: !profile.value?.passwordSet ? '待设置' : smsActive.value ? '短信验证码' : '操作密码',
}))
const buttons = computed(() => ({
  password: profile.value?.passwordSet ? '修改密码' : '设置密码',
  phone: profile.value?.phone ? '更换手机' : '绑定手机',
  method: smsActive.value ? '使用操作密码' : '使用短信验证',
}))
const submitLabel = computed(() => {
  if (busy.value) return '处理中…'
  if (editor.value === 'password') return '保存操作密码'
  if (editor.value === 'method') return '确认切换'
  if (pendingPhone.value) return '确认绑定'
  const wait = Math.ceil((resendAt.value.binding - now.value) / 1000)
  return wait > 0 ? wait + ' 秒后重发' : '发送验证码'
})
let timer: number | undefined
let disposed = false
function reset(to?: Editor) {
  passwordForm.value?.reset()
  current.value = next.value = confirm.value = phone.value = smsCode.value = challenge.value = ''
  candidate.value = undefined
  controlAccepted.value = false
  failure.value = result.value = syncStatus.value = ''
  pendingPhone.value = false
  expires.value = 0
  editor.value = to
}
function choose(key: Editor) {
  if (!busy.value) reset(editor.value === key ? undefined : key)
}
async function perform(input?: SecurityAction) {
  if (busy.value) return
  failure.value = result.value = syncStatus.value = ''
  busy.value = true
  if (input?.action !== 'currentSend') current.value = next.value = confirm.value = ''
  smsCode.value = ''
  let opener: HTMLButtonElement | undefined
  try {
    const data = await securityRequest(input)
    if (disposed) return
    if (input?.action === 'password') {
      const dialog = passwordForm.value?.closest('dialog')
      opener = dialog?.closest('.op-settings')?.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]') ?? undefined
      await dismissModal(dialog ?? undefined)
      if (disposed) return
    }
    const { challengeId, expiresIn, candidate:publication, ...safe } = data
    profile.value = safe
    if (input?.action === 'bindSend' || input?.action === 'currentSend') {
      challenge.value = challengeId!
      expires.value = Date.now() + expiresIn! * 1000
      pendingPhone.value = input.action === 'bindSend'
      resendAt.value[pendingPhone.value ? 'binding' : 'current'] = Date.now() + 60_000
      return
    }
    reset()
    if (input?.action === 'syncPreview') {
      if (publication!.revision === safe.templateRevision) syncStatus.value = '本站已是最新版本。'
      else candidate.value = publication
      return
    }
    if (input?.action === 'sync') {
      syncStatus.value = '本站已同步至 V' + safe.templateRevision + '。'
      return
    }
    if (input) result.value = {
      password: '操作密码已保存。', method: '验证方式已切换。', bind: '验证手机已绑定。', controlSend: '',
    }[input.action]
  } catch (error) {
    if (!disposed) {
      if (input?.action === 'sync' || input?.action === 'syncPreview') reset()
      failure.value = securityMessage(error)
    }
  } finally {
    busy.value = false
    if (input?.action === 'password' && failure.value) {
      await nextTick()
      passwordForm.value?.querySelector('input')?.focus()
    } else if (opener) {
      // The trigger was disabled during the request, so native focus return may have been skipped.
      await nextTick()
      if (opener.isConnected && document.activeElement === document.body) opener.focus({ preventScroll:true })
    }
  }
}
function synchronize() {
  const update = candidate.value
  if (!update || !profile.value?.canManage || (update.controlChanged && !controlAccepted.value)) return
  void perform({ action:'sync', confirmation:update.confirmation, confirmControl:controlAccepted.value })
}
function save() {
  if (!ready.value) return
  if (editor.value === 'password') {
    void perform({action:'password', currentPassword:current.value, newPassword:next.value})
  } else if (pendingPhone.value) {
    void perform({action:'bind', challengeId:challenge.value, code:smsCode.value})
  } else {
    const proof = needsCurrent.value ? {currentChallengeId: challenge.value, currentCode: smsCode.value} : {}
    if (editor.value === 'phone') void perform({action:'bindSend', phone:phone.value, password:current.value, ...proof})
    else void perform({action:'method', method:smsActive.value ? 'password' : 'sms', password:current.value, ...proof})
  }
}
onMounted(() => {
  void perform()
  timer = window.setInterval(() => { now.value = Date.now() }, 1000)
})
onBeforeUnmount(() => { disposed = true; window.clearInterval(timer); reset() })
</script>

<template>
  <div class="op-settings">
    <section class="business-surface" aria-labelledby="op-settings-title">
      <header>
        <h2 id="op-settings-title">操作验证</h2>
        <span class="muted">{{ session?.user ? accountDisplayName(session.user) : '本站运维（共享）' }}</span>
      </header>
      <p v-if="!profile && busy" class="notice" role="status">正在读取验证设置…</p>
      <div v-else-if="!profile" class="notice error" role="alert">{{ failure }} <button type="button" @click="perform()">重试</button></div>
      <template v-else-if="profile.canConfigure">
        <div v-for="item in editors" :key="item.key" class="config">
          <div class="config-row">
            <h3><component :is="item.icon" :size="16" />{{ item.label }}</h3>
            <span>{{ state[item.key] }}
              <small v-if="item.key === 'phone'" :class="{ success:profile.smsReady }">{{ smsStatus }}</small>
              <small v-if="item.key === 'method' && !profile.phone">绑定手机后可使用短信</small>
            </span>
            <button type="button" :disabled="busy || !!candidate || (item.key === 'method' && (!profile.phone || !profile.smsReady || !profile.passwordSet))"
              :aria-haspopup="item.key === 'password' ? 'dialog' : undefined"
              :aria-expanded="item.key === 'password' ? undefined : editor === item.key"
              @click="choose(item.key)">{{ item.key !== 'password' && editor === item.key ? '收起' : buttons[item.key] }}</button>
          </div>
          <form v-if="item.key === editor && editor !== 'password'" class="edit" autocomplete="off" @submit.prevent="save">
            <div v-if="editor === 'phone' && !pendingPhone" class="line">
              <label>手机号<input v-model.trim="phone" :disabled="busy" type="tel" maxlength="16" inputmode="tel" placeholder="接收验证码的手机号" /></label>
              <small v-if="!profile.passwordSet">需先设置操作密码</small>
            </div>
            <p v-if="editor === 'method'">切换至{{ smsActive ? '操作密码' : '短信验证码' }}　{{ profile.phone }}</p>
            <div v-if="!pendingPhone" class="line">
              <label>操作密码
                <input v-model="current" type="password" :disabled="busy" maxlength="128" autocomplete="off" required />
              </label>
            </div>
            <template v-if="needsCurrent || pendingPhone">
              <p>{{ pendingPhone ? '验证新手机' : '验证原手机' }}　{{ pendingPhone ? phone : profile.phone }}</p>
              <div class="line">
                <label>短信验证码<input v-model="smsCode" inputmode="numeric" autocomplete="one-time-code" type="text" maxlength="6"
                  :disabled="busy || !seconds" placeholder="6 位验证码" /></label>
                <button v-if="needsCurrent" type="button" :disabled="busy || !!cooling || !profile.smsReady"
                  @click="perform({ action: 'currentSend' })">{{ cooling ? cooling + ' 秒后重发' : '发送至原手机' }}</button>
                <button v-else type="button" :disabled="busy || !!cooling" @click="reset('phone')">{{ cooling ? cooling + ' 秒后可重发' : '重新获取' }}</button>
                <small v-if="challenge">{{ seconds ? '剩余 ' + seconds + ' 秒' : '验证码已过期' }}</small>
              </div>
            </template>
            <p v-if="failure" class="error" role="alert">{{ failure }}</p>
            <div class="actions"><button type="button" :disabled="busy" @click="reset()">取消</button>
              <button type="submit" class="primary" :disabled="!ready">{{ submitLabel }}</button>
            </div>
          </form>
        </div>
      </template>
      <p v-else class="notice muted">当前账号仅可查看本站通知模板。</p>
      <p v-if="result" class="success notice" role="status"><Check :size="16"/>{{ result }}</p>
    </section>
    <OpsDialog v-if="editor === 'password' && profile?.canConfigure" v-slot="{ close }" class="password-dialog"
      :title="profile.passwordSet ? '修改操作密码' : '设置操作密码'" :busy="busy" @close="reset()">
      <form ref="passwordForm" class="password-form" autocomplete="off" @submit.prevent="save" @input="failure = ''">
        <label v-if="currentRequired">{{ currentLabel }}
          <input v-model="current" type="password" :disabled="busy" maxlength="128" autocomplete="off" required autofocus />
        </label>
        <div>
          <label>新操作密码
            <input v-model="next" type="password" :disabled="busy" autocomplete="new-password" minlength="8" maxlength="128"
              :autofocus="!currentRequired" aria-describedby="password-rule" :aria-invalid="!!passwordIssue" required />
          </label>
          <small id="password-rule" :class="{error:passwordIssue}" aria-live="polite">{{ passwordIssue || '8 至 128 个字符，与登录密码不同' }}</small>
        </div>
        <div>
          <label>确认操作密码
            <input v-model="confirm" type="password" :disabled="busy" autocomplete="new-password" maxlength="128"
              :aria-invalid="mismatched" :aria-describedby="mismatched ? 'password-mismatch' : undefined" required />
          </label>
          <small v-if="mismatched" id="password-mismatch" class="error" role="alert">两次输入不一致</small>
        </div>
        <p v-if="failure" class="error" role="alert">{{ failure }}</p>
        <div class="actions">
          <button type="button" :disabled="busy" @click="close">取消</button>
          <button type="submit" class="primary" :disabled="!ready">{{ submitLabel }}</button>
        </div>
      </form>
    </OpsDialog>
    <section v-if="profile" class="business-surface" aria-labelledby="op-templates-title">
      <header>
        <h2 id="op-templates-title">通知模板</h2>
        <span class="muted">{{ profile.templateRevision ? '本站版本 V' + profile.templateRevision : '本站默认' }}</span>
        <span v-if="!profile.templateSource" class="muted">未关联服务平台</span>
        <button v-if="profile.canManage && !candidate" class="trailing" type="button" :disabled="busy || !!editor || !profile.templateSource"
          @click="perform({action:'syncPreview'})"><RefreshCw :size="14" />{{ !editor && failure ? '重新核对' : '同步模板' }}</button>
      </header>
      <p v-if="!editor && failure" class="error notice" role="alert">{{ failure }}</p>
      <p v-if="syncStatus" class="success notice" role="status"><Check :size="16"/>{{ syncStatus }}</p>
      <div v-if="candidate && profile.canManage" class="sync-review">
        <div class="line">
          <h3><ShieldCheck :size="16" />同步核对</h3>
          <strong>服务平台 V{{ candidate.revision }}</strong>
          <span class="muted">{{ changes.length ? changes.length + ' 项模板变更' : '内容一致，仅更新版本号' }}</span>
        </div>
        <section v-for="item in changes" :key="item.key" class="sync-item">
          <h3><component :is="item.icon" :size="15" />{{ item.label }}</h3>
          <div v-for="row in item.rows" :key="row.key" class="sync-field">
            <span class="muted">{{ row.label }}</span>
            <div><small>本站当前</small><p>{{ row.current || '未设置' }}</p></div>
            <div><small>更新后</small><p>{{ row.incoming || '未设置' }}</p></div>
          </div>
        </section>
        <div class="sync-footer">
          <label v-if="candidate.controlChanged">
            <input v-model="controlAccepted" type="checkbox" :disabled="busy" />我已核对并同意替换操作验证码模板
          </label>
          <div class="actions">
            <button type="button" :disabled="busy" @click="reset()">取消</button>
            <button type="button" class="primary" :disabled="busy || (candidate.controlChanged && !controlAccepted)"
              @click="synchronize">{{ busy ? '正在同步…' : '确认同步 V' + candidate.revision }}</button>
          </div>
        </div>
      </div>
      <div v-else class="previews">
        <nav aria-label="通知模板">
          <button v-for="item in templates" :key="item.key" type="button" class="select"
            :aria-pressed="chosen === item.key" @click="chosen = item.key"><component :is="item.icon" :size="15" />{{ item.label }}</button>
        </nav>
        <div v-if="preview" class="preview">
          <div v-if="preview.subject" class="meta"><span>邮件主题</span><strong>{{ preview.subject }}</strong></div>
          <div v-else class="meta"><span>短信签名</span><strong>{{ preview.signature || '未设置' }}</strong>
            <span>模板编号</span><strong>{{ preview.templateId || '未设置' }}</strong></div>
          <p>{{ preview.body }}</p>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.op-settings { display:grid; gap:var(--business-section-gap); font-size:14px; min-width:0; color:var(--theme-text); }
section,.op-settings > * { min-width:0; }
h2,h3,p { margin:0; }
h2 { font-size:16px; font-weight:650; }
h3 { font-size:14px; font-weight:600; }
header,h3,.line,.actions,button,.notice,.meta { display:flex; align-items:center; gap:8px; }
header,.notice,.meta,.line { flex-wrap:wrap; }
header,.notice { padding:12px 16px; }
header { min-height:48px; border-bottom:1px solid var(--business-rule); }
header .trailing { margin-left:auto; }
.config { margin:0 16px; }
.config+.config { border-top:1px solid var(--business-rule); }
.config-row { display:grid; grid-template-columns: minmax(130px, 20%) 1fr auto; align-items:center; gap:10px; min-height:64px; padding:10px 0; }
.config-row small { margin-left:12px; }
.config-row h3 svg { color:var(--theme-text-muted); }
.edit { display:grid; grid-template-columns:minmax(0,1fr); gap:12px; padding:16px; margin-bottom:12px; background:var(--theme-row); border-radius:var(--business-control-radius); }
.edit label { display:grid; align-items:center; grid-template-columns:100px minmax(0,1fr); width:min(100%,410px); }
.password-dialog { width:min(448px, calc(100% - 32px)); }
.password-form { display:grid; gap:14px; font-size:14px; }
.password-form label { display:grid; gap:6px; }
.password-form small { display:block; margin-top:5px; }
.password-form input[aria-invalid="true"] { border-color:var(--theme-danger); }
.password-form .actions { border-top:1px solid var(--business-rule); padding-top:14px; }
.actions { justify-content:flex-end; }
input,button { font:inherit; font-size:13px; border-radius:var(--business-control-radius); color:inherit; border:1px solid var(--theme-border); background:var(--theme-surface); min-height:36px; }
input { min-width:0; padding:0 10px; }
button { justify-content:center; padding:0 12px; cursor:pointer; font-weight:550; }
button:disabled { cursor:not-allowed; opacity:.5; }
button:enabled:hover { color:var(--theme-link); border-color:var(--theme-accent-border); }
button.primary { background:var(--theme-accent); color:var(--theme-on-accent); border-color:var(--theme-accent); }
button.primary:enabled:hover { color:var(--theme-on-accent); filter:brightness(1.08); }
:is(button,input):focus-visible { outline:2px solid var(--theme-focus); outline-offset:1px; }
small,.muted,.meta span { color:var(--theme-text-muted); font-size:13px; }
.error { color:var(--theme-danger); }
.success { color:var(--theme-success); }
.previews { display:grid; grid-template-columns:minmax(150px,20%) minmax(0,1fr); }
nav { padding:10px; border-right:1px solid var(--business-rule); }
button.select { width:100%; justify-content:start; border:0; background:transparent; margin-block:2px; white-space:nowrap; }
button.select[aria-pressed="true"] { color:var(--theme-link); background:var(--theme-accent-soft); box-shadow:inset 3px 0 var(--theme-link); }
.preview { padding:16px; overflow-wrap:anywhere; }
.meta { row-gap:6px; margin-bottom:14px; }
.meta strong { margin-right:12px; }
.preview p { line-height:1.8; background:var(--theme-row); color:var(--theme-text); padding:14px; white-space:pre-wrap; border-radius:var(--business-control-radius); }
.sync-review { padding:0 16px; }
.sync-review > .line { padding:14px 0; gap:12px; }
.sync-review strong,.sync-field>div:last-child small { color:var(--theme-link); }
.sync-item { border-top:1px solid var(--business-rule); padding:12px 0; }
.sync-field { display:grid; grid-template-columns:90px repeat(2,minmax(0,1fr)); gap:8px; margin-top:8px; }
.sync-field>span { padding-top:8px; }
.sync-field>div { background:var(--theme-row); padding:8px 12px; border-radius:var(--business-control-radius); }
.sync-field>div:last-child { background:var(--theme-accent-soft); }
.sync-field p { margin-top:4px; white-space:pre-wrap; overflow-wrap:anywhere; line-height:1.6; }
.sync-footer { display:flex; align-items:center; flex-wrap:wrap; gap:12px; padding:12px 0; border-top:1px solid var(--business-rule); }
.sync-footer label { display:flex; align-items:center; gap:8px; cursor:pointer; }
.sync-footer input[type=checkbox] { width:16px; height:16px; flex:none; min-height:0; padding:0; margin:0; accent-color:var(--theme-accent); }
.sync-footer .actions { margin-left:auto; }
@media(max-width:780px) {
  .config { margin:0 12px; }
  .config-row { grid-template-columns:minmax(0,1fr) auto; gap:6px 10px; padding:14px 0; }
  .config-row > span { grid-column:1; font-size:13px; }
  .config-row button { grid-area:1 / 2 / 3; }
  .config-row small { display:block; margin:4px 0 0; }
  .line label { grid-template-columns:minmax(0,1fr); gap:6px; }
  .edit { padding:12px; }
  input { font-size:16px; }
  button,input { min-height:40px; }
  .previews { grid-template-columns:minmax(0,1fr); }
  nav { display:flex; overflow:auto; border:0; padding:4px 8px; }
  button.select { flex:none; width:auto; }
  button.select[aria-pressed="true"] { box-shadow:inset 0 -2px var(--theme-link); }
  .preview { padding:12px; }
  .sync-review { padding:0 12px; }
  .sync-field { grid-template-columns:minmax(0,1fr); gap:4px; }
  .sync-field>span { padding-top:0; }
}
</style>
