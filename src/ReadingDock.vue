<script setup lang="ts">
import { dismissModal } from './dialogMotion'
import { ref, watch } from 'vue'
import type { Point } from './model'
import ReadingInspector from './ReadingInspector.vue'
const props = defineProps<{ point: Point; points: Point[]; telemetryError: boolean; narrow: boolean; source: 'devices' | 'points' }>()
const emit = defineEmits<{ choose: [point: Point]; close: [] }>()
const popup = ref<HTMLDialogElement>()
watch(popup, el => { if (props.narrow && el && !el.open) el.showModal() }, { flush:'post' })

async function dismiss() {
  if (await dismissModal(popup.value)) emit('close')
}
</script>

<template>
  <dialog v-if="narrow" ref="popup" aria-label="测点速览" @cancel.prevent="dismiss" @click.self="dismiss">
    <ReadingInspector :point="point" :points="points" :source="source" :telemetry-error="telemetryError" @choose="emit('choose',$event)" @close="dismiss" />
  </dialog>
  <ReadingInspector v-else :point="point" :points="points" :source="source" :telemetry-error="telemetryError" @choose="emit('choose',$event)" @close="emit('close')" />
</template>

<style scoped>
dialog{color:inherit;width:min(440px,96vw);max-width:none;height:min(90dvh,870px);margin:auto;padding:0;border:0;border-radius:var(--business-card-radius);background:var(--glass-v2-base,var(--theme-surface))}
dialog::backdrop{background:#0007}
dialog>.probe{height:100%}
</style>
