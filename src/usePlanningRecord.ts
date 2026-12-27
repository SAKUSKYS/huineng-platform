import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { AnalysisRecordError } from './analysisRecords'
import { session } from './session'
import { hasCurrentStationAccess } from './siteScope'

type Snapshot<T> = { revision: number; value: T }

// Only project records use this state. Browser drafts are separate import candidates.
export function usePlanningRecord<T, V>(
  context: () => string[] | undefined,
  read: (signal: AbortSignal) => Promise<Snapshot<T>>,
  write: (revision: number, value: V, signal: AbortSignal) => Promise<Snapshot<T>>,
) {
  const project = computed(() => session.value?.mode === 'authenticated')
  const key = computed(() => {
    const account = session.value?.user
    const parts = context()
    return project.value && account?.id && account.permissions.includes('analysis.view') && hasCurrentStationAccess() && parts
      ? JSON.stringify([account.id, !!account.sso, ...parts]) : undefined
  })
  const editable = computed(() => project.value ? !!key.value && !session.value?.user?.sso : session.value?.mode === 'demo')
  const snapshot = shallowRef<Snapshot<T>>()
  const reading = ref(false)
  const saving = ref(false)
  const failure = ref('')
  const ready = computed(() => editable.value && (!project.value ||
    (!!snapshot.value && !reading.value && !saving.value && !failure.value)))
  let current: AbortController | undefined

  function clear() {
    current?.abort()
    current = undefined
    snapshot.value = undefined
    reading.value = saving.value = false
    failure.value = ''
  }
  async function run(value?: V) {
    if (!key.value || current || (value !== undefined && !ready.value)) return false
    const controller = new AbortController()
    current = controller
    reading.value = value === undefined
    saving.value = !reading.value
    failure.value = ''
    try {
      const result = value === undefined
        ? await read(controller.signal)
        : await write(snapshot.value!.revision, value, controller.signal)
      if (current !== controller) return false
      snapshot.value = result
      return true
    } catch (error) {
      if (current !== controller) return false
      if (error instanceof AnalysisRecordError && error.status === 409) {
        failure.value = '项目记录已更新或锁定，请重新载入后核对。'
      } else if (error instanceof AnalysisRecordError && error.status >= 400 && error.status < 500) {
        failure.value = error.message
      } else {
        failure.value = reading.value ? '项目记录读取失败。' : '保存结果未确认，请重新载入后核对。'
      }
      return false
    } finally {
      if (current === controller) {
        current = undefined
        reading.value = saving.value = false
      }
    }
  }

  watch(key, () => {
    clear()
    void run()
  }, { immediate:true, flush:'sync' })
  onBeforeUnmount(clear)
  return { project, key, editable, snapshot, reading, saving, failure, ready,
    reload:() => run(), save:(value: V) => run(value) }
}
