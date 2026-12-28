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
  <div ref="container" class="api-workspace"></div>
</template>

<style scoped>
@media screen and (min-width:1151px) {
  .api-workspace { height:100% }
  .api-workspace :deep(.api-console) { display:flex; flex-direction:column; height:100%; min-height:380px }
  .api-workspace :deep(.ac-body) { flex:1; min-height:0; height:auto; grid-template-rows:minmax(0,1fr) }
}
</style>
