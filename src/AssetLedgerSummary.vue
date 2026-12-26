<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronDown } from 'lucide-vue-next'
import { assetStatuses, type Asset, type AssetStatus } from './assetManagement'

type Dimension = 'site' | 'category' | 'owner'
type Filter = Dimension | 'status' | 'check'
const props = defineProps<{
  count: number
  rowsExcept: (omit: Filter) => Asset[]
  value: (filter: Filter) => string | null
  siteName: (id: string) => string
  checks: { id: string; label: string; test: (row: Asset) => boolean }[]
}>()
const emit = defineEmits<{ filter: [filter: Filter, value: string | null] }>()
const open = ref(true)
const dimensions = { site: '站点', category: '类型', owner: '责任人' } as const
const dimension = ref<Dimension>(props.value('owner') != null ? 'owner' : props.value('category') ? 'category' : 'site')
const statusIds = Object.keys(assetStatuses) as AssetStatus[]
const statusRows = computed(() => props.rowsExcept('status'))
const states = computed(() => statusIds.map(id => ({
  id, label: assetStatuses[id], count: statusRows.value.filter(asset => asset.status === id).length,
})))
const checks = computed(() => {
  const rows = props.rowsExcept('check')
  return props.checks.map(check => ({ ...check, count: rows.filter(check.test).length }))
})
const breakdown = computed(() => {
  const key = dimension.value
  const rows = props.rowsExcept(key)
  const counts = new Map<string, number>()
  for (const row of rows) {
    const id = key === 'site' ? row.siteId : row[key]
    counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  return [...counts].map(([id, count]) => ({
    id, count, label: key === 'site' ? props.siteName(id) : id || '未指定',
    width: (100 * count / rows.length) + '%',
  })).sort((a,b) => b.count - a.count || a.label.localeCompare(b.label, 'zh-CN'))
})
function toggle(key: Filter, id: string) {
  emit('filter', key, props.value(key) === id ? null : id)
}
</script>

<template>
  <section class="ledger-insights" aria-label="资产运维概览">
    <div v-show="open" class="ledger-grid" id="ledger-summary">
      <article>
        <header><h2>资产状态</h2><span>{{ statusRows.length }} 项</span></header>
        <div class="ledger-bar" aria-hidden="true">
          <i v-for="state in states" :key="state.id" :data-state="state.id" :style="{ flex: state.count }" />
        </div>
        <div class="ledger-states">
          <button v-for="state in states" :key="state.id" type="button" :aria-pressed="value('status') === state.id"
            :disabled="!state.count && value('status') !== state.id" @click="toggle('status', state.id)">
            <i :data-state="state.id" />{{ state.label }}<b>{{ state.count }}</b>
          </button>
        </div>
      </article>
      <article>
        <header>
          <h2>资产分布</h2>
          <div class="business-segments" role="group" aria-label="分布维度">
            <button v-for="(label, key) in dimensions" :key="key" type="button" :aria-pressed="dimension === key"
              @click="dimension = key">{{ label }}</button>
          </div>
        </header>
        <div :key="dimension" class="ledger-rank" role="group" :aria-label="dimensions[dimension] + '分布'">
          <button v-for="entry in breakdown" :key="entry.id" type="button" :aria-pressed="value(dimension) === entry.id"
            :title="entry.label + ' · ' + entry.count + ' 项'" @click="toggle(dimension, entry.id)">
            <span>{{ entry.label }}</span><i><em :style="{ width: entry.width }" /></i><b>{{ entry.count }}</b>
          </button>
          <span v-if="!breakdown.length">暂无匹配资产</span>
        </div>
      </article>
      <article>
        <header><h2>设备关联与质保</h2></header>
        <div class="ledger-checks">
          <button v-for="check in checks" :key="check.id" type="button" :aria-pressed="value('check') === check.id"
            :disabled="!check.count && value('check') !== check.id" @click="toggle('check', check.id)">
            <span>{{ check.label }}</span><b :class="{ warning: check.count && check.id !== 'linked' }">{{ check.count }}</b>
          </button>
        </div>
      </article>
    </div>
    <button type="button" class="ledger-toggle" :aria-expanded="open" aria-controls="ledger-summary" @click="open = !open">
      <span v-if="!open">资产运维概览 · {{ count }} 项</span>
      <ChevronDown :size="16" :stroke-width="1.5" :aria-label="open ? '收起概览' : '展开概览'" />
    </button>
  </section>
</template>

<style scoped>
.ledger-insights { container-type: inline-size; position: relative; border-bottom: 1px solid var(--business-rule); }
.ledger-grid { display: grid; grid-template-columns: 1fr 1.25fr 1fr; color: var(--theme-text); }
article { min-width: 0; padding: 8px 16px 12px; }
article + article { border-inline-start: 1px solid var(--business-rule); }
header { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; gap: 4px; min-height: 36px; margin-bottom: 8px; }
h2 { margin: 0; font-size: 15px; font-weight: 650; }
header span, .ledger-rank > span { color: var(--theme-text-muted); font-size: 13px; }
.ledger-bar { display: flex; height: 10px; margin: 12px 4px 8px; background: var(--theme-row); }
i[data-state=active] { background: var(--theme-chart-primary); }
i[data-state=maintenance] { background: var(--theme-warning); }
i[data-state=spare] { background: var(--theme-chart-2); }
i[data-state=retired] { background: var(--theme-text-muted); }
.ledger-states, .ledger-checks { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px 16px; }
.ledger-states i { height: 8px; width: 8px; margin-right: 8px; }
.ledger-grid :is(.ledger-states,.ledger-checks,.ledger-rank) button {
  display: flex; align-items: center; justify-content: flex-start; border: 0; min-width: 0; padding: 4px;
  text-align: start; font-size: 13px; background: transparent; color: var(--theme-text);
}
.ledger-grid :is(.ledger-states,.ledger-checks,.ledger-rank) button:is(:hover,[aria-pressed=true]):not(:disabled) {
  background: var(--theme-accent-soft); color: var(--theme-link);
}
.ledger-grid button:disabled { cursor: default; color: var(--theme-text-muted); }
.ledger-grid b { margin-left: auto; font-size: 16px; font-weight: 620; }
.ledger-grid .ledger-checks button { min-height: 42px; border-bottom: 1px solid var(--business-rule); }
.ledger-checks b { font-size: 20px; }
.warning { color: var(--theme-warning); }
.ledger-rank { max-height: 96px; overflow-y: auto; scrollbar-color: var(--theme-scrollbar) transparent; }
.ledger-rank button { width: 100%; min-height: 32px; gap: 12px; }
.ledger-rank button span { width: 40%; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
.ledger-rank i { display: block; flex: 1; height: 6px; background: var(--business-rule); }
.ledger-rank em { display: block; height: 100%; background: var(--theme-chart-primary); }
.ledger-rank b { min-width: 24px; text-align: end; }
.ledger-toggle { border: 0; background: transparent; color: var(--theme-link); display: flex; align-items: center; gap: 8px; padding: 8px 16px; font-size: 13px; }
.ledger-toggle[aria-expanded=true] { position: absolute; top: 10px; right: 0; transform: rotate(180deg); }
@container (max-width: 940px) {
  article { padding-inline: 8px; }
  .ledger-states, .ledger-checks { gap: 4px; }
  .ledger-checks button { flex-wrap: wrap; }
}
@container (max-width: 820px) {
  .ledger-grid { grid-template-columns: repeat(2,minmax(0,1fr)); }
  article:nth-child(2) { grid-column: 1 / -1; grid-row: 2; border-inline-start: 0; border-top: 1px solid var(--business-rule); }
}
@container (max-width: 590px) {
  .ledger-grid { grid-template-columns: minmax(0,1fr); }
  article { padding: 4px 8px; }
  article + article { border-inline-start: none; border-top: 1px solid var(--business-rule); }
  header { min-height: 28px; margin-bottom: 4px; }
  article:first-child header { justify-content: start; gap: 12px; }
  .ledger-toggle[aria-expanded=true] { top: 2px; }
  .ledger-bar { height: 6px; margin: 4px 4px 0; }
  .ledger-states { grid-template-columns: repeat(4,minmax(0,1fr)); }
  .ledger-states i { display: none; }
  .ledger-checks button { min-height: 32px; }
  .ledger-checks b { font-size: 16px; }
  .ledger-rank { max-height: 70px; }
}
</style>
