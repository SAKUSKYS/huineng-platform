<script setup lang="ts">
import { inventoryBridgeUrl } from './useInventoryBridge'
import type { useSolarSite } from './useSolarSite'

const { panel } = defineProps<{ panel: ReturnType<typeof useSolarSite> }>()
const { projects, project, sites, site, changeProject, changeSite } = panel
const { frame, bridgeKey, enabled, request } = panel.bridge
</script>

<template>
  <iframe v-if="enabled" :key="bridgeKey" ref="frame" :src="inventoryBridgeUrl" title="本机演示站点同步"
    sandbox="allow-scripts allow-same-origin" referrerpolicy="no-referrer" tabindex="-1" aria-hidden="true" hidden @load="request" />
  <div class="solar-site-fields" role="group" aria-label="光伏站点范围">
    <label v-if="projects.length > 1">项目<select :value="project?.id" @change="changeProject(($event.target as HTMLSelectElement).value)">
      <option v-for="item in projects" :key="item.id" :value="item.id">{{ item.name }}</option>
    </select></label>
    <label>站点<select :value="site?.id || ''" :disabled="!sites.length" @change="changeSite(($event.target as HTMLSelectElement).value)">
      <option v-if="!site" value="" disabled>请选择站点</option>
      <option v-for="item in sites" :key="item.id" :value="item.id">{{ item.name }}</option>
    </select></label>
  </div>
</template>
