<script setup lang="ts">
import { History } from 'lucide-vue-next'
import { stamp } from './useMonitoringFeed'
import { recordLabels, type OpsRecord } from './useOperations'

defineProps<{ records: OpsRecord[]; title: string }>()
</script>

<template>
  <section class="ops-section">
    <h3><History :size="16" />{{ title }}</h3>
    <p v-if="!records.length" class="ops-muted ops-activity-empty">暂无人工记录</p>
    <ol v-else class="ops-activity">
      <li v-for="(record, index) in records" :key="`${record.time}-${index}`">
        <span class="ops-activity-dot" />
        <div>
          <div class="ops-activity-heading">
            <strong>{{ recordLabels[record.kind] }}</strong>
            <small>{{ record.actor }} · {{ stamp(record.time) }}</small>
          </div>
          <div class="ops-activity-message">{{ record.message }}</div>
        </div>
      </li>
    </ol>
  </section>
</template>
