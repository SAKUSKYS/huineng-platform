import { computed, onBeforeUnmount, ref, shallowRef, watch, type ComputedRef } from 'vue'
import { AnalysisRecordError, request } from './analysisRecords'
import { allows } from './permissions'
import { session } from './session'

type Setting = 'tariffs' | 'electricity-bill' | 'solar-options' | 'storage-options' | 'benchmark' | 'efficiency'
type State = 'idle' | 'reading' | 'ready' | 'saving' | 'stale'

// Only authenticated accounts use the project store. Local migration is always
// a separate, explicit action by the owner in the corresponding editor.
export function useAnalysisSetting<T, Input = T>(
  kind: Setting, scope: ComputedRef<Record<string,string> | undefined>, decode: (raw:unknown) => T,
) {
  const remote = computed(() => session.value?.mode === 'authenticated')
  const allowed = computed(() => remote.value && !!session.value?.user?.id && allows('analysis.view'))
  const readOnly = computed(() => remote.value && (!allowed.value || !!session.value?.user?.sso))
  const value = shallowRef<T | null>(null)
  const revision = ref(0)
  const state = ref<State>('idle')
  const warning = ref('')
  const writable = computed(() => allowed.value && !readOnly.value && state.value === 'ready')
  let active: AbortController | undefined

  function clear() {
    active?.abort()
    value.value = null
    revision.value = 0
    warning.value = ''
    state.value = 'idle'
  }

  async function exchange(write?: {revision:number; value:Input|null}): Promise<boolean> {
    const key = scope.value
    if (!allowed.value || !key || state.value === 'saving') return false
    if (write && (!writable.value || write.revision !== revision.value)) {
      if (writable.value) warning.value = '记录已更新，请重新读取'
      return false
    }
    active?.abort()
    const task = active = new AbortController()
    warning.value = ''
    state.value = write ? 'saving' : 'reading'
    try {
      const result = await request(kind, key, task.signal, raw => raw === null ? null : decode(raw), write)
      if (task.signal.aborted) return false
      revision.value = result.revision
      value.value = result.value
      state.value = 'ready'
      return true
    } catch (e) {
      if (task.signal.aborted) return false
      const status = e instanceof AnalysisRecordError ? e.status : 0
      // Keep a previously confirmed value on network failure, but never keep
      // another user's value when the cookie or account permissions change.
      if (status === 401 || status === 403 || status === 404) {
        value.value = null
        revision.value = 0
      }
      state.value = write && status === 400 ? 'ready' : 'stale'
      warning.value = status === 409 ? '其他终端已更新，请重新读取'
        : e instanceof AnalysisRecordError && status >= 400 && status < 500 ? e.message
        : write ? '保存结果待核对，请重新读取' : '未读取到最新设置'
      return false
    }
  }
  const reload = () => exchange()
  const save = (next:Input|null, expectedRevision:number) => exchange({ revision:expectedRevision, value:next })
  watch([scope, remote, allowed, readOnly, () => session.value?.user?.id], () => {
    clear()
    if (remote.value && !allowed.value) warning.value = '当前账号无分析权限'
    else if (allowed.value && scope.value) void reload()
  }, { immediate:true, flush:'sync' })
  onBeforeUnmount(() => active?.abort())
  return { remote, readOnly, writable, value, revision, state, warning, reload, save }
}
