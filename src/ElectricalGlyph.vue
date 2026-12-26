<script setup lang="ts">
import { computed } from 'vue'
import type { Kind } from './model'
import { earth, feederArrow, switchingBody, transformer, vt } from './symbols/artwork'

const props = withDefaults(defineProps<{
  kind: Kind
  closed?: boolean
  unknown?: boolean
  orientation?: 'up' | 'down'
  width?: number | string
  height?: number | string
}>(), { closed: true, unknown: false, width: '100%', height: '100%' })

const w = computed(() => typeof props.width === 'number' ? props.width : 34)
const h = computed(() => typeof props.height === 'number' ? props.height : 27)
const cx = computed(() => w.value / 2)
const cy = computed(() => h.value / 2)
const scale = computed(() => {
  if (props.kind === 'ct') return Math.min(w.value / 90, h.value / 64)
  if (props.kind === 'transformer') return Math.min(w.value / 26, h.value / 24)
  return Math.min(w.value / 35, h.value / 36)
})
const switchArtwork = computed(() => props.kind === 'breaker' || props.kind === 'switch'
  ? switchingBody(props.kind, props.closed, props.unknown)
  : '')
const lead = computed(() => {
  const x = cx.value
  const mid = cy.value
  const fullHeight = h.value
  if (props.kind === 'ct') return `M${x} 0V${fullHeight}`
  if (props.kind === 'load') return `M${x} 0V${mid}`
  const extent = props.kind === 'transformer' ? 7.5 : props.kind === 'vt' ? 13 : props.kind === 'fuse' ? 12 : 9
  const depth = extent * scale.value
  if (props.kind === 'earth') return `M${x} 0V${mid - 10 * scale.value}`
  return `M${x} 0V${mid - depth}M${x} ${mid + depth}V${fullHeight}`
})
</script>

<template>
  <svg
    :width="width"
    :height="height"
    :viewBox="`0 0 ${w} ${h}`"
    :data-electrical-kind="kind"
    :data-switch-state="switchArtwork ? (unknown ? 'unknown' : closed ? 'closed' : 'open') : undefined"
    preserveAspectRatio="none"
    fill="none"
    stroke="currentColor"
    stroke-linecap="round"
    stroke-linejoin="round"
    class="electrical-glyph"
    aria-hidden="true"
  >
    <!-- Horizontal busbar follows PowSyBl DefaultSVGWriter.drawBus. -->
    <line v-if="kind === 'bus'" x1="0" :x2="w" :y1="cy" :y2="cy" class="busbar" stroke-linecap="butt" />
    <g v-else-if="kind === 'lamp'" :transform="`translate(${cx} ${cy})`">
      <circle :r="Math.min(w, h) / 3.4" />
      <circle v-if="closed && !unknown" :r="Math.min(w, h) / 5.2" fill="currentColor" stroke="none" />
    </g>
    <template v-else>
      <path :d="lead" class="terminal-leads" />
      <g :transform="`translate(${cx} ${cy}) scale(${scale})`" class="electrical-artwork">
        <g v-if="switchArtwork" transform="translate(-10 -10)" v-html="switchArtwork" />
        <g v-else-if="kind === 'transformer'" transform="translate(-5 -7.5)" v-html="transformer" />
        <g v-else-if="kind === 'earth'" transform="translate(10 10) rotate(180)" v-html="earth" />
        <g v-else-if="kind === 'load'" :transform="orientation === 'up' ? 'translate(-5 10) scale(1 -1)' : 'translate(-5 0)'" fill="currentColor" v-html="feederArrow" />
        <!-- QElectroTech en_60617_06_09_10: translated from .elmt, with primary lead drawn above.
             Author: The QElectroTech team. CC BY 3.0 https://creativecommons.org/licenses/by/3.0/ -->
        <g v-else-if="kind === 'ct'">
          <circle r="10" />
          <path d="M10 0H40M20 10l10-20m-5 20 10-20" />
        </g>
        <!-- Synergy Codes vt.svg, attributed to The QElectroTech team per upstream NOTICE.
             Translated and scaled. CC BY 3.0 https://creativecommons.org/licenses/by/3.0/ -->
        <g v-else-if="kind === 'vt'" transform="scale(.5) translate(-15 -40)" v-html="vt" />
        <!-- Rob Kam, IEC style fuse.svg (CC0). Extracted body, rotated 90°, rescaled. -->
        <g v-else-if="kind === 'fuse'" transform="rotate(90) scale(.0857142857) translate(-360 -152.36218)">
          <path d="M220 92.362186c220-.000003 280-.000003 280-.000003V212.36218H220M220 92.362183V212.36218" />
          <path d="M460 92.362183V212.36218M260 92.362183V212.36218" />
        </g>
        <text v-if="switchArtwork && unknown" :x="kind === 'switch' ? -4 : 0" y=".5" class="unknown-position">?</text>
      </g>
    </template>
  </svg>
</template>

<style scoped>
.electrical-glyph :deep(path),
.electrical-glyph :deep(circle),
.electrical-glyph :deep(polygon),
.busbar {
  vector-effect: non-scaling-stroke;
  stroke-width: var(--electrical-stroke-width, 1.65);
}

.busbar { stroke-width: var(--electrical-bus-width, 4); }
.unknown-position {
  fill: currentColor;
  stroke: none;
  font: 700 10px system-ui, sans-serif;
  text-anchor: middle;
  dominant-baseline: central;
}
</style>
