<script setup lang="ts">
import { computed, reactive } from 'vue'
import OpsDialog from './OpsDialog.vue'
import { numberText } from './energy'
import { adjustPlan, slotLabel, type Adjustment, type LoadPlan, type Power } from './loadPlanning'

const props = defineProps<{
  title: string; current?: LoadPlan; forecast: Power[]; index: number; error: string
  project: boolean; busy: boolean; needsReload: boolean
}>()
defineEmits<{ close: []; save: [LoadPlan]; reload: [] }>()
const edit = reactive<Adjustment>({
  from: props.current ? props.index : 0, to: props.current ? props.index + 1 : 48,
  mode: 'scale', amount: 0, threshold: props.current?.threshold ?? 10,
})
const times = Array.from({ length: 49 }, (_, i) => slotLabel(i))
const preview = computed(() => {
  try {
    const plan = adjustPlan(props.current?.baseline ?? props.forecast, edit, Date.now(), props.current)
    const values = plan.values.flatMap(value => value ?? [])
    return { plan, count: values.length, energy: values.reduce((sum, v) => sum + v / 2, 0) }
  } catch (error) {
    return { error: (error as Error).message }
  }
})
</script>
<template>
  <OpsDialog :title="current ? '调整用电计划' : '按预测编制计划'" :subtitle="title" :busy="busy" v-slot="{ close: dismissDialog }" @close="$emit('close')">
    <form @submit.prevent="!busy && !needsReload && preview.plan && $emit('save', preview.plan)">
      <fieldset :disabled="busy || needsReload">
      <div class="edit-row">
        <label class="energy-field">起始时刻<select v-model="edit.from"><option v-for="(label, i) in times.slice(0,48)" :key="i" :value="i">{{ label }}</option></select></label>
        <label class="energy-field">结束时刻<select v-model="edit.to"><option v-for="(label, i) in times.slice(1)" :key="i" :value="i+1">{{ label }}</option></select></label>
        <button type="button" class="energy-link" @click="edit.from = 0; edit.to = 48">全天</button>
      </div>
      <div class="edit-row">
        <label class="energy-field">调整方式<select v-model="edit.mode" @change="edit.amount = 0">
          <option value="scale">按比例调整</option><option value="set">指定功率</option><option value="restore">恢复编制基准</option>
        </select></label>
        <label v-if="edit.mode !== 'restore'" class="energy-field">{{ edit.mode === 'set' ? '目标功率' : '增减比例' }}
          <input v-model.number="edit.amount" required type="number" step="any">{{ edit.mode === 'set' ? 'kW' : '%' }}</label>
      </div>
      <div class="edit-row">
        <label class="energy-field">全天偏差阈值<input v-model.number="edit.threshold" required type="number" min="0" max="100" step="any">%</label>
        <span>绝对偏差率超过阈值时标记</span>
      </div>
      <p>{{ edit.mode === 'scale' ? (current ? '在原计划上' : '在预测值上') + '叠加增减比例，空白段保留。' : edit.mode === 'set' ? '选定时段统一使用指定功率，可补齐空白段。' : '选定时段恢复为创建草案时的预测值。' }}</p>
      <div class="preview" v-if="preview.plan">
        调整后合计 <strong>{{ numberText(preview.energy) }} kWh</strong> · {{ preview.count }}/48 段
        <span v-if="preview.count! < 48">（部分时段）</span>
      </div>
      </fieldset>
      <p class="warn" v-if="error || preview.error" role="alert">{{ error || preview.error }}</p>
      <footer>
        <span>{{ project ? '保存至项目库 · 当前账号' : '仅保存在本机' }}，不下发控制</span>
        <button class="energy-button" type="button" :disabled="busy" @click="dismissDialog">取消</button>
        <button v-if="needsReload" class="energy-button" type="button" @click="$emit('reload')">放弃修改并重载</button>
        <button v-else class="energy-button energy-primary" :disabled="!preview.plan || busy">{{ busy ? '保存中…' : '保存草案' }}</button>
      </footer>
    </form>
  </OpsDialog>
</template>
<style scoped>
form,fieldset { display: grid; gap: 14px; color: var(--energy-soft); }
fieldset { min-width:0; padding:0; margin:0; border:0; }
.edit-row, footer { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 16px; }
input { width: 104px; }
.energy-link { background: none; border: 0; padding: 0; }
.preview { padding: 12px; background: var(--energy-hover); }
strong { color: var(--energy-text); font-size: 17px; margin: 0 6px; }
.warn { color: var(--energy-warning); }
footer { justify-content: flex-end; }
footer span { margin-right: auto; }
</style>
