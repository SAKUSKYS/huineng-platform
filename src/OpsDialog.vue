<script setup lang="ts">
import { dismissModal } from './dialogMotion'
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { X } from 'lucide-vue-next'

const props = defineProps<{ title: string; subtitle?: string; busy?: boolean }>()
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()

async function close() {
  const element = dialog.value
  if (!props.busy && await dismissModal(element) && dialog.value === element) emit('close')
}

onMounted(() => { void nextTick(() => dialog.value?.showModal()) })
onBeforeUnmount(() => dialog.value?.close())
</script>

<template>
  <dialog ref="dialog" class="ops-dialog" aria-labelledby="ops-dialog-title" @cancel.prevent="close">
    <header class="ops-dialog-head">
      <div><h2 id="ops-dialog-title">{{ title }}</h2><p v-if="subtitle">{{ subtitle }}</p></div>
      <button type="button" class="ops-button ops-icon-button" aria-label="关闭详情" :disabled="busy" @click="close"><X :size="17" /></button>
    </header>
    <div class="ops-dialog-body"><slot :close="close" /></div>
  </dialog>
</template>

<style src="./operations.css"></style>
