<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import {
  BellRing, Camera, Check, ClipboardCheck, ClipboardList, Copy, Download, Globe,
  QrCode, RefreshCw, Save, Smartphone, Tablet, Unlink,
} from 'lucide-vue-next'
import { AccessError, bindingImage, requestAccess, stationOrigin, validStationName, type MobileAccess } from './mobileAccess'
import { session } from './session'

const access = shallowRef<MobileAccess>()
const busy = ref(false)
const outdated = ref(false)
const removing = ref(false)
const name = ref('')
const origin = ref('')
const failure = ref('')
const saved = ref('')
const copied = ref('')
const loadedAt = ref(0)
const currentAddress = stationOrigin(location.origin)
const manage = computed(() => access.value?.canManage &&
  (session.value?.mode === 'demo' || session.value?.user?.administrator === true))
const image = computed(() => access.value && !outdated.value ? bindingImage(access.value) : '')
const dirty = computed(() => !!access.value &&
  (name.value.trim() !== access.value.name || origin.value.trim() !== access.value.origin))
const badName = computed(() => !validStationName(name.value.trim()))
const badAddress = computed(() => !!origin.value.trim() && !stationOrigin(origin.value.trim()))
const canSave = computed(() => manage.value && !busy.value && !outdated.value && dirty.value &&
  !badName.value && !badAddress.value && !!origin.value.trim())
const items = [
  { key:'notifications', label:'告警提醒', icon:BellRing },
  { key:'workorders', label:'工单处理', icon:ClipboardList },
  { key:'inspections', label:'设备巡检', icon:ClipboardCheck },
  { key:'photos', label:'现场照片', icon:Camera },
] as const
const clock = new Intl.DateTimeFormat('zh-CN', {
  timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit',
  hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23',
})
let request: AbortController | undefined
let copyTimer: number | undefined

function restore() {
  name.value = access.value?.name ?? ''
  origin.value = access.value?.origin ?? ''
  removing.value = false
  saved.value = failure.value = copied.value = ''
}
async function perform(action: 'read' | 'save' | 'remove') {
  if (busy.value) return
  const initial = access.value
  if (action !== 'read' && (!initial || !manage.value || outdated.value)) return
  if (action === 'save' && !canSave.value) return
  if (action === 'remove' && (!removing.value || !initial?.configured)) return
  const controller = request = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), 12000)
  busy.value = true
  failure.value = saved.value = copied.value = ''
  try {
    const response = await requestAccess(controller.signal, action !== 'read' && initial ? {
      revision:initial.revision,
      name: action === 'remove' ? initial.name : name.value.trim(),
      origin: action === 'remove' ? '' : origin.value.trim(),
    } : undefined)
    if (request !== controller) return
    access.value = response
    loadedAt.value = Date.now()
    outdated.value = false
    restore()
    if (action !== 'read') saved.value = action === 'save' ? '站点码已更新' : '站点码已撤下'
  } catch (error) {
    if (request !== controller) return
    removing.value = false
    if (error instanceof AccessError && [401,403].includes(error.status)) {
      access.value = undefined
      restore()
    }
    // A timed-out write may have succeeded. Invalidate the old QR until a fresh read.
    outdated.value = action === 'read' || !(error instanceof AccessError && error.status === 400)
    failure.value = error instanceof AccessError ? error.message
      : action === 'read' ? '无法读取移动端设置。' : '保存结果待核实，请重新读取。'
  } finally {
    window.clearTimeout(timer)
    busy.value = false
  }
}
async function copy() {
  const current = access.value
  if (!current?.configured || outdated.value) return
  let message = ''
  try {
    await navigator.clipboard.writeText(current.origin)
    message = '已复制'
  } catch { message = '请长按或选中地址复制' }
  if (access.value !== current) return
  copied.value = message
  window.clearTimeout(copyTimer)
  copyTimer = window.setTimeout(() => { copied.value = '' }, 3200)
}
onMounted(() => { void perform('read') })
onBeforeUnmount(() => {
  request?.abort()
  request = undefined
  window.clearTimeout(copyTimer)
})
</script>

<template>
  <section class="mobile-access" aria-labelledby="mobile-heading">
    <section class="business-surface" :aria-busy="busy">
      <header>
        <h2 id="mobile-heading"><Smartphone :size="18" />移动端接入</h2>
        <span v-if="access" class="status" :class="{ready:access.configured && !outdated}">
          {{ outdated ? '待核实' : access.configured ? '已配置' : '未配置' }}
        </span>
        <button type="button" class="refresh" :disabled="busy || (!outdated && (dirty || removing))" @click="perform('read')">
          <RefreshCw :size="15" />{{ outdated || failure ? '重新读取' : '刷新' }}
        </button>
      </header>
      <p v-if="!access && busy" class="notice" role="status">正在读取移动端设置…</p>
      <p v-if="failure" class="notice error" role="alert">{{ failure }}</p>
      <p v-if="access && outdated" class="notice muted">上次读取 {{ clock.format(loadedAt) }} · 重新读取将替换当前表单</p>

      <div v-if="access" class="binding" :class="{readonly:!manage}">
        <div class="configuration">
          <h3 v-if="manage">站点信息</h3>
          <h3 v-else>{{ access.name }}</h3>
          <form v-if="manage" @submit.prevent="perform('save')" @input="saved = ''">
            <label>
              站点名称
              <input v-model="name" maxlength="80" required autocomplete="off" placeholder="绑定时显示的名称"
                :disabled="busy || removing || outdated" :aria-invalid="badName">
            </label>
            <small v-if="badName" class="error">以文字或数字开头，最多 80 字，可含空格、括号和短横线。</small>
            <label>
              接入地址
              <input v-model="origin" required type="url" inputmode="url" placeholder="https://station.example.com"
                maxlength="320" autocomplete="off" :spellcheck="false"
                :disabled="busy || removing || outdated" :aria-invalid="badAddress">
            </label>
            <div class="hint">
              <small v-if="badAddress" class="error">请填写手机可访问的 HTTPS 地址，不含账号、路径或参数。</small>
              <small v-else-if="currentAddress">当前站点 {{ currentAddress }}</small>
              <small v-else>请使用手机可访问的 HTTPS 站点地址。</small>
              <button v-if="currentAddress && currentAddress !== origin" class="text" type="button"
                :disabled="busy || removing || outdated" @click="origin = currentAddress; saved = ''">
                <Globe :size="14" />使用当前地址
              </button>
            </div>
            <div v-if="removing" class="actions">
              <p role="status">撤下站点码后，已绑定设备仍可连接。</p>
              <button type="button" :disabled="busy" @click="removing = false">取消</button>
              <button type="button" class="danger" :disabled="busy" @click="perform('remove')">确认撤下</button>
            </div>
            <div v-else class="actions">
              <button class="primary" type="submit" :disabled="!canSave"><Save :size="15" />保存设置</button>
              <button v-if="dirty" type="button" :disabled="busy || outdated" @click="restore">撤销修改</button>
              <button v-else-if="access.configured" type="button" class="text" :disabled="busy || outdated"
                @click="removing = true; saved = ''"><Unlink :size="14" />撤下站点码</button>
              <small v-if="saved && !dirty" class="success" role="status"><Check :size="16" />{{ saved }}</small>
            </div>
          </form>
          <div v-else class="how-to">
            <div class="platforms"><Smartphone :size="17" />Android 手机 <Tablet :size="18" />平板</div>
            <p v-if="!access.configured">请联系本站管理员配置接入地址。</p>
            <ol v-else>
              <li>在汇能智能 App 选择「扫码绑定」。</li>
              <li>核对站点名称和地址，确认连接。</li>
              <li>使用本站账号登录。</li>
            </ol>
          </div>
        </div>
        <aside aria-label="站点码" :class="{empty:!image}">
          <template v-if="image">
            <img :src="image" :alt="access.name + '站点码'">
            <div class="binding-label">
              <strong>{{ access.name }}</strong>
              <small>{{ dirty ? '当前生效版本' : 'App 扫码绑定' }}</small>
            </div>
            <span class="address">{{ access.origin }}</span>
            <div class="qr-actions">
              <button type="button" @click="copy"><Copy :size="15" />复制地址</button>
              <a :href="image" :download="access.name + '-站点码.png'"><Download :size="15" />下载站点码</a>
            </div>
            <small v-if="copied" role="status">{{ copied }}</small>
          </template>
          <template v-else>
            <QrCode :size="46" :stroke-width="1.35" />
            <strong>{{ outdated ? '请重新读取' : access.configured ? '站点码生成失败' : '暂无站点码' }}</strong>
            <small v-if="!outdated && !access.configured && manage">保存站点信息后生成</small>
            <span v-if="!outdated && access.configured" class="address">{{ access.origin }}</span>
          </template>
        </aside>
      </div>
    </section>

    <section v-if="access && !outdated && manage" class="business-surface">
      <header><h2>安卓接入记录</h2><small>本次服务启动以来</small></header>
      <dl>
        <div><dt>最近请求（北京时间）</dt><dd>{{ access.mobile.lastSeenAt ? clock.format(access.mobile.lastSeenAt) : '暂无记录' }}</dd></div>
        <div><dt>最近访问的 App 版本</dt><dd>{{ access.mobile.version || '—' }}</dd></div>
        <div><dt>移动 API 版本</dt><dd>v{{ access.mobile.apiVersion }}</dd></div>
      </dl>
    </section>

    <section v-if="access && !outdated" class="business-surface">
      <header><h2>项目服务</h2><small>实际操作范围按账号权限确定</small></header>
      <ul>
        <li v-for="item of items" :key="item.key">
          <component :is="item.icon" :size="17" />{{ item.label }}
          <span class="status" :class="{ready:access.capabilities[item.key]}">
            {{ !access.capabilities[item.key] ? '未开放' : item.key === 'notifications' ? '客户端轮询' : '可用' }}
          </span>
        </li>
      </ul>
    </section>
  </section>
</template>

<style scoped>
.mobile-access { display:grid; gap:var(--business-section-gap); grid-template-columns:minmax(0,1fr); font-size:14px; color:var(--theme-text); container-type:inline-size }
h2,h3,p,dl,dd,ol,ul { margin:0 }
h2,h3,strong,dd { font-weight:650 }
h2 { font-size:16px }
h3 { font-size:15px; margin-bottom:14px; overflow-wrap:anywhere }
header,h2,.status,.actions,.hint,.platforms,.qr-actions,.success,.binding-label,button,a,ul li {
  display:flex; gap:8px; align-items:center
}
header,.actions,.binding-label,.hint,.qr-actions { flex-wrap:wrap }
header,.notice { padding:10px 16px }
header { border-bottom:1px solid var(--business-rule); min-height:48px; gap:8px 14px }
h2 svg,.text,.platforms svg { color:var(--theme-link) }
.refresh { margin-inline-start:auto }
small,.muted,.status,dt,ul svg { color:var(--theme-text-muted); font-size:13px }
.status { gap:6px; white-space:nowrap }
.status::before { content:''; width:6px; height:6px; border-radius:50%; background:currentColor }
.status.ready,.success { color:var(--theme-success) }
.error,.danger { color:var(--theme-danger) }
.binding { display:grid; grid-template-columns:minmax(0,1fr) minmax(306px,37%); padding:18px 0; align-items:center }
.configuration,aside { min-width:0; padding-inline:20px }
form { display:grid; grid-template-columns:minmax(0,1fr); gap:14px; max-width:640px }
label { display:grid; gap:6px; font-size:13px; color:var(--theme-text-muted) }
input,button,a { font:inherit; border:1px solid var(--theme-border); border-radius:var(--business-control-radius); color:var(--theme-text); background:var(--theme-surface) }
input { width:100%; min-width:0; height:38px; padding:0 10px; background:var(--theme-row); font-size:14px }
input[aria-invalid=true] { border-color:var(--theme-danger) }
input:disabled { opacity:.75 }
button,a { padding:0 11px; font-size:13px; justify-content:center; text-decoration:none; min-height:34px; cursor:pointer; font-weight:550; white-space:nowrap }
button:disabled { opacity:.48; cursor:not-allowed }
button:enabled:hover,a:hover { color:var(--theme-link); border-color:var(--theme-accent-border) }
button.primary { color:var(--theme-on-accent); background:var(--theme-accent); border-color:var(--theme-accent) }
button.primary:enabled:hover { color:var(--theme-on-accent); filter:brightness(1.08) }
button.text { background:transparent; border-color:transparent; color:var(--theme-link) }
:is(input,button,a):focus-visible { outline:2px solid var(--theme-focus); outline-offset:1px }
.hint,form > small { margin-top:-7px; overflow-wrap:anywhere }
.hint button { min-height:28px; padding-inline:0 }
.actions { padding-top:3px }
.actions p { width:100%; color:var(--theme-text-muted) }
aside { border-left:1px solid var(--business-rule); display:flex; flex-direction:column; align-self:stretch; align-items:center; justify-content:center; gap:8px; text-align:center; overflow-wrap:anywhere }
aside.empty { color:var(--theme-text-muted); min-height:176px }
img { display:block; width:min(100%,176px); height:auto; image-rendering:pixelated }
.address { font-size:13px; user-select:all }
.qr-actions,.binding-label { justify-content:center }
.qr-actions { margin-top:4px }
.how-to ol { padding:16px 0 0 22px; line-height:2.3 }
.how-to p { margin-top:15px }
dl,ul { padding:0; list-style:none; display:grid; grid-template-columns:repeat(3,minmax(0,1fr)) }
dl > div,ul li { padding:16px }
dl > div + div,ul li + li { border-left:1px solid var(--business-rule) }
dd { margin-top:6px; font-size:16px }
ul { grid-template-columns:repeat(4,minmax(0,1fr)) }
ul .status { margin-inline-start:auto }
@container (max-width:920px) {
  ul { grid-template-columns:repeat(2,minmax(0,1fr)) }
  ul li:nth-child(odd) { border-left:0 }
  ul li:nth-child(n+3) { border-top:1px solid var(--business-rule) }
}
@container (max-width:660px) {
  .binding,dl { grid-template-columns:minmax(0,1fr) }
  .binding { gap:16px; padding-block:16px }
  .configuration,aside { padding-inline:12px }
  aside { padding-top:16px; border-left:0; border-top:1px solid var(--business-rule) }
  .readonly aside { grid-row:1; padding:0 12px 16px; border-top:0; border-bottom:1px solid var(--business-rule) }
  dl > div { display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; padding:13px }
  dl > div + div { border:0; border-top:1px solid var(--business-rule) }
  dd { margin:0; font-size:14px }
  input { font-size:16px; height:42px }
  button,a { min-height:40px }
  .hint button { min-height:36px }
  header { padding:8px 12px; gap:6px 10px }
  .refresh { padding-inline:8px }
}
@container (max-width:480px) {
  ul { grid-template-columns:minmax(0,1fr) }
  ul li + li { border:0; border-top:1px solid var(--business-rule) }
}
</style>
