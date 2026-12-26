<script setup lang="ts">
import { ref } from 'vue'
import { FileDown } from 'lucide-vue-next'
import { projectName } from './projectProfile'
import { archive, downloadPdf, owner, readOptions } from './reportArchive'
import type { PdfReport } from './reportPdf'

defineOptions({ inheritAttrs: false })
const props = defineProps<{ report: PdfReport; disabled?: boolean }>()
const generating = ref(false)
const failed = ref(false)
const archiveFailed = ref(false)

async function download() {
  if (generating.value || props.disabled || !props.report.rows.length) return
  const options = readOptions()
  const requestOwner = owner()
  const signatures = [options.preparedBy && '编制  ' + options.preparedBy, options.reviewer && '复核  ' + options.reviewer].filter(Boolean).join('       ')
  const report = { ...props.report, note: [props.report.note, signatures].filter(Boolean).join('\n') }
  archiveFailed.value = false
  failed.value = false
  generating.value = true
  try {
    const [{ createReportPdf }, { default: font }] = await Promise.all([
      import('./reportPdf'),
      import('./fonts/NotoSansSC-Regular.ttf?url'),
    ])
    const response = await fetch(font, { credentials: 'omit', signal: AbortSignal.timeout(15000) })
    if (!response.ok) throw new Error('中文字体未加载')
    const bytes = await createReportPdf(report, await response.arrayBuffer(), options.heading || projectName)
    if (requestOwner !== owner()) return
    const file = new Blob([new Uint8Array(bytes)], { type: 'application/pdf' })
    const filename = (report.filename || projectName + '-' + report.title).replace(/[\\/:*?"<>|]/g, '-') + '.pdf'
    downloadPdf(file, filename)
    if (options.archive) {
      try { await archive({ file, filename, title: report.title, subtitle: report.subtitle, rows: report.rows.length }) }
      catch { archiveFailed.value = true }
    }
  } catch {
    failed.value = true
  } finally {
    generating.value = false
  }
}
</script>

<template>
  <button type="button" v-bind="$attrs" :class="$attrs.class ? undefined : 'button outline'"
    :disabled="generating || disabled || !report.rows.length" :aria-busy="generating"
    :title="failed ? '导出失败，请检查本地资源后重试' : '导出横版 PDF 报表'" @click="download">
    <FileDown :size="15" aria-hidden="true" />{{ generating ? '生成中…' : failed ? '重试 PDF' : '导出 PDF' }}
  </button>
  <a v-if="archiveFailed" href="#/settings?tab=reports" role="alert">本机归档失败，检查存储空间</a>
</template>
