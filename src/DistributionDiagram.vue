<script setup lang="ts">
import { computed } from 'vue'
import { cabinets, transformerKva } from './distributionRoom'
import { routeHref } from './navigation'
import { canOpen } from './permissions'
import { platformRouteRestriction } from './platformAuthorization'
import type { Point } from './model'
import { useSimulationSwitch } from './simulationSwitch'

const control = useSimulationSwitch()

const props = defineProps<{ points: Map<string, Point>; offline: boolean; load: string; replay?: boolean }>()
const target = computed(() => canOpen('twin') && !platformRouteRestriction('twin') ? 'twin'
  : canOpen('device') && !platformRouteRestriction('device') ? 'device' : undefined)
const branches = computed(() => cabinets.map((item, index) => {
  const read = (code: string, unit: string) => {
    const point = props.points.get(item.id + '.' + code)
    if (props.offline || !point || point.unit !== unit || point.quality === 'stale' ||
        point.value === null || !Number.isFinite(point.value)) return
    return { value: point.value, quality: point.quality }
  }
  const state = read('s', '')?.value
  const incoming = item.id === 'in1'
  const pt = item.id === 'hv-pt'
  const high = index < 4
  const values = pt ? [['uab', 'kV'], ['ubc', 'kV'], ['temp', '℃']]
    : [['p', 'kW'], ['i', 'A'], ['temp', '℃']]
  return {
    ...item, high, incoming, pt, tag: pt ? 'FU12' : 'QF' + String(high ? index + 11 : index - 3).padStart(2, '0'),
    href: !props.replay && target.value ? routeHref(target.value, { device: item.id }) : undefined,
    x: incoming ? 476 : 32 + 222 * (high ? index : index - 5), y: incoming ? 211 : high ? 38 : 284,
    status: pt ? '' : state === 1 ? '合闸' : state === 0 ? '分闸' : '未知',
    rows: values.map(([code, unit]) => {
      const point = read(code, unit)
      const label = code === 'uab' ? 'AB ' : code === 'ubc' ? 'BC ' : ''
      return { code, text: label + (point ? point.value.toFixed(unit === 'kV' ? 2 : 1) + ' ' + unit : '—'), alarm: point?.quality === 'alarm' }
    }),
  }
}))
</script>

<template>
  <div class="room-line" tabindex="0" role="region" aria-label="高低压一次接线图">
    <svg viewBox="0 0 900 420" role="group" aria-label="10 kV 与 0.4 kV 母线">
      <g v-for="(label, i) in ['10 kV', '0.4 kV']" :key="label" :class="i ? 'lv' : 'hv'" :transform="'translate(0 ' + (38 + i * 246) + ')'">
        <text x="18" y="-11" fill="currentColor" font-weight="bold">{{ label }} Ⅰ段</text>
        <path d="M16 0H884" stroke="currentColor" stroke-width="5"/>
      </g>
      <circle class="wire hv" cx="476" cy="175" r="17"/><circle class="wire lv" cx="476" cy="194" r="17"/>
      <text x="508" y="184" font-weight="bold">T1 主变 · {{ transformerKva }} kVA</text>
      <text x="508" y="207">负载率 {{ load }}</text>
      <g v-for="c in branches" :key="c.id" :class="c.high ? 'hv' : 'lv'" :transform="'translate(' + c.x + ' ' + c.y + ')'">
        <a :href="c.href" :aria-label="c.code + ' ' + c.model">
          <title>{{ c.code }} {{ c.model }} · {{ c.tag }} {{ c.status }}</title>
          <rect class="hit" :x="c.incoming ? -278 : -13" y="4" :width="c.incoming ? 418 : 210" :height="c.incoming ? 65 : 124" rx="5"/>
          <circle :cy="c.incoming ? 73 : 0" r="4" fill="currentColor"/>
          <text :x="c.incoming ? -268 : 19" y="26" font-weight="bold">{{ c.code }} {{ c.model }}</text>
          <g v-if="c.pt">
            <path class="wire" d="M0 0V69 M-5 36h10v20h-10z M0 100v15m-10 0h20m-17 5h14m-11 5h8"/>
            <circle class="wire" cy="79" r="10"/><circle class="wire" cy="90" r="10"/>
          </g>
          <g v-else>
            <path class="wire" :d="'M0 0V36 M0 56V' + (c.incoming ? 73 : 120)"/>
            <rect x="-7" y="36" width="14" height="20" class="wire"/>
            <rect v-if="c.status === '合闸'" x="-4" y="39" width="8" height="14" fill="currentColor"/>
            <path v-else-if="c.status === '分闸'" class="wire" d="M0 56l-5 -13"/>
            <text v-else x="-4" y="52">?</text>
            <path v-if="!c.incoming && c.id !== 'hv-t1'" :d="c.id === 'hv-in' ? 'M0 109l-6 12h12z' : 'M0 127l-6 -12h12z'" fill="currentColor"/>
          </g>
          <text x="19" y="52" fill="currentColor">{{ c.tag }} {{ c.status }}</text>
          <text v-for="(row, j) in c.rows" :key="row.code" :class="{ alarm: row.alarm }"
            :x="c.incoming ? -268 + j * 89 : 19" :y="c.incoming ? 52 : 77 + j * 22">{{ row.text }}</text>
        </a>
        <rect v-if="!replay && !c.pt && control?.has(c.id + '.s')" class="sim-switch-hit" x="-14" y="30" width="123" height="32" rx="3"
          role="button" tabindex="0" aria-haspopup="dialog" :aria-label="c.code + ' 开关 · ' + c.status" :data-switch-point="c.id + '.s'"
          @click.stop="control.open(c.id + '.s')" @keydown.enter.prevent="control.open(c.id + '.s')" @keydown.space.prevent="control.open(c.id + '.s')">
          <title>{{ c.code }} · {{ c.status }} · 查看开关</title>
        </rect>
      </g>
    </svg>
  </div>
</template>

<style scoped>
.room-line { display: grid; flex: 1; overflow: auto; min-height: 280px; align-items: center; }
svg { width: 100%; min-width: 670px; max-height: 540px; font-size: 16px; font-variant-numeric: tabular-nums; fill: var(--ov-fg, var(--theme-text)); }
@container monitor-screen (min-width: 761px) {
  svg { max-height: clamp(278px, calc(100cqh - 453px), 620px); }
}
.hv { color: var(--amber, var(--theme-warning)); }
.lv { color: var(--blue, var(--theme-link)); }
a { color: inherit; }
.wire { fill: none; stroke: currentColor; stroke-width: 2; }
.hit { fill: transparent; }
.sim-switch-hit { fill: transparent; cursor: pointer; }
.sim-switch-hit:is(:hover,:focus-visible) { fill: currentColor; fill-opacity: .12; stroke: currentColor; }
a[href]:is(:hover, :focus) .hit { fill: currentColor; fill-opacity: .12; }
.alarm { fill: var(--red, var(--theme-danger)); font-weight: bold; }
</style>
