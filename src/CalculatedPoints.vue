<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { ArrowLeft, Calculator, Check, ChevronRight, Copy, List, Pencil, Plus, RefreshCw, Search, Trash2, X } from 'lucide-vue-next'
import CompareChart from './CompareChart.vue'
import SearchHit from './SearchHit.vue'
import OpsDialog from './OpsDialog.vue'
import type { Point } from './model'
import { isAnalog } from './pointDisplay'
import { canOpen } from './permissions'
import { siteDateTime } from './energyCalendar'
import { routeHref, updateRouteQuery, useMonitorQuery } from './navigation'
import { request, CalcError, asCatalog, asDetail, presets, type Draft, type Catalog, type Detail, type Calculated } from './calculatedPoints'

const props = defineProps<{ points: Point[]; telemetryError: boolean }>()
const params = useMonitorQuery('points')
const catalog = shallowRef<Catalog>()
const history = computed(() => canOpen('history') && catalog.value?.canHistory === true)
const trend = shallowRef<Detail>()
const preview = shallowRef<Detail>()
const draft = ref<Draft>()
const deleting = shallowRef<Calculated>()
const query = ref('')
const selection = ref(params.value.get('calc') || '')
const sourceQuery = ref('')
const listOpen = ref(false)
const busy = ref(false)
const refreshing = ref(false)
const error = ref('')
const trendError = ref('')
const feedback = ref('')
const conflict = ref(false)
const failed = ref(false)
const area = ref<HTMLTextAreaElement>()
const editor = ref<HTMLElement>()
const nameField = ref<HTMLInputElement>()
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 5 })
const fmt = (value: number | null) => value === null ? '—' :
  value !== 0 && (Math.abs(value) < 0.00001 || Math.abs(value) >= 1e12) ? value.toExponential(4) : number.format(value)
const date = (time: number | null) => time ? siteDateTime(time, true) : '—'
const clock = (time: number | null) => time ? siteDateTime(time, true).slice(11) : '—'
const matches = (text: string, term: string) => term.trim().toLowerCase().split(/\s+/)
  .every(word => text.toLowerCase().includes(word))
const analog = computed(() => props.points.filter(isAnalog))
const devices = computed(() => new Map(analog.value.map(p => [p.id, p])))
const sources = computed(() => analog.value.filter(p => matches([p.device,p.name,p.id,p.unit,p.gatewayId].join(' '), sourceQuery.value)))
const templates = computed(() => presets(analog.value))
const items = computed(() => catalog.value?.items ?? [])
const visible = computed(() => items.value.filter(p => matches([p.name,p.formula,p.unit,p.gatewayId].join(' '), query.value)))
const current = computed(() => visible.value.find(p => p.id === selection.value) ?? visible.value[0])
const canManage = computed(() => catalog.value?.canManage && !failed.value)
const result = computed(() => draft.value ? preview.value?.item : current.value)
const unreachable = computed(() => failed.value || props.telemetryError)
function unavailable(p: Calculated) {
  return unreachable.value || p.stale || (!draft.value && p.inputs.some(i => devices.value.get(i.pointId)?.quality === 'stale'))
}
const report = computed(() => draft.value ? preview.value :
  trend.value?.item.id === current.value?.id && trend.value?.item.version === current.value?.version ? trend.value : undefined)
const series = computed(() => report.value ? [{
  id: report.value.item.id || 'preview', name: report.value.item.name, samples: report.value.samples,
  color: 'var(--theme-chart-primary)', dash: '',
}] : [])
let catalogRequest: AbortController | undefined
let detailRequest: AbortController | undefined
let writeRequest: AbortController | undefined
let timer: number | undefined

function choose(item: Calculated | undefined) {
  selection.value = item?.id || ''
  updateRouteQuery({ calc: selection.value || null })
  feedback.value = ''
  listOpen.value = false
  void nextTick(() => editor.value?.scrollTo(0, 0))
}
function resetDetail() {
  detailRequest?.abort()
  trend.value = undefined
  trendError.value = ''
}
async function loadTrend() {
  const p = current.value
  if (!history.value || !p || draft.value || failed.value) return
  detailRequest?.abort()
  const controller = detailRequest = new AbortController()
  try {
    const data = asDetail(await request<Detail>(controller.signal, { id:p.id }), p.id)
    if (controller.signal.aborted) return
    if (p.version !== data.item.version) {
      trend.value = undefined
      trendError.value = '公式已更新，请刷新'
    } else {
      trend.value = data
      trendError.value = ''
    }
  } catch (e) {
    if (controller.signal.aborted) return
    if (e instanceof CalcError && [401,403,404].includes(e.status)) trend.value = undefined
    trendError.value = trend.value ? '刷新失败 · 保留上次曲线' : '暂时无法读取曲线'
  }
}
watch(() => [current.value?.id, current.value?.version, history.value].join('/'), () => {
  resetDetail()
  if (!refreshing.value && !busy.value) void loadTrend()
}, { flush:'sync' })

async function refresh() {
  if (refreshing.value || draft.value || busy.value || deleting.value) return
  const controller = catalogRequest = new AbortController()
  refreshing.value = true
  try {
    const data = asCatalog(await request<Catalog>(controller.signal))
    if (controller.signal.aborted) return
    catalog.value = data
    if (!selection.value) selection.value = data.items[0]?.id ?? ''
    failed.value = false
    error.value = ''
    void loadTrend()
  } catch (e) {
    if (controller.signal.aborted) return
    failed.value = true
    if (e instanceof CalcError && [401,403,404,409].includes(e.status)) {
      catalog.value = undefined
      error.value = e.status === 403 || e.status === 401 ? '无虚拟测点查看权限' : '本站暂未开放虚拟测点'
    } else error.value = catalog.value ? '刷新失败 · 保留上次记录' : '虚拟测点读取失败'
  } finally {
    if (controller === catalogRequest) refreshing.value = false
  }
}
function poll() { if (!document.hidden) void refresh() }
onMounted(() => {
  void refresh()
  timer = window.setInterval(poll, 10_000)
  document.addEventListener('visibilitychange', poll)
})
onBeforeUnmount(() => {
  catalogRequest?.abort()
  detailRequest?.abort()
  writeRequest?.abort()
  window.clearInterval(timer)
  document.removeEventListener('visibilitychange', poll)
})

function pause() {
  catalogRequest?.abort()
  refreshing.value = false
  detailRequest?.abort()
  error.value = feedback.value = ''
}
function edit(item?: Calculated, copy = false) {
  pause()
  resetDetail()
  preview.value = undefined
  draft.value = { id: !copy && item ? item.id : null, version: !copy && item ? item.version : 0,
    name: copy && item ? item.name.slice(0, 35) + ' 副本' : item?.name ?? '', formula: item?.formula ?? '' }
  listOpen.value = conflict.value = false
  sourceQuery.value = ''
  void nextTick(() => { nameField.value?.focus(); nameField.value?.select() })
}
function cancel() {
  draft.value = undefined
  deleting.value = preview.value = undefined
  listOpen.value = conflict.value = false
  error.value = ''
  void refresh()
}
function insert(token: string) {
  const field = area.value
  if (!draft.value || !field) return
  const start = field.selectionStart, end = field.selectionEnd
  const raw = draft.value.formula
  if (raw.length + token.length - (end - start) > 256) { error.value = '算式最多 256 个字符'; return }
  draft.value.formula = raw.slice(0,start) + token + raw.slice(end)
  listOpen.value = false
  void nextTick(() => {
    field.focus()
    field.setSelectionRange(start + token.length, start + token.length)
  })
}
function useTemplate(t: { name:string; formula:string }) {
  if (!draft.value) edit()
  if (!draft.value) return
  if (!draft.value.name.trim() || templates.value.some(v => v.name === draft.value?.name)) draft.value.name = t.name
  draft.value.formula = t.formula
  void nextTick(() => { area.value?.focus(); area.value?.setSelectionRange(t.formula.length, t.formula.length) })
}
watch(() => [draft.value?.name,draft.value?.formula], () => {
  preview.value = undefined
  if (!conflict.value) error.value = ''
})
async function submit(action: 'preview' | 'save' | 'delete') {
  if (busy.value || !canManage.value) return
  const item = action === 'delete' ? deleting.value : draft.value
  if (!item || (action === 'save' && !preview.value)) return
  const body = action === 'delete' ? { action, id:item.id, version:item.version }
    : { action, id:item.id, version:item.version, name:item.name.trim(), formula:item.formula.trim() }
  busy.value = true
  error.value = ''
  const controller = writeRequest = new AbortController()
  try {
    if (action === 'preview') {
      preview.value = undefined
      const detail = asDetail(await request<Detail>(controller.signal, { body }))
      if (controller.signal.aborted) return
      preview.value = detail
      void nextTick(() => editor.value?.querySelector('.result')?.scrollIntoView({ block:'nearest' }))
      return
    }
    const data = asCatalog(await request<Catalog>(controller.signal, { body }))
    if (controller.signal.aborted) return
    catalog.value = data
    draft.value = deleting.value = preview.value = undefined
    query.value = ''
    choose(action === 'delete' ? data.items[0] : data.items.find(p => item.id ? p.id === item.id : p.name === item.name.trim()))
    feedback.value = action === 'delete' ? '已删除' : '已保存'
    void loadTrend()
  } catch (e) {
    if (controller.signal.aborted) return
    if (e instanceof CalcError && [401,403].includes(e.status)) {
      catalog.value = draft.value = deleting.value = preview.value = undefined
      error.value = '没有操作权限，请刷新'
    } else {
      if (e instanceof CalcError && [404,409].includes(e.status) && item.id && !e.message.includes('同名')) {
        conflict.value = true
        preview.value = undefined
      }
      error.value = e instanceof CalcError ? e.message : action === 'preview' ? '试算失败，请重试' : '操作未确认，请刷新核对'
    }
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main class="business-page calculated">
    <header class="top">
      <button type="button" class="btn" :disabled="busy" @click="updateRouteQuery({ tab:null,calc:null })"><ArrowLeft :size="15" />实时测点</button>
      <h1>虚拟测点</h1>
      <span v-if="!draft && catalog" class="muted count">{{ items.length }} / 64</span>
      <div class="actions" v-if="!draft">
        <span v-if="feedback" role="status" class="good">{{ feedback }}</span>
        <button v-if="items.length" type="button" class="btn narrow" @click="listOpen=!listOpen"><List :size="15" />{{ listOpen ? '详情' : '目录' }}</button>
        <button class="btn" type="button" :disabled="refreshing" @click="refresh"><RefreshCw :size="14" />刷新</button>
        <button v-if="canManage" class="btn primary" type="button" :disabled="items.length >= 64" @click="edit()"><Plus :size="15" />新建测点</button>
      </div>
      <div class="actions" v-else>
        <button type="button" class="btn narrow" :disabled="busy" @click="listOpen=!listOpen"><List :size="15" />{{ listOpen ? '返回算式' : '插入测点' }}</button>
        <button type="button" class="btn" :disabled="busy" @click="cancel"><X :size="15" />取消</button>
      </div>
    </header>

    <div v-if="!draft && !deleting && error" role="alert" class="warn">{{ error }}</div>
    <div v-if="!catalog" class="business-surface blank">{{ refreshing ? '正在读取虚拟测点…' : '暂无可用目录' }}</div>
    <section v-else-if="!draft && !items.length" class="business-surface blank">
      <Calculator :size="34" :stroke-width="1.5" />
      <h2>暂无虚拟测点</h2>
      <template v-if="canManage">
        <div v-if="templates.length" class="examples">
          <button type="button" class="btn" v-for="t in templates" :key="t.formula" :title="t.formula" @click="useTemplate(t)">
            <Plus :size="14" />{{ t.name }}
          </button>
        </div>
      </template>
    </section>
    <div v-else class="workspace" :class="{ 'list-open':listOpen }">
      <aside class="business-surface directory">
        <header>
          <h2>{{ draft ? '来源测点' : '测点目录' }} <small>{{ draft ? sources.length : visible.length }}</small></h2>
          <label v-if="draft" class="filter"><Search :size="15" /><input v-model="sourceQuery" type="search" aria-label="筛选来源测点" placeholder="设备、测点、单位" /></label>
          <label v-else class="filter"><Search :size="15" /><input type="search" v-model="query" aria-label="筛选虚拟测点" placeholder="名称、算式、网关" /></label>
        </header>
        <div class="entries" v-if="draft">
          <button class="entry" v-for="p in sources" type="button" :disabled="busy" :key="p.id" :aria-label="'插入 ' + p.id"
            @click="insert('[' + p.id + ']')">
            <span><strong><SearchHit :text="p.device + ' · ' + p.name" :query="sourceQuery" /></strong>
              <small><SearchHit :text="p.id" :query="sourceQuery" /> · {{ p.quality === 'stale' ? '失效' : fmt(p.value) }} {{ p.unit }}</small>
            </span><Plus :size="15" />
          </button>
          <p v-if="!sources.length" class="muted">{{ sourceQuery ? '未找到来源测点' : '暂无可用模拟量' }}</p>
        </div>
        <div class="entries" v-else>
          <button v-for="item in visible" :key="item.id" class="entry" type="button" :aria-pressed="item.id === current?.id" @click="choose(item)">
            <span><strong><SearchHit :text="item.name" :query="query" /></strong>
              <small><b :class="unavailable(item) ? 'warn':'good'">{{ unavailable(item) ? '失效' : fmt(item.value) + ' ' + item.unit }}</b>
                <SearchHit :text="item.gatewayId" :query="query" /></small>
            </span><ChevronRight :size="15" />
          </button>
          <p v-if="!visible.length" class="muted">未找到虚拟测点</p>
        </div>
      </aside>

      <section ref="editor" class="business-surface inspector" aria-label="虚拟测点详情">
        <form v-if="draft" @submit.prevent="submit('preview')" class="editor">
          <h2>{{ draft.id ? '编辑测点' : '新建测点' }} <small v-if="draft.version">版本 {{ draft.version }}</small></h2>
          <label class="name">名称<input ref="nameField" v-model="draft.name" :disabled="busy" aria-label="测点名称" required maxlength="40" autocomplete="off" /></label>
          <div v-if="templates.length && !draft.id" class="examples">
            <span class="muted">套用</span>
            <button v-for="t in templates" :key="t.formula" :title="t.formula" :disabled="busy" type="button" class="btn" @click="useTemplate(t)">{{ t.name }}</button>
          </div>
          <div class="formula-bar"><label for="calc-formula">算式</label>
            <button v-for="op in ['+', '-', '*', '/', '(', ')']" :key="op" type="button" :aria-label="'插入 ' + op" :disabled="busy"
              class="btn op" @click="insert('()'.includes(op) ? op : ' ' + op + ' ')">{{ op === '*' ? '×' : op === '/' ? '÷' : op }}</button>
          </div>
          <textarea ref="area" v-model="draft.formula" required :disabled="busy" id="calc-formula" :spellcheck="false"
            rows="3" placeholder="[in1.p] - [out1.p]" maxlength="256" @keydown.ctrl.enter.prevent="submit('preview')" />
          <div class="limits"><span>同一网关 · 最多 16 个测点</span><span>{{ draft.formula.length }} / 256</span></div>
          <div class="form-actions">
            <button v-if="conflict" type="button" class="btn" @click="cancel">重新读取</button>
            <button v-if="conflict && items.length < 64" type="button" class="btn" @click="draft.id=null; draft.version=0; conflict=false; error=''">另存为新测点</button>
            <button type="submit" class="btn" :disabled="busy || conflict || !draft.name.trim() || !draft.formula.trim()"><Calculator :size="15" />试算</button>
            <button type="button" class="btn primary" :disabled="busy || !preview || conflict" @click="submit('save')"><Check :size="15" />保存测点</button>
          </div>
          <p v-if="error" class="warn" role="alert">{{ error }}</p>
        </form>
        <header v-else-if="current" class="title">
          <h2>{{ current.name }} <small>版本 {{ current.version }}</small></h2>
          <div v-if="canManage" class="actions">
            <button type="button" class="btn" @click="edit(current)"><Pencil :size="14" />编辑</button>
            <button type="button" class="btn" :disabled="items.length >= 64" @click="edit(current, true)"><Copy :size="14" />复制</button>
            <button type="button" class="btn" @click="pause(); deleting=current"><Trash2 :size="14" />删除</button>
          </div>
        </header>
        <p class="blank" v-else>未找到虚拟测点</p>
        <template v-if="result">
          <div class="result">
            <div class="reading">
              <span>{{ draft ? '试算结果' : '计算值' }}</span>
              <strong :class="unavailable(result) ? 'warn' : ''">{{ unavailable(result) ? '失效' : fmt(result.value) }}</strong>
              <small>{{ result.unit }}</small>
            </div>
            <span v-if="unavailable(result)" class="warn" role="status">{{ unreachable ? '连接中断' : result.reason || '来源测点失效' }}</span>
            <div v-if="!draft" class="expression"><code>{{ result.formula }}</code></div>
            <div class="context">
              <span>{{ result.source === 'ingest' ? '设备上报' : '网关采集' }} · {{ result.gatewayId }}</span>
              <span>采样 {{ date(result.sampleTime) }}</span><span>最近接收 {{ date(result.lastReceivedAt) }}</span>
            </div>
            <div v-if="!draft" class="context">
              <a v-if="history" :href="routeHref('history',{view:'calculated',calc:result.id})">历史趋势</a>
              <a v-if="canOpen('reports')" href="#/reports?view=calculated">运行报表</a>
              <a v-if="canOpen('my-dashboard')" href="#/my-dashboard?view=calculated">我的看板</a>
              <a v-if="canOpen('twin')" href="#/twin?view=calculated">三维看板</a>
            </div>
          </div>
          <section v-if="history" class="trend">
            <h3>近 5 分钟 <small v-if="report">{{ report.samples.length }} 条 · {{ clock(report.generatedAt) }} {{ draft ? '试算' : '更新' }}</small></h3>
            <p v-if="trendError" role="status" class="warn">{{ trendError }}</p>
            <CompareChart v-if="report" class="plot" :series="series" :hours="5 / 60" :precision="5" :unit="report.item.unit"
              :window="{start:report.generatedAt-300000,end:report.generatedAt}" time-zone="Asia/Shanghai"
              label="虚拟测点趋势" :zero-floor="false" review empty="暂无有效读数" />
            <p v-else-if="!trendError" class="muted">{{ failed ? '无法读取趋势' : '正在读取趋势…' }}</p>
          </section>
          <section class="inputs">
            <h3>来源测点 <small>{{ result.inputs.length }}</small></h3>
            <div class="input-row" v-for="p in result.inputs" :key="p.pointId">
              <div>
                <component :is="draft ? 'span' : 'a'" :href="draft ? undefined : routeHref('points',{point:p.pointId})">
                  {{ devices.get(p.pointId)?.device }} {{ devices.get(p.pointId)?.name }}
                </component>
                <small>{{ p.pointId }}</small>
              </div>
              <b v-if="p.stale || unreachable || (!draft && devices.get(p.pointId)?.quality === 'stale')" class="warn">失效</b>
              <b v-else>{{ fmt(p.value) }} {{ p.unit }}</b>
              <time :title="date(p.sampleTime)">{{ clock(p.sampleTime) }}</time>
            </div>
          </section>
          <footer v-if="!draft">{{ result.updatedBy }} · {{ date(result.updatedAt) }} 修改</footer>
        </template>
      </section>
    </div>
    <OpsDialog v-if="deleting" title="删除虚拟测点" :subtitle="deleting.name" :busy="busy" v-slot="{ close: dismissDialog }" @close="cancel">
      <p class="expression">{{ deleting.formula }}</p>
      <p class="warn" v-if="error" role="alert">{{ error }}</p>
      <div class="form-actions">
        <button class="btn" type="button" :disabled="busy" @click="conflict ? cancel() : dismissDialog()">{{ conflict ? '重新读取' : '取消' }}</button>
        <button class="btn danger" type="button" :disabled="busy || conflict" @click="submit('delete')">确认删除</button>
      </div>
    </OpsDialog>
  </main>
</template>

<style scoped src="./calculatedPoints.css"></style>
