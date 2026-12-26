<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import { ChevronDown } from 'lucide-vue-next'
import { siteDate, siteDateTime } from './energyCalendar'
import { solarForecastWindowThreshold, type SolarForecastOutlook } from './solarForecastOutlook'

const props = defineProps<{ outlook: SolarForecastOutlook }>()
const opened = ref(false)
const detail = useId()
const decimal = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 })
const unit = computed(() => props.outlook.hasPlant ? 'kWh' : 'kWh/m²')
const coverage = (valid: number, expected: number) => expected ? percent.format(valid / expected) : '—'
const clock = (time: number, date: string) => siteDate(time) === date ? siteDateTime(time).slice(11, 16) : '24:00'
const minutes = (count: number) => count >= 60 ? `${decimal.format(count / 60)} 小时` : `${count} 分钟`
</script>

<template>
  <section class="solar-outlook" aria-label="分日预报">
    <button type="button" class="solar-outlook-toggle" :aria-controls="detail" :aria-expanded="opened" @click="opened = !opened">
      <span>{{ outlook.hasPlant ? '分日出力与有效时段' : '分日辐照与有效时段' }}</span>
      <small>覆盖 {{ coverage(outlook.covered, outlook.expected) }} · {{ outlook.covered }}/{{ outlook.expected }} 点</small>
      <ChevronDown :size="15" aria-hidden="true" />
    </button>
    <div v-show="opened" :id="detail" class="solar-outlook-detail">
      <ul class="solar-outlook-days">
        <li v-for="day in outlook.days" :key="day.date" :data-solar-forecast-day="day.date" class="solar-outlook-day">
          <time :datetime="day.date">{{ day.date.slice(5).replace('-', '/') }}</time>
          <div class="solar-outlook-estimate">
            <strong>{{ day.amount === null ? '缺测' : decimal.format(day.amount) + ' ' + unit }}</strong>
            <span v-if="day.share !== null" class="solar-outlook-bar" :aria-label="'时段累计占比 ' + percent.format(day.share)">
              <i :style="{ width: percent.format(day.share) }" aria-hidden="true" />
              <small>{{ percent.format(day.share) }}</small>
            </span>
          </div>
          <div class="solar-outlook-windows">
            <template v-if="day.windows.length">
              <span v-for="span in day.windows.slice(0, 3)" :key="span.start">{{ clock(span.start, day.date) }}–{{ clock(span.end, day.date) }}</span>
              <small v-if="day.windows.length > 3">另 {{ day.windows.length - 3 }} 段</small>
              <small>{{ minutes(day.effectiveMinutes) }}</small>
            </template>
            <span v-else>{{ day.covered ? '无达阈值时段' : '时段缺测' }}</span>
          </div>
          <small class="solar-outlook-coverage">覆盖 {{ coverage(day.covered, day.expected) }} · {{ day.covered }}/{{ day.expected }} 点</small>
        </li>
      </ul>
      <p class="solar-outlook-note">{{ outlook.basis.toUpperCase() }} ≥ {{ solarForecastWindowThreshold }} W/m² 计入有效时段 ·
        按北京时间分日 · 仅累计查询范围内的有效点<span v-if="!outlook.hasPlant"> · 暂无可用于估算的装机参数</span></p>
    </div>
  </section>
</template>

<style scoped>
.solar-outlook { min-width: 0; border-block-start: 1px solid var(--business-rule); font-variant-numeric: tabular-nums; }
.solar-outlook-toggle {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 36px;
  padding: 4px 0;
  border: 0;
  background: transparent;
  color: var(--theme-text);
  font-weight: 650;
  text-align: start;
}
.solar-outlook-toggle:hover { color: var(--theme-link); }
.solar-outlook-toggle small { margin-inline-start: auto; }
.solar-outlook-toggle svg { flex: none; color: var(--theme-link); }
.solar-outlook-toggle[aria-expanded="true"] svg { transform: rotate(180deg); }
.solar-outlook-detail { display: grid; gap: 6px; }
.solar-outlook-days { display: grid; margin: 0; padding: 0; list-style: none; }
.solar-outlook-day {
  display: grid;
  grid-template-columns: minmax(48px, .44fr) minmax(112px, 1.1fr) minmax(140px, 1.6fr) minmax(102px, .9fr);
  gap: 6px 12px;
  align-items: center;
  min-width: 0;
  padding: 6px 8px;
  border-block-end: 1px solid var(--business-rule);
  background: var(--theme-row);
}
.solar-outlook-day time, .solar-outlook-estimate strong { font-size: 13px; font-weight: 650; }
.solar-outlook-estimate { display: grid; gap: 4px; min-width: 0; }
.solar-outlook-bar { display: grid; grid-template-columns: 1fr auto; gap: 6px; align-items: center; position: relative; }
.solar-outlook-bar::before, .solar-outlook-bar i { grid-area: 1 / 1; height: 4px; border-radius: var(--shape-component-radius, 6px); }
.solar-outlook-bar::before { background: var(--theme-border); content: ''; }
.solar-outlook-bar i { background: var(--theme-chart-primary); }
.solar-outlook-windows { display: flex; flex-wrap: wrap; gap: 2px 8px; font-size: 12px; }
.solar-outlook small, .solar-outlook-note { font-size: 12px; color: var(--theme-text-muted); font-weight: 450; }
.solar-outlook-coverage { text-align: end; }
.solar-outlook-note { margin: 0; }
@media (max-width: 740px) {
  .solar-outlook-day { grid-template-columns: minmax(44px, .4fr) minmax(116px, 1fr); }
  .solar-outlook-windows { grid-column: 1 / -1; }
  .solar-outlook-coverage { grid-column: 1 / -1; text-align: start; }
}
@media (max-width: 360px) {
  .solar-outlook-toggle { flex-wrap: wrap; justify-content: space-between; }
  .solar-outlook-toggle small { margin-inline-start: 0; }
}
</style>
