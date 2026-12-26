<script setup lang="ts">
import { computed } from 'vue'
import { precise, resultLabels, validReview, type PointReview } from './edgePointReview'

const props = defineProps<{
  latest?: PointReview
  gap?: PointReview
  historyHref?: (point: string, at: number) => string
}>()
const latestBatch = computed(() => validReview(props.latest) ? props.latest : undefined)
const batches = computed(() => {
  const current = latestBatch.value
  const rows = current ? [{ title: '最近签收批次', batch: current }] : []
  if (validReview(props.gap) && props.gap.expired && (!current?.expired || props.gap.receivedAt !== current.receivedAt)) {
    rows.push({ title: '最近过期缺口', batch: props.gap })
  }
  return rows
})
const count = (value: number) => value.toLocaleString('zh-CN')
</script>

<template>
  <section class="point-review" aria-labelledby="point-review-title">
    <header>
      <h4 id="point-review-title">逐点补传核对</h4>
      <span v-if="latestBatch">同一测点逐帧计次</span>
      <span v-else>{{ latest ? '最近批次核对数据不完整' : '本站未提供最近批次的逐点记录' }}</span>
    </header>
    <article v-for="{ title, batch } in batches" :key="title" :aria-label="title">
      <div class="batch">
        <b>{{ title }}</b>
        <time>签收于 {{ precise(batch.receivedAt) }}</time>
        <span v-if="batch.expired" class="warning">过期缺口 {{ count(batch.expired) }} 条</span>
      </div>
      <dl>
        <div><dt>读数合计</dt><dd>{{ count(batch.total) }} 条</dd></div>
        <div><dt>实写</dt><dd>{{ count(batch.written) }}</dd></div>
        <div><dt>重复</dt><dd>{{ count(batch.duplicate) }}</dd></div>
        <div><dt>过期</dt><dd :class="{ warning: batch.expired }">{{ count(batch.expired) }}</dd></div>
        <div><dt>站外跳过</dt><dd>{{ count(batch.skipped) }}</dd></div>
      </dl>
      <details v-if="batch.details.length" :open="batch.expired > 0">
        <summary>
          站内读数明细 · {{ batch.details.length }} 条
          <span v-if="batch.truncated">仅列部分，过期优先</span>
        </summary>
        <table :aria-label="title + '读数明细'">
          <thead><tr><th scope="col">测点编号</th><th scope="col">读数时间</th><th scope="col">帧发送时间</th><th scope="col">结果</th></tr></thead>
          <tbody>
            <tr v-for="(row, i) in batch.details" :key="i">
              <td>
                <a v-if="historyHref && row.reason !== 'expired'" :href="historyHref(row.pointId, row.time)"
                  :aria-label="row.pointId + ' 历史趋势'">{{ row.pointId }}</a>
                <template v-else>{{ row.pointId }}</template>
              </td>
              <td data-label="读数">{{ precise(row.time) }}</td>
              <td data-label="发送">{{ precise(row.sentAt) }}</td>
              <td :class="{ warning: row.reason === 'expired' }">{{ resultLabels[row.reason] }}</td>
            </tr>
          </tbody>
        </table>
      </details>
      <p v-else-if="!batch.total">本批帧内无测点读数</p>
      <p v-else-if="batch.total === batch.skipped">本批无站内测点读数</p>
      <p v-else>本站未提供读数明细</p>
    </article>
  </section>
</template>

<style scoped>
.point-review { margin:0 var(--pad) 16px; font-size:13px; color:var(--theme-text-muted); container-type:inline-size }
header,.batch,dl div { display:flex; align-items:baseline; flex-wrap:wrap; gap:4px 12px }
header { padding-bottom:8px }
h4,b,dd,td { color:var(--theme-text) }
h4,dl,dd,p { margin:0 }
h4 { font-size:15px; font-weight:600 }
article { border-block:1px solid var(--business-rule); padding-block:10px }
article+article { border-top:0 }
.batch .warning { margin-left:auto }
.warning { color:var(--theme-warning); font-weight:600 }
dl { display:grid; grid-template-columns:1.2fr 1fr 1fr 1fr 1.2fr; gap:4px 12px; margin-block:8px }
dl div { gap:0 8px }
dd { font-size:16px; font-weight:600 }
summary,a { color:var(--theme-link) }
summary { padding-block:4px; cursor:pointer; width:fit-content }
summary span { margin-left:8px; color:var(--theme-text-muted) }
a:hover { text-decoration:underline }
table { width:100%; border-spacing:0; text-align:left; margin-top:4px; table-layout:fixed }
th,td { padding:6px 8px; border-bottom:1px solid var(--business-rule) }
th { font-weight:500; background:var(--theme-surface-muted) }
tr > :last-child { text-align:right; width:5em }
tbody tr:hover { background:var(--theme-surface-muted) }
@container (max-width:720px) {
  dl { grid-template-columns:repeat(2,minmax(0,1fr)) }
  dl div:first-child { grid-column:1/-1 }
  dl div { justify-content:space-between }
  .batch .warning { margin-left:0 }
  summary { padding-block:10px }
  thead { position:absolute; clip-path:inset(100%); width:1px; height:1px; overflow:hidden }
  tbody tr { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:2px 8px; border-top:1px solid var(--business-rule); padding-block:8px }
  td { padding:0; border:0 }
  td[data-label] { grid-column:1/-1; color:var(--theme-text-muted) }
  td[data-label]::before { content:attr(data-label) " " }
  td:last-child { grid-area:1/2 }
}
</style>
