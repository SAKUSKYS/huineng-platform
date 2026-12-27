<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { RefreshCw } from 'lucide-vue-next'
import { apiFetch, session } from './session'

type Login = {
  id: string; current: boolean; client: 'web' | 'android' | 'unknown'; version: string | null
  createdAt: number | null; lastSeenAt: number | null; expiresAt: number
}
const rows = shallowRef<Login[]>([])
const busy = ref(false)
const failure = ref('')
const notice = ref('')
const dialog = ref<HTMLDialogElement>()
const target = shallowRef<Login | 'others'>()
const lifetime = new AbortController()
const clock = new Intl.DateTimeFormat('zh-CN', {
  timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit',
  hour:'2-digit', minute:'2-digit', hourCycle:'h23',
})
const time = (value: number | null) => value === null ? '暂无记录' : clock.format(value)
const client = (row: Login) => row.client === 'android' ? ('安卓 App ' + (row.version ?? '')).trim()
  : row.client === 'web' ? '浏览器' : '未知客户端'
const timestamp = (value: number) => Number.isSafeInteger(value) && value > 0 && value <= 8.64e15
function validRows(list: Login[], now: number) {
  return timestamp(now) && Array.isArray(list) && list.every(row =>
    typeof row?.id === 'string' && /^[a-f0-9]{32}$/.test(row.id) && typeof row.current === 'boolean' &&
    ['web','android','unknown'].includes(row.client) && (row.version === null || typeof row.version === 'string') &&
    (row.createdAt === null || timestamp(row.createdAt)) && (row.lastSeenAt === null || timestamp(row.lastSeenAt)) &&
    timestamp(row.expiresAt) && row.expiresAt > now) &&
    list.filter(row => row.current).length === 1 && new Set(list.map(row => row.id)).size === list.length
}

function review(item: Login | 'others') {
  if (busy.value || rows.value.length < 2 || (item !== 'others' && item.current)) return
  target.value = item
  dialog.value?.showModal()
}

async function request(input?: { id: string } | { others: true }) {
  if (busy.value) return
  busy.value = true
  failure.value = notice.value = ''
  const unavailable = input ? '无法确认注销结果，请刷新核对。' : '无法读取登录会话，请重试。'
  try {
    const response = await apiFetch('/api/session/devices', {
      method: input ? 'POST' : 'GET', cache:'no-store', redirect:'error',
      headers: input && { 'Content-Type':'application/json' }, body: input && JSON.stringify(input),
      signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(8000)]),
    })
    const data = await response.json().catch(() => null)
    if (!response.ok) {
      rows.value = []
      failure.value = response.status === 404 && input && 'id' in input ? '该会话已失效，请刷新。'
        : response.status === 404 && !input ? '本站版本暂不支持会话管理。'
        : response.status === 401 ? '登录已失效，请重新登录。'
        : response.status === 403 && !input ? '仅本站账号可管理会话。统一登录请前往控制中心。'
        : unavailable
      return
    }
    if (!validRows(data?.sessions, data?.serverTime) ||
        (input && (!Number.isSafeInteger(data.revoked) || data.revoked < 0))) throw new Error()
    const list: Login[] = data.sessions
    rows.value = list.sort((a,b) => Number(b.current) - Number(a.current))
    if (input) notice.value = data.revoked ? `已注销 ${data.revoked} 个会话。` : '没有需要注销的会话。'
  } catch {
    rows.value = []
    failure.value = unavailable
  } finally {
    busy.value = false
  }
}

function revoke() {
  const item = target.value
  if (!item || !session.value?.csrfToken || busy.value || !dialog.value?.open) return
  dialog.value.close()
  if (item === 'others') void request({ others:true })
  else if (!item.current && rows.value.includes(item)) void request({ id:item.id })
}
onMounted(() => request())
onBeforeUnmount(() => lifetime.abort())
</script>

<template>
  <section class="business-surface sessions" aria-labelledby="sessions-title">
    <header>
      <div><h2 id="sessions-title">登录会话</h2><small>北京时间</small></div>
      <button class="button outline" type="button" :disabled="busy" @click="request()">
        <RefreshCw :size="14" :stroke-width="1.5" aria-hidden="true" />刷新
      </button>
      <button v-if="rows.length > 1" class="button outline" type="button"
        :disabled="busy || !session?.csrfToken" @click="review('others')">注销其他会话</button>
    </header>
    <p v-if="busy" role="status">正在更新会话…</p>
    <p v-else-if="failure" role="alert">{{ failure }}</p>
    <p v-else-if="notice" role="status">{{ notice }}</p>
    <ul v-if="rows.length">
      <li v-for="row in rows" :key="row.id">
        <div class="client">
          <strong>{{ client(row) }}</strong>
          <span v-if="row.current">当前会话</span>
          <button v-else class="button outline" type="button" :disabled="busy || !session?.csrfToken"
            :aria-label="'注销 ' + client(row) + ' 会话，登录时间 ' + time(row.createdAt)" @click="review(row)">注销</button>
        </div>
        <dl>
          <div><dt>登录时间</dt><dd>{{ time(row.createdAt) }}</dd></div>
          <div><dt>最近活动</dt><dd>{{ time(row.lastSeenAt) }}</dd></div>
          <div><dt>到期时间</dt><dd>{{ time(row.expiresAt) }}</dd></div>
        </dl>
      </li>
    </ul>
    <dialog ref="dialog" aria-labelledby="session-confirm" @close="target = undefined">
      <h2 id="session-confirm">{{ target === 'others' ? '注销所有其他会话？' : '注销此会话？' }}</h2>
      <p v-if="target && target !== 'others'">{{ client(target) }} · 登录时间 {{ time(target.createdAt) }}</p>
      <p>注销后需要重新登录。当前会话将保留。</p>
      <footer>
        <button type="button" class="button outline" autofocus @click="dialog?.close()">取消</button>
        <button type="button" class="button outline danger" @click="revoke">确认注销</button>
      </footer>
    </dialog>
  </section>
</template>

<style scoped>
.sessions { container-type:inline-size; overflow:hidden; font-size:13px; color:var(--theme-text) }
header,.client,footer { display:flex; align-items:center; flex-wrap:wrap; gap:8px }
header { background:var(--theme-surface-muted); border-bottom:1px solid var(--business-rule) }
header,li,.sessions > p { padding:var(--business-header-space) }
header div,.client strong { margin-right:auto }
h2,ul,p,dl,dd { margin:0 }
h2 { font-size:16px; font-weight:650 }
small,dt,p { color:var(--theme-text-muted); font-size:13px; line-height:1.5 }
small { display:block; margin-top:3px }
ul { padding:0; list-style:none }
li + li { border-top:1px solid var(--business-rule) }
.client { min-height:34px }
strong { font-size:14px; overflow-wrap:anywhere }
.client span { color:var(--theme-link); font-weight:600 }
dl { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:8px; margin-top:8px }
dd { margin-top:4px; font-variant-numeric:tabular-nums }
.button { font-size:13px; border-radius:var(--business-control-radius) }
.button:disabled { opacity:.5; cursor:not-allowed }
.button:focus-visible { outline:2px solid var(--theme-focus); outline-offset:1px }
dialog { margin:auto; padding:20px; width:min(400px,92vw); color:inherit; background:var(--theme-surface); border:1px solid var(--theme-border); border-radius:var(--business-card-radius) }
dialog::backdrop { background:rgb(0 0 0/.45) }
dialog p { margin-top:8px; overflow-wrap:anywhere }
footer { margin-top:16px; justify-content:flex-end }
[role=alert],.button.danger,.button.danger:hover:enabled { color:var(--theme-danger) }
@container (max-width:440px) {
  .button { min-height:40px; padding-inline:8px }
  dl { grid-template-columns:minmax(0,1fr) }
  dl > div { display:flex; align-items:baseline; justify-content:space-between; flex-wrap:wrap; gap:4px }
  dd { margin:0 }
}
</style>
