<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import { computed, inject, ref, type Ref } from 'vue'
import { Check, Pin, RotateCcw, Save, Search, X } from 'lucide-vue-next'
import { activeScenes, sceneNames } from './projectScenes'
import { canOpen } from './permissions'
import { platformRouteRestriction } from './platformAuthorization'
import { formatValue, qualityText } from './useWorkbench'
import { ownerKey, readPreferences, pointOrder, serialize, savePreferences, type Scope } from './observingPreferences'
import type { Telemetry } from './model'

const props = defineProps<{ scope:Scope }>()
const frame = inject<Readonly<Ref<Telemetry | undefined>>>('receivedTelemetry')
const source = computed(() => frame?.value?.points ?? [])
const titles = { patrol:'企业巡视', distribution:'配电监测', monitoring:'实时测点' }
const key = ownerKey(props.scope)
const draft = ref(readPreferences())
const original = ref(serialize(props.scope, draft.value))
const dirty = computed(() => original.value !== serialize(props.scope,draft.value))
const message = ref('')
const issue = ref(false)
function reset(builtin = false) {
  draft.value = readPreferences(builtin)
  if (!builtin) original.value = serialize(props.scope, draft.value)
  issue.value = false
  message.value = builtin && dirty.value ? '已载入默认值，保存后生效' : ''
}
function save() {
  const error = key===ownerKey(props.scope) ? savePreferences(props.scope,draft.value,original.value) : '账号已变更，请刷新后重试'
  issue.value = Boolean(error)
  message.value = error || '已保存，下次进入对应页面生效'
  if (!error) original.value = serialize(props.scope,draft.value)
}
const allow = (route:'energy'|'load-analysis'|'tariffs'|'overview') => canOpen(route) && !platformRouteRestriction(route)
const overview = computed(() => allow('overview'))
const analysis = computed(() => allow('load-analysis') || allow('energy') || allow('tariffs'))
const stats = computed(() => ({
  alarm: source.value.filter(p => p.quality==='alarm').length,
  stale: source.value.filter(p => p.quality==='stale').length,
}))
const term = ref('')
const pins = computed(() => new Set(draft.value.pins))
const candidates = computed(() => source.value.filter(p => !pins.value.has(p.id) &&
  [p.id,p.device,p.name].join(' ').toLowerCase().includes(term.value.trim().toLowerCase())))
const points = computed(() => [...source.value].sort((a,b) => pointOrder(a,b,draft.value)).slice(0,6))
const circuits = computed(() => source.value.filter(p => p.unit==='kW' && /^(?:in1|out\d+)\.p$/.test(p.id)))
const chosen = computed(() => circuits.value.find(p => p.id===draft.value.circuit))
const profiles = activeScenes.filter(s => s !== 'microgrid')
const scenes = computed(() => {
  const start = profiles.findIndex(p => p===draft.value.first)
  return start < 1 ? profiles : profiles.slice(start).concat(profiles.slice(0,start))
})
function togglePin(id:string) {
  message.value = ''
  if (pins.value.has(id)) {
    draft.value.pins = draft.value.pins.filter(p => p!==id)
    if (!draft.value.pins.length && draft.value.priority==='pinned') draft.value.priority='normal'
  }
  else if (draft.value.pins.length < 12) { draft.value.pins.push(id); draft.value.priority='pinned' }
}
const pointLabel = (id:string) => {
  const p = source.value.find(p=>p.id === id)
  return p ? p.device+' · '+p.name : id+' · 暂不可用'
}
const missingPin = computed(() => props.scope==='monitoring' && draft.value.priority==='pinned' && !draft.value.pins.length)
</script>
<template>
  <form class="observing business-surface" @submit.prevent="save" @change="message=''" @input="message=''">
    <header><h2>{{ titles[scope] }}</h2><span>本机 · 当前账号</span></header>
    <div class="preference-grid">
      <section v-if="scope==='patrol'">
        <h3>项目巡视</h3>
        <label>首个项目
          <select aria-label="首个项目" v-model="draft.first">
            <option value="order">按项目顺序</option><option value="issues">优先展示异常项目</option>
            <option v-for="p in profiles" :key="p" :value="p">{{ sceneNames[p] }}</option>
          </select>
        </label>
        <label v-if="profiles.length>1">自动轮播
          <select aria-label="自动轮播" v-model="draft.cycle"><option :value="0">手动切换</option>
            <option v-for="v in [12,30,60]" :key="v" :value="v">每 {{ v }} 秒切换</option>
          </select>
        </label>
        <label>总览刷新
          <select aria-label="总览刷新" v-model="draft.refresh"><option v-for="v in [20,30,60,120]" :key="v" :value="v">每 {{ v }} 秒</option></select>
        </label>
        <h3>分站数据</h3>
        <label>功率趋势
          <select aria-label="功率趋势" v-model="draft.hours"><option :value="6">6 小时</option><option :value="24">24 小时</option><option :value="168">7 天</option></select>
        </label>
        <label>默认明细
          <select aria-label="默认明细" v-model="draft.panel"><option value="stations">分站电量</option><option value="alarms">异常跟踪</option></select>
        </label>
      </section>
      <section v-else-if="scope==='monitoring'">
        <h3>列表显示</h3>
        <label>设备目录
          <select aria-label="设备目录" v-model="draft.tree"><option value="open">展开</option><option value="closed">折叠设备</option><option value="hidden">隐藏目录</option></select>
        </label>
        <label>优先显示
          <select aria-label="优先显示" v-model="draft.priority"><option value="normal">按默认排序</option><option value="abnormal">越限与失效优先</option><option value="pinned">关注测点置顶</option></select>
        </label>
        <label>默认排序
          <select aria-label="默认排序" v-model="draft.order"><option value="original">采集顺序</option><option value="device">设备名称</option><option value="name">测点名称</option><option value="recent">最新采样优先</option></select>
        </label>
        <h3>关注测点 <small>{{ draft.pins.length }} / 12</small></h3>
        <div class="pin-list">
          <button v-for="id in draft.pins" :key="id" type="button" class="remove" :aria-label="'移除关注 '+id" @click="togglePin(id)">
            {{ pointLabel(id) }}<X :size="14" />
          </button>
        </div>
        <div class="finder"><Search :size="15"/><input type="search" @keydown.enter.prevent aria-label="查找关注测点" placeholder="设备、测点或编号" v-model.trim="term"></div>
        <div class="point-choices">
          <button v-for="p in candidates" type="button" :key="p.id" :disabled="pins.size>=12"
            :aria-label="'关注 '+p.id" @click="togglePin(p.id)">
            <span><SearchHit :text="p.device" :query="term" /> · <SearchHit :text="p.name" :query="term" /> <small class="code"><SearchHit :text="p.id" :query="term" /></small></span><Pin :size="14"/>
          </button>
          <p v-if="!candidates.length">{{ source.length ? '无匹配测点' : '暂无可用测点' }}</p>
        </div>
      </section>
      <section v-else>
        <template v-if="overview">
          <h3>运行总览</h3>
          <label>负荷曲线
            <select aria-label="负荷曲线" v-model="draft.range">
              <option value="auto">自动 · 优先近 5 分钟</option><option value="1">1 小时</option>
              <option value="6">6 小时</option><option value="24">24 小时</option><option value="168">7 天</option>
            </select>
          </label>
          <label>进出线运行表
            <select aria-label="进出线运行表" v-model="draft.details"><option value="auto">根据屏幕大小</option><option value="open">默认展开</option><option value="closed">默认收起</option></select>
          </label>
          <label>首选设备组
            <select aria-label="首选设备组" v-model="draft.group"><option value="low">低压回路</option><option value="high">高压设备</option></select>
          </label>
        </template>
        <template v-if="analysis">
          <h3>分析回路</h3>
          <label>默认功率测点
            <select aria-label="默认功率测点" v-model="draft.circuit" :disabled="!circuits.length">
              <option v-if="!chosen" :value="draft.circuit">{{ draft.circuit }} · 暂不可用</option>
              <option v-for="p in circuits" :key="p.id" :value="p.id">{{ p.device }} · {{ p.id }}</option>
            </select>
          </label>
          <p>从设备进入时优先使用已选回路。</p>
        </template>
      </section>
      <section class="preview">
        <template v-if="scope==='patrol'">
          <h3>巡视顺序 <small>{{ draft.cycle && profiles.length>1 ? '每轮 '+draft.cycle*profiles.length+' 秒' : '手动切换' }}</small></h3>
          <p v-if="draft.first==='issues'">从首个异常项目开始，无异常时按项目顺序。</p>
          <div v-for="(p,i) in scenes" :key="p" class="reading">
            <span><b>{{ i+1 }}</b>{{ sceneNames[p] }}</span>
            <small>{{ draft.cycle && profiles.length>1 ? '+' + (i*draft.cycle) + ' 秒' : '' }}</small>
          </div>
          <p v-if="!scenes.length">当前组合暂无独立子站</p>
          <h3>刷新范围</h3><p>企业总览和多站分析每分钟请求约 {{ 60/draft.refresh }} 次，后台标签页暂停。网关采样频率保持不变。</p>
        </template>
        <template v-else-if="scope==='monitoring'">
          <h3>排序预览 <small>前 {{ points.length }} 项</small></h3>
          <p>全部 {{ source.length }}　越限 {{ stats.alarm }}　失效 {{ stats.stale }}</p>
          <div class="reading" v-for="p in points" :key="p.id">
            <span><Pin v-if="pins.has(p.id)" :size="14" />{{ p.device }} · {{ p.name }}<small>{{ p.id }}</small></span>
            <strong>{{ formatValue(p) }}<small v-if="p.quality!=='good'">{{ qualityText(p) }}</small></strong>
          </div>
          <p v-if="!points.length">暂无可用测点</p>
        </template>
        <template v-else>
          <h3 v-if="analysis">当前功率 <small>kW</small></h3>
          <div v-if="analysis">
            <div class="reading" v-for="p in circuits" :key="p.id" :class="{chosen:chosen?.id===p.id}">
              <span><Check v-if="chosen?.id===p.id" :size="15"/>{{ p.device }}</span><strong>{{ formatValue(p) }}</strong>
            </div>
            <p v-if="!chosen">默认测点不可用时沿用页面首个回路。</p>
          </div>
          <h3>应用页面</h3>
          <div v-if="overview" class="reading"><span>运行总览</span><span>{{ draft.group==='low'?'低压回路':'高压设备' }}</span></div>
          <div v-for="name in [allow('energy')?'用能分析':'',allow('load-analysis')?'负荷分析':'',allow('tariffs')?'分时电费':''].filter(Boolean)" :key="name" class="reading">
            <span>{{ name }}</span><span>{{ chosen?.device || '默认回路' }}</span>
          </div>
        </template>
      </section>
    </div>
    <footer>
      <button class="button" type="button" @click="reset(true)"><RotateCcw :size="14" />恢复默认</button>
      <span role="status" :class="{issue:issue||missingPin}">{{ missingPin ? '请选择关注测点' : message || (dirty?'有未保存的更改':'') }}</span>
      <button v-if="dirty || issue" class="button" type="button" @click="reset(false)">{{ issue?'重新读取':'撤销更改' }}</button>
      <button class="button commit" type="submit" :disabled="!dirty || missingPin"><Save :size="14"/>保存设置</button>
    </footer>
  </form>
</template>
<style scoped>
.observing { min-width:0; container-type:inline-size; color:var(--theme-text); font-size:14px }
.observing h2,.observing h3,.observing p { margin:0 }
.observing header,.observing footer,.reading,.observing h3,.finder,.point-choices button,.pin-list button,.button { display:flex; align-items:center; gap:8px; flex-wrap:wrap }
.observing header,.observing footer { padding:12px 16px; min-height:46px; border-bottom:1px solid var(--business-rule) }
.observing h2 { font-size:16px }
.observing header span,.observing small,.observing p,footer span { font-size:13px; color:var(--theme-text-muted); line-height:1.6 }
.observing header span { margin-left:auto }
.observing h3 { font-size:14px; font-weight:650; margin:22px 0 10px; justify-content:space-between }
.observing h3:first-child { margin-top:0 }
.observing small { font-weight:400; font-size:12px }
.preference-grid { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr) }
.preference-grid section { min-width:0; padding:16px }
.preference-grid .preview { border-inline-start:1px solid var(--business-rule); background:color-mix(in srgb,var(--theme-row) 56%, transparent) }
.observing label { display:grid; grid-template-columns: minmax(108px,.65fr) minmax(0,1fr); gap:10px; align-items:center; min-height:49px; border-bottom:1px solid var(--business-rule) }
.observing label + p { margin-top:9px }
.finder,.observing select,.observing :deep([data-search-select-trigger]) { width:100%; min-width:0; color:inherit; min-height:34px; font:inherit; border:1px solid var(--theme-border); border-radius:var(--business-control-radius); padding:0 9px; background:var(--theme-row) }
.finder { flex-wrap:nowrap; color:var(--theme-text-muted) }
.finder input { background:transparent; border:0; color:var(--theme-text); font:inherit; flex:1; min-width:0; outline:0 }
.finder:focus-within { border-color:var(--theme-link) }
.reading,.point-choices button { flex-wrap:nowrap; width:100%; justify-content:space-between; padding:10px 4px; border-bottom:1px solid var(--business-rule); font-size:13px; overflow-wrap:anywhere; text-align:left }
.reading strong { flex:none; text-align:right; font-variant-numeric:tabular-nums }
.reading small { display:block }
.reading b,.reading svg { color:var(--theme-link); margin-inline-end:8px; vertical-align:middle }
.point-choices .code { margin-left:6px }
.point-choices { max-height:222px; overflow:auto }
.pin-list { display:flex; flex-wrap:wrap; gap:6px; margin-bottom:10px }
.pin-list button,.point-choices button { cursor:pointer; color:inherit; background:none; border-inline:none; border-top:none }
.pin-list button { background:var(--theme-accent-soft); color:var(--theme-link); padding:6px 8px; border:1px solid var(--theme-accent-border); font-size:12px }
.pin-list svg,.point-choices svg { flex:none }
.reading.chosen,.point-choices button:hover { background:var(--theme-accent-soft); color:var(--theme-link) }
.observing footer { border-bottom:0; border-top:1px solid var(--business-rule) }
.observing footer span { flex:1; text-align:right }
footer .issue { color:var(--theme-danger,#cf5b55) }
.observing .button { border:1px solid var(--theme-border); border-radius:var(--business-control-radius); min-height:34px; padding:0 12px; background:var(--theme-row); color:inherit; font-weight:600; cursor:pointer; font-size:13px; justify-content:center }
.observing .commit { background:var(--theme-accent); color:var(--theme-on-accent,#fff); border-color:transparent }
.observing button:hover { border-color:var(--theme-link) }
.observing button:disabled { cursor:default; opacity:.55 }
@media screen and (min-width:1151px) {
  .observing { min-height:100%; display:flex; flex-direction:column }
  .preference-grid { flex:1 }
  .preference-grid > section:has(.point-choices) { display:flex; flex-direction:column }
  .point-choices { flex:1 0 160px; height:0; max-height:none }
}
@container (max-width:730px) {
  .preference-grid { grid-template-columns:1fr }
  .preference-grid .preview { border-inline-start:0; border-top:1px solid var(--business-rule) }
  .observing footer span { order:-1; flex-basis:100%; text-align:left }
  .observing footer span:empty { display:none }
  .observing footer { padding:10px }
  .observing footer .button { flex:auto; padding:0 6px }
}
</style>
