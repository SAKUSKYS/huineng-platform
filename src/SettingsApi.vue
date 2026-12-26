<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { mountApiConsole } from '../provider/site/api-console.js'
import '../provider/site/api-console.css'
import { apiFetch } from './session'

const container = ref<HTMLDivElement>()
let dispose: (() => void) | undefined
onMounted(() => {
  dispose = mountApiConsole(container.value!, { scope: 'project', request: apiFetch })
})
onBeforeUnmount(() => dispose?.())
</script>

<template>
  <div ref="container"></div>
</template>
