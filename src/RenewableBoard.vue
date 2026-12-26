<script setup lang="ts">
import { sourceBadge } from './readingEvidence'
import { computed } from 'vue'
import { Activity, BatteryCharging, ChartNoAxesCombined, CircuitBoard, Gauge, Sun, Zap } from 'lucide-vue-next'
import { pointNumber } from './pointDisplay'
import { spread, number } from './storageOperations'
import { siteDateTime } from './energyCalendar'
import type { Point } from './model'
import RenewableFlow from './RenewableFlow.vue'

const props = defineProps<{
  solar?: boolean; code?: string; points?: Map<string,Point>; source:string; time?:number|null; interval?:number
  fleet?: { id: string; name: string; gateway: string; status: string; power: string; day: string; coverage: string }[]
  summary: string[][]; status:string; note?:string
}>()
const read = (key:string) => props.points?.get(key)?.value
const show = (key:string) => {
  const point = props.points?.get(key)
  return point?.value == null ? '—' : pointNumber(point.id,point.value)
}
const prefix = computed(() => props.solar ? (props.code ?? 'station') + '.' : 'ess1.')
const gauge = computed(() => props.solar ? 'eff' : 'soc')
const fraction = computed(() => Math.min(100,Math.max(0,read(gauge.value) ?? 0)))
const alarms = computed(() => [...(props.points?.values() ?? [])].filter(p=>p.quality==='alarm'))
const direction = computed(() => {
  const ac = read('p'), dc = read('pdc')
  if (read('s') !== 1 || !ac || !dc || Math.sign(ac)!==Math.sign(dc) || (props.solar && ac<0)) return 0
  const times = ['p','pdc','s'].map(k=>props.points!.get(k)!.time)
  return Math.max(...times)-Math.min(...times) <= (props.interval ?? 0) ? Math.sign(ac) : 0
})
const groups = computed(() => [
  { title:props.solar ? '光伏阵列' : '电池管理系统 · BMS', icon:props.solar ? Sun : BatteryCharging,
    fields:props.solar ? [['irr','组件面辐照度'],['panel','组件温度'],['udc','直流电压'],['idc','直流电流'],['temp','逆变器温度'],['q','无功功率'],['kva','视在功率']] :
      [['soh','健康状态 SOH'],['vmin','单体最低电压'],['vmax','单体最高电压'],['tmin','单体最低温度'],['tmax','单体最高温度'],['insulation','对地绝缘']] },
  { title:'交流侧参数', icon:Activity, fields:[['u','线电压'],['i','电流'],['f','频率'],['pf','功率因数'],['ia','A 相电流'],['ib','B 相电流'],['ic','C 相电流']] },
])
const drive = computed(() => props.solar ? [['pdc','直流功率'],['p','交流有功']] :
  [['udc','直流电压'],['idc','直流电流'],['temp','变流器温度'],['q','无功功率'],['kva','视在功率']])
const differences = computed(() => (['v','t'] as const).map(key => {
  const diff = spread(props.points ?? new Map(),key)
  return [key==='v'?'单体压差':'单体温差', diff.reason || number(diff.value,key==='v'?0:1),diff.reason?'':key==='v'?'mV':'℃']
}))
const flow = computed(() => [[props.solar ? '光伏阵列' : '电池组','pdc'],[props.solar?'并网逆变器':'双向变流器','p'],['交流母线','s']])
</script>

<template>
  <div class="board-space">
    <div class="board">
      <section class="panel scene">
        <h2><Zap/>{{ solar?'光伏发电功率流':'储能充放电功率流' }}<small v-if="time || sourceBadge(source)">{{ [sourceBadge(source), time ? siteDateTime(time,true).slice(11) + ' 北京时间' : ''].filter(Boolean).join(' · ') }}</small></h2>
        <div class="flow-stage" :class="{'pv-machine':solar}">
          <RenewableFlow :solar="!!solar" :direction="direction" :soc="read('soc')"/>
        </div>
        <div class="converters">
          <div v-for="[label,key] of flow" :key="key" :data-gateway-point="prefix+key">
            <span>{{ label }}</span>
            <strong :class="{warn:points?.get(key)?.quality==='alarm'}" v-if="key!=='s'">{{ show(key) }} <small>{{ key==='pdc'?'kW DC':'kW AC' }}</small></strong>
            <b v-else :class="{warn:read('s')!==1}">{{ read('s')===1?'开关闭合':read('s')===0?'开关分位':'状态未知' }}</b>
          </div>
        </div>
        <aside :class="{warn:!points?.size || alarms.length}">
          <b>{{ status }}</b><span v-if="alarms.length" role="alert">越限 · {{ alarms.map(p=>p.name).join('、') }}</span><span v-else>{{ note }}</span>
        </aside>
      </section>
      <section class="panel conversion">
        <h2><Gauge/>{{ solar?'逆变转换':'变流器 · PCS' }}<small><slot name="devices">{{ solar ? code?.toUpperCase() : 'ESS1' }}</slot></small></h2>
        <div class="dial" :data-gateway-point="prefix+gauge">
          <svg viewBox="0 0 120 120" aria-hidden="true">
            <circle cx="60" cy="60" r="54" fill="none" stroke="#4783a7" stroke-width="5" stroke-dasharray="1 4.65"/>
            <circle cx="60" cy="60" r="46" fill="none" stroke="#24496a" stroke-width="6"/>
            <circle cx="60" cy="60" r="46" fill="none" :stroke="solar?'#52dbff':'#47dec6'" stroke-width="6" pathLength="100" :stroke-dasharray="fraction+' 100'" transform="rotate(-90 60 60)"/>
          </svg>
          <div><strong>{{ show(gauge) }}<small>%</small></strong><span>{{ solar?'逆变效率':'荷电状态' }}</span></div>
        </div>
        <dl>
          <div v-for="[key,label] of drive" :key="key" :data-gateway-point="prefix+key" :class="{warn:points?.get(key)?.quality==='alarm'}">
            <dt>{{ label }}</dt><dd>{{ show(key) }} <small>{{ points?.get(key)?.unit }}</small></dd>
          </div>
        </dl>
      </section>
      <section class="panel daily">
        <h2><ChartNoAxesCombined/>{{ solar?'今日发电':'今日充放电' }}</h2>
        <dl><div v-for="[label,value,unit] of summary" :key="label">
          <dt>{{ label }}</dt><dd>{{ value }} <small>{{ unit }}</small></dd>
        </div></dl>
      </section>
      <section v-for="(group,index) in groups" :key="group.title" class="panel" :class="index?'grid':'sensors'">
        <h2><component :is="group.icon"/>{{ fleet ? (index ? '分机发电量 · 今日' : '逆变器实时出力') : group.title }}</h2>
        <dl v-if="fleet" class="wall-fleet">
          <div v-for="device in fleet" :key="device.id">
            <dt>{{ device.name }}<small>{{ index ? device.coverage : device.gateway }}</small></dt>
            <dd :class="{ warn: !index && device.status !== '在线' }">{{ index ? device.day : device.power }}
              <small>{{ index ? 'kWh' : 'kW' }}</small><span v-if="!index">{{ device.status }}</span></dd>
          </div>
        </dl>
        <dl v-else>
          <div v-for="[key,label] of group.fields" :key="key" :data-gateway-point="prefix+key" :class="{warn:points?.get(key)?.quality==='alarm'}">
            <dt>{{ label }}</dt><dd>{{ show(key) }} <small>{{ points?.get(key)?.unit }}</small></dd>
          </div>
          <template v-if="!index && !solar">
            <div v-for="[label,value,unit] of differences" :key="label"><dt>{{ label }}</dt><dd>{{ value }} <small>{{ unit }}</small></dd></div>
          </template>
        </dl>
      </section>
      <section class="panel trend">
        <h2><CircuitBoard/>近 24 小时曲线<nav><slot name="modes"/></nav></h2>
        <slot/>
      </section>
    </div>
  </div>
</template>

<style scoped>
.board-space { container:rw / size; height:100%; min-width:0; overflow:auto; --line:#204362; --cyan:#53dafa; --muted:#a5c4df;
  --theme-chart-primary:#4cdafa; --theme-chart-2:#50e6be; --theme-chart-3:#ffc77a; --theme-chart-grid:#386481; --theme-chart-axis:#accce2;
  --theme-text:#ebf8ff; --theme-text-muted:var(--muted); --theme-surface-raised:#10273f; --business-muted:var(--muted); --business-ink:#ebf8ff;
  background:#061423; color:#ebf8ff; font-variant-numeric:tabular-nums }
.board { display:grid; gap:8px; padding:8px 12px 12px; height:100%; min-height:570px;
  grid-template-columns:22% minmax(0,1fr) 22%; grid-template-rows:56% 1fr;
  grid-template-areas:"conversion scene sensors" "daily trend grid"; font-size:clamp(13px,1.08cqw,21px) }
.panel { display:flex; flex-direction:column; min-width:0; min-height:0; background:linear-gradient(130deg,#102c43,#0a1d31); border:1px solid var(--line); position:relative }
.panel::after { content:''; width:10px; height:5px; border:solid #347597; border-width:0 2px 2px 0; position:absolute; right:-1px;bottom:-1px;pointer-events:none }
.panel h2 { margin:0; display:flex; gap:8px; align-items:center; min-height:clamp(36px,5.3cqh,62px); font-size:1.06em; padding:4px 12px; background:#112f49; border-bottom:1px solid var(--line); position:relative }
h2::before {content:''; width:3px; height:1em; position:absolute; left:-1px; background:var(--cyan) }
h2 svg { width:1.14em;height:1.14em;color:var(--cyan);stroke-width:1.6;flex:none }
h2 small,nav {margin-left:auto}
small,dt,.converters span,.dial span { color:var(--muted); font-weight:400 }
small { font-size:.92em }
.scene { grid-area:scene }
.flow-stage { display:block; flex:1; min-height:0; background:radial-gradient(ellipse at 50% 75%,#134268,transparent 72%) }
.converters { display:grid; grid-template-columns:repeat(3,1fr); text-align:center; margin:4px 0 8px }
.converters>div { display:grid; align-content:center; gap:4px }
.converters>div+div {border-left:1px solid var(--line)}
.converters strong {font-size:clamp(18px,1.8cqw,36px); color:var(--cyan)}
.converters small {font-size:.67em}
.converters b {color:#58e1c1;font-size:1.15em}
aside {background:#10314a;display:flex;align-items:center;gap:12px;justify-content:center;padding:6px 8px;color:var(--muted)}
aside b {color:#57e1c6; flex:none}
.warn,.warn b,.panel .warn dd,.panel .warn strong {color:#ffc478}
.conversion {grid-area:conversion}
.dial { flex:2.6; min-height:0; position:relative; display:grid;place-items:center }
.dial svg { position:absolute; height:98%; width:96% }
.dial div { display:grid; justify-items:center; font-size:clamp(12px,min(1cqw,1.8cqh),22px) }
.dial strong {font-size:1.45em}
.conversion:has([data-gateway-point$=".eff"]) .dial strong {font-size:2em}
.dial small {font-size:.68em}
.daily {grid-area:daily}
.sensors {grid-area:sensors}
.grid {grid-area:grid}
.trend {grid-area:trend}
dl {margin:0; display:grid; grid-auto-rows:1fr; padding:0 12px; flex:1; min-height:0 }
dl>div {display:flex; align-items:center; justify-content:space-between; gap:4px}
dl>div+div { border-top:1px solid var(--line) }
dd { margin:0; font-size:1.15em; font-weight:600; text-align:right }
dd small {font-size:.8em}
.daily dd { color:var(--cyan) }
.wall-fleet { overflow:auto; grid-auto-rows:minmax(62px,1fr) }
.wall-fleet dt { color:var(--theme-text); overflow-wrap:anywhere }
.wall-fleet dt small,.wall-fleet dd span { display:block; margin-top:6px; font-size:.85em; font-weight:400 }
.wall-fleet dd { white-space:nowrap }
.conversion:has(select) h2 { flex-wrap:wrap }
.conversion dl { flex:1.2 }
.conversion dl:has(div:nth-child(4)) { flex:3.5 }
nav { display:flex; gap:4px; flex-wrap:wrap }
nav :slotted(button),.trend :deep(.retry) {font-size:.95em;font-weight:500;color:var(--muted);border:1px solid transparent;background:transparent;cursor:pointer;padding:3px 8px}
nav :slotted(button[aria-pressed=true]),nav :slotted(button:hover),.trend :deep(.retry) {background:#154260;border-color:#367499;color:var(--cyan)}
.trend :deep(.comparison-plot) {flex:1;height:auto;min-height:0}
.trend :deep(.legend) {display:flex;align-items:center;gap:12px;color:var(--muted);padding:8px 12px 0;flex-wrap:wrap}
.trend :deep(.legend i) {display:inline-block;width:16px;vertical-align:middle;margin-right:4px;border-width:2px 0 0;border-color:currentColor}
.trend :deep(.ess-schedule) {--theme-surface:#0b2138;--theme-surface-muted:#19334c;--ess-in:#4bdcc6;--ess-out:#4aaef4;--ess-text:var(--muted);background:transparent;border:0}
.trend :deep(.ess-schedule .microgrid-panel-header) {background:transparent;color:var(--theme-text)}
nav :slotted(button:disabled) {opacity:.55;cursor:default}
.trend :deep(p) {margin:auto;text-align:center;color:var(--muted)}
@container rw (min-width:1700px){.board{gap:16px;padding:16px}.panel h2,dl{padding-inline:20px}}
@container rw (max-width:980px){
  .board{grid-template-columns:repeat(2,minmax(0,1fr));grid-template-rows:350px 275px 320px 280px;grid-template-areas:"scene scene" "trend trend" "conversion sensors" "daily grid";height:auto}
  .panel h2{font-size:14px}
  .dial div{font-size:12px}
  nav :slotted(button){min-height:34px}
}
@container rw (max-width:560px){
  .board{padding:8px;grid-template-columns:minmax(0,1fr);grid-template-rows:auto;grid-template-areas:"scene" "trend" "conversion" "daily" "sensors" "grid";font-size:14px}
  .panel h2{flex-wrap:wrap;gap:4px 8px;padding:8px}
  h2 small {font-size:12px}
  .flow-stage{flex:none;height:clamp(100px,31cqw,160px)}
  .converters{font-size:12px}
  .converters strong {font-size:16px}
  .converters small {display:block;font-size:11px}
  .trend {min-height:270px}
  .dial{flex:none;height:128px}
  .panel dl{flex:none}
  dl>div{min-height:39px}
  nav{margin-left:0}
  aside{font-size:12px;gap:8px;flex-wrap:wrap}
}
</style>
