import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch, type Ref } from 'vue'
import { session } from './session'
import { allows } from './permissions'
import { projectName } from './projectProfile'
import { useAnalysisSetting } from './useAnalysisSetting'
import { decodeEfficiency, emptyEfficiency, type EfficiencyBook } from './energyEfficiency'

function read(key: string) {
  const raw = localStorage.getItem(key)
  if (raw === null) return { revision: 0, value: emptyEfficiency() }
  const record = JSON.parse(raw)
  if (!Number.isSafeInteger(record?.revision) || record.revision < 1) throw new Error()
  return { revision: record.revision as number, value: decodeEfficiency(record.value) }
}

export function useEfficiencyBook(point: Ref<string>) {
  const local = computed(() => session.value?.mode === 'demo')
  const scope = computed(() => point.value ? { point: point.value } : undefined)
  const account = useAnalysisSetting<EfficiencyBook>('efficiency', scope, decodeEfficiency)
  const localKey = computed(() => local.value && point.value && allows('analysis.view')
    ? 'huineng.efficiency.v1/' + JSON.stringify([projectName, point.value]) : '')
  const record = shallowRef<ReturnType<typeof read>>()
  const localWarning = ref('')
  const warning = computed(() => local.value ? localWarning.value : account.warning.value)
  const revision = computed(() => local.value ? record.value?.revision ?? 0 : account.revision.value)
  const writable = computed(() => local.value ? !!record.value && !localWarning.value : account.writable.value)
  const loading = computed(() => account.state.value === 'reading')
  const book = computed(() => local.value ? record.value?.value : account.value.value ??
    (account.state.value === 'ready' || account.state.value === 'saving' ? emptyEfficiency() : undefined))
  const scopeKey = computed(() => JSON.stringify([session.value?.mode, session.value?.user?.id, point.value]))

  function loadLocal() {
    record.value = undefined
    localWarning.value = ''
    if (!localKey.value) return
    try { record.value = read(localKey.value) }
    catch { localWarning.value = '本机记录读取失败，已暂停写入' }
  }

  function reload() {
    if (local.value) loadLocal()
    else void account.reload()
  }

  async function save(next: EfficiencyBook, expected: number) {
    if (!writable.value) return false
    if (!local.value) return account.save(next, expected)
    const key = localKey.value
    const commit = () => {
      if (!key || localKey.value !== key) return false
      if (read(key).revision !== expected) {
        localWarning.value = '其他页面已更新，请重新读取'
        return false
      }
      const updated = { value: decodeEfficiency(next), revision: expected + 1 }
      localStorage.setItem(key, JSON.stringify(updated))
      record.value = updated
      return true
    }
    try { return navigator.locks ? await navigator.locks.request(key, commit) : commit() }
    catch {
      if (key === localKey.value) localWarning.value = '本机记录保存失败，请重新读取'
      return false
    }
  }
  function changed(e: StorageEvent) {
    if (localKey.value && (e.key === localKey.value || e.key === null)) localWarning.value = '其他页面已更新，请重新读取'
  }
  watch(localKey, loadLocal, { immediate: true, flush: 'sync' })
  onMounted(() => window.addEventListener('storage', changed))
  onBeforeUnmount(() => window.removeEventListener('storage', changed))
  return { scopeKey, local, warning, revision, writable, loading, book, readOnly: account.readOnly, reload, save }
}
