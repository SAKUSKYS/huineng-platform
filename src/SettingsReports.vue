<script setup lang="ts">
import SearchHit from './SearchHit.vue'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { Download, FileText, Save, Search } from 'lucide-vue-next'
import OpsDialog from './OpsDialog.vue'
import SettingsStationReports from './SettingsStationReports.vue'
import { isEnergyProject, projectName } from './projectProfile'
import { archiveEnabled, defaultOptions, downloadPdf, readOptions, removeReport, saveOptions, savedReports, type SavedReport } from './reportArchive'
import { canOpen } from './permissions'
import { platformRouteRestriction } from './platformAuthorization'

const form = ref(readOptions())
const saved = ref(readOptions())
const changed = computed(() => JSON.stringify(saved.value) !== JSON.stringify(form.value))
const message = ref('')
const reports = ref<SavedReport[]>([])
const search = ref('')
const category = ref('')
const selection = shallowRef<{ report: SavedReport; url: string }>()
function closePreview() {
  if (selection.value) URL.revokeObjectURL(selection.value.url)
  selection.value = undefined
}
function preview(report: SavedReport) {
  closePreview()
  selection.value = { report, url: URL.createObjectURL(report.file) }
}
onBeforeUnmount(closePreview)
const reportKind = (row: SavedReport) => row.title.split(' · ')[0]!
const kinds = computed(() => Array.from(new Set(reports.value.map(reportKind))))
const date = ref('')
const deleting = ref('')
const error = ref('')
const loaded = ref(false)
const canCreate = computed(() => canOpen('reports') && !platformRouteRestriction('reports'))
const stamp = (time: number) => new Date(time + 8 * 3600000).toISOString().slice(0, 19).replace('T',' ')
const hits = computed(() => reports.value.filter(r => (!date.value || stamp(r.timestamp).startsWith(date.value)) &&
  (!category.value || reportKind(r) === category.value) && [r.title,r.filename,r.subtitle].join(' ').toLowerCase().includes(search.value.trim().toLowerCase())))
function save() {
  try {
    saveOptions(form.value)
    saved.value = readOptions()
    form.value = { ...saved.value }
    message.value = '已保存到当前浏览器'
  } catch { message.value = '设置保存失败，请检查浏览器存储权限' }
}
async function reload() {
  if (!archiveEnabled()) return
  try { reports.value = await savedReports(); error.value = '' }
  catch { error.value = '本机存档不可用，请检查浏览器存储权限' }
  finally { loaded.value = true }
}
async function remove(id: string) {
  if (deleting.value !== id) { deleting.value = id; return }
  try { await removeReport(id); deleting.value = ''; await reload(); if (!kinds.value.includes(category.value)) category.value = '' }
  catch { error.value = '移除失败，请刷新后重试' }
}
onMounted(reload)
</script>
<template>
  <div class="report-settings">
    <SettingsStationReports />
    <form class="business-surface" @submit.prevent="save" @input="message = ''">
      <header><h2>PDF 版式</h2><span>当前浏览器 · 横向 A4 · 自动分页</span></header>
      <div class="paper-layout">
        <label>报表抬头<input v-model.trim="form.heading" :placeholder="projectName" maxlength="32"/></label>
        <label>编制人<input v-model.trim="form.preparedBy" placeholder="选填" maxlength="14"/></label>
        <label>复核人<input v-model.trim="form.reviewer" placeholder="选填" maxlength="14"/></label>
        <label v-if="archiveEnabled()" class="option"><input type="checkbox" v-model="form.archive"/>导出时保留本机副本</label>
      </div>
      <div class="actions">
        <span role="status">{{ changed ? '有未保存的更改' : message }}</span>
        <button class="button outline" type="button" @click="form = { ...defaultOptions };message = ''">恢复默认</button>
        <button class="button primary" :disabled="!changed" type="submit"><Save :size="15"/>保存设置</button>
      </div>
    </form>
    <section v-if="archiveEnabled()" class="business-surface">
      <header><h2>本机归档</h2><span>PDF 副本 {{ reports.length }} / 100 份 · 仅存当前浏览器</span>
        <a v-if="canCreate && canOpen('history') && !platformRouteRestriction('history')" href="#/reports?view=station"><FileText :size="15" />站级日报</a>
        <a v-if="canCreate && !isEnergyProject" href="#/reports?view=custom"><FileText :size="15" />自定义报表</a>
      </header>
      <div class="filters">
        <label><Search :size="15"/><input v-model="search" type="search" placeholder="报表名称或文件名" aria-label="搜索归档"/></label>
        <select v-model="category" aria-label="报表类型"><option value="">全部类型</option><option v-for="kind in kinds" :key="kind" :value="kind">{{ kind }}</option></select>
        <input type="date" aria-label="归档日期" v-model="date"/>
        <button class="button outline" v-if="search || date || category" @click="search = date = category = ''">清空筛选</button>
        <span v-if="reports.length >= 100" role="alert">已满，移除旧副本后可继续归档</span>
      </div>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-else-if="!loaded">正在读取本机存档…</p>
      <p v-else-if="!reports.length">{{ saved.archive ? '尚未导出 PDF 报表' : '未启用本机归档' }}</p>
      <p v-else-if="!hits.length">没有匹配的报表</p>
      <div v-else class="scroll">
        <table><thead><tr><th>报表名称</th><th>统计范围与来源</th><th>归档时间（北京）</th><th>记录数</th><th>文件大小</th><th>操作</th></tr></thead>
          <tbody><tr v-for="row in hits" :key="row.id">
            <td><b><SearchHit :text="row.title" :query="search" /></b><small><SearchHit :text="row.filename" :query="search" /></small></td>
            <td class="report-range"><SearchHit :text="row.subtitle || '—'" :query="search" /></td>
            <td>{{ stamp(row.timestamp) }}</td><td>{{ row.rows }}</td><td>{{ Math.ceil(row.file.size / 1024) }} KB</td>
            <td><button @click="preview(row)">预览</button><button @click="downloadPdf(row.file, row.filename)"><Download :size="14"/> 下载</button>
              <button :class="{ danger: deleting === row.id }" @click="remove(row.id)">{{ deleting === row.id ? '确认移除副本' : '移除' }}</button>
              <button v-if="deleting === row.id" @click="deleting = ''">取消</button></td>
          </tr></tbody>
        </table>
      </div>
    </section>
    <OpsDialog v-if="selection" class="report-preview" :title="selection.report.title" @close="closePreview">
      <iframe :src="selection.url" title="PDF 报表预览" />
      <div class="actions"><button class="button outline" @click="downloadPdf(selection.report.file, selection.report.filename)"><Download :size="15" />下载 PDF</button></div>
    </OpsDialog>
  </div>
</template>
<style scoped>
.report-settings { display:grid;gap:var(--business-section-gap);min-width:0;container-type:inline-size }
.report-settings > * { min-width:0;overflow:hidden }
header,.actions,.filters,.option,a,.filters label,td button { display:flex;gap:10px;align-items:center;flex-wrap:wrap }
header { padding:12px 16px;background:var(--theme-surface-muted) }
h2 { margin:0;font-size:16px }
span,p,small { color:var(--theme-text-muted);font-size:13px }
header a { margin-left:auto;color:var(--theme-link);font-weight:600 }
.paper-layout { display:grid;padding:16px;gap:16px;grid-template-columns:minmax(180px,2fr) 1fr 1fr auto;align-items:end }
.paper-layout label:not(.option) { display:grid;gap:8px;min-width:0 }
input:not([type=checkbox]) { color:var(--theme-text);background:var(--theme-bg);border:1px solid var(--theme-border);min-width:0;padding:0 10px;border-radius:var(--business-control-radius) }
input:not([type=checkbox]),.option { height:34px }
.actions { justify-content:flex-end;padding:0 16px 14px }
.filters { padding:12px 16px }
.filters label { gap:0;position:relative;max-width:100% }
.filters svg { position:absolute;left:9px;color:var(--theme-text-muted) }
.filters input[type=search] { padding-left:32px;max-width:100% }
p { padding:20px;text-align:center }
.scroll { overflow:auto }
table { width:100%;border-collapse:collapse;white-space:nowrap }
th,td { padding:10px 16px;text-align:left;border-top:1px solid var(--business-rule) }
th { color:var(--theme-text-muted);font-size:13px }
small { display:block;margin-top:4px }
td button { display:inline-flex;gap:5px;color:var(--theme-link);border:0;background:none;font:inherit;vertical-align:middle;padding:4px }
.report-range { min-width: 200px;max-width: 360px;white-space:normal;line-height:1.6 }
.report-settings :deep(dialog.report-preview) { width:min(1100px,96vw);max-width:96vw }
.report-settings :deep(.report-preview .ops-dialog-body) { display:block;padding:0 }
.report-preview iframe { border:0;width:100%;height:68vh }
.report-preview .actions { padding:8px 16px }
.danger,[role=alert] { color:var(--theme-danger) }
@container(max-width:880px){.paper-layout{grid-template-columns:repeat(2,minmax(0,1fr))}}
@container(max-width:550px){.paper-layout{grid-template-columns:1fr}}
@container(max-width:760px){
  table,tbody { display:block; white-space:normal; overflow-wrap:anywhere; font-variant-numeric:tabular-nums }
  thead { position:absolute; width:1px; height:1px; clip-path:inset(50%); overflow:hidden }
  tbody tr { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:8px; padding:16px; border-top:1px solid var(--business-rule) }
  td { grid-column:1/-1; border:0; padding:0 }
  .report-range { min-width:0; max-width:none }
  td:nth-child(3)::before { content:'归档于 '; color:var(--theme-text-muted) }
  td:nth-child(4),td:nth-child(5) { grid-column:auto }
  td:nth-child(4)::after { content:' 条记录' }
  td:last-child { display:flex; flex-wrap:wrap; gap:8px }
  td button { align-items:center; min-height:40px }
}
</style>
