import { computed, onBeforeUnmount, onMounted, ref, watch, type ComputedRef } from 'vue'
import { session } from './session'
import { AnalysisRecordError, readTemplates, writeTemplates, validatedTemplates } from './analysisRecords'
import type { ReportTemplate } from './customReport'

export function useReportTemplates(owner: ComputedRef<string>, available: ComputedRef<string[]>) {
  const remote = computed(() => session.value?.mode === 'authenticated')
  const readOnly = computed(() => Boolean(session.value?.user?.sso))
  const templates = ref<ReportTemplate[]>([])
  const state = ref<'reading' | 'ready' | 'saving' | 'stale'>('reading')
  const warning = ref('')
  const legacy = ref<ReportTemplate[]>([])
  const revision = ref(0)
  const writable = computed(() => !!owner.value && state.value === 'ready' && !readOnly.value)
  const canImport = computed(() => remote.value && writable.value && revision.value === 0 &&
    !templates.value.length && legacy.value.length > 0 && legacy.value.every(item =>
      item.config.circuits.every(id => available.value.includes(id))))
  let active: AbortController | undefined

  function local(key: string) {
    return validatedTemplates(JSON.parse(localStorage.getItem(key) ?? '[]'))
  }

  async function reload() {
    if (!owner.value || state.value === 'saving') return
    active?.abort()
    const task = active = new AbortController()
    state.value = 'reading'
    warning.value = ''
    try {
      const result = remote.value ? await readTemplates(task.signal) : { revision: 0, value: local(owner.value) }
      if (task.signal.aborted) return
      templates.value = result.value
      revision.value = result.revision
      state.value = 'ready'
      if (remote.value && !readOnly.value && !revision.value && !templates.value.length) {
        // A local workbook is never uploaded without an explicit user action.
        try { legacy.value = local(owner.value) } catch { legacy.value = [] }
      }
    } catch {
      if (task.signal.aborted) return
      state.value = 'stale'
      warning.value = '未能读取最新模板'
    }
  }

  async function persist(key: string, update: (items: ReportTemplate[]) => ReportTemplate[]) {
    if (!writable.value || owner.value !== key) return false
    state.value = 'saving'
    warning.value = ''
    const task = active = new AbortController()
    let submitted = false
    try {
      if (remote.value) {
        const next = update(templates.value)
        submitted = true
        const result = await writeTemplates(revision.value, next, templates.value.map(item => item.id), task.signal)
        if (task.signal.aborted) return false
        templates.value = result.value
        revision.value = result.revision
        legacy.value = []
      } else {
        const write = () => {
          if (task.signal.aborted || owner.value !== key) return
          const next = update(local(key))
          localStorage.setItem(key, JSON.stringify(next))
          templates.value = next
        }
        if (navigator.locks) await navigator.locks.request(key, write)
        else write()
      }
      return !task.signal.aborted
    } catch (cause) {
      if (task.signal.aborted) return false
      if (submitted && (!(cause instanceof AnalysisRecordError) || cause.status !== 400)) {
        state.value = 'stale'
        warning.value = cause instanceof AnalysisRecordError && cause.status === 409
          ? '模板已在其他终端更新' : '保存结果待核对'
        return false
      }
      throw cause
    } finally {
      if (!task.signal.aborted && state.value === 'saving') state.value = 'ready'
    }
  }

  async function importLocal() {
    if (!canImport.value) return
    try { await persist(owner.value, () => legacy.value) }
    catch (cause) { warning.value = cause instanceof AnalysisRecordError ? cause.message : '导入失败' }
  }

  watch([owner, remote, readOnly], () => {
    active?.abort()
    state.value = 'reading'
    templates.value = []
    legacy.value = []
    revision.value = 0
    warning.value = ''
    void reload()
  }, { immediate: true, flush: 'sync' })
  function crossTab(event: StorageEvent) {
    if (!remote.value && (event.key === owner.value || event.key === null)) void reload()
  }
  onMounted(() => window.addEventListener('storage', crossTab))
  onBeforeUnmount(() => {
    active?.abort()
    window.removeEventListener('storage', crossTab)
  })
  return { templates, remote, state, warning, readOnly, writable, reload, persist, canImport, importLocal, legacy }
}
