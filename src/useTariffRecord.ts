import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { ownerKey } from './observingPreferences'
import { session } from './session'
import { decodeTariffRecord, type TariffRecord } from './tariffRecord'
import { useAnalysisSetting } from './useAnalysisSetting'

const stationKey = 'huineng.tariffs.v1'
const empty = (): TariffRecord => ({ plan:null, book:null })
type Editor = 'plan' | 'book' | 'import'

export function useTariffRecord() {
  const project = useAnalysisSetting('tariffs', computed(() => ({})), decodeTariffRecord)
  const { remote, readOnly, revision, state, warning } = project
  const demo = computed(() => session.value?.mode === 'demo')
  const bookKey = computed(() => 'huineng.tariffComparison.v1/' + ownerKey('distribution'))
  const local = shallowRef(empty())
  const localNotice = ref('')
  const current = computed(() => remote.value ? project.value.value ?? empty() : local.value)
  const loaded = ref(false)
  const readable = computed(() => demo.value || (remote.value && loaded.value))
  const writable = computed(() => demo.value || (remote.value && project.writable.value))
  const editing = ref<Editor>()
  const feedback = ref('')
  const error = ref('')
  const conflict = ref(false)
  const saving = computed(() => state.value === 'saving')
  const blocked = computed(() => conflict.value || (remote.value && state.value === 'stale'))
  const candidates = computed<TariffRecord>(() => ({
    plan:current.value.plan ? null : local.value.plan,
    book:current.value.book ? null : local.value.book,
  }))
  const canImport = computed(() => remote.value && writable.value && !!(candidates.value.plan || candidates.value.book))
  let prior = ['', '']
  let expected = 0
  let generation = 0

  // The v1 base price belonged to the whole browser. The v1 comparison
  // belonged to the project and account. Never search another user's keys.
  function readLocal() {
    local.value = empty()
    localNotice.value = ''
    if (!demo.value && !(remote.value && !readOnly.value && loaded.value)) return
    const next = empty()
    prior = ['', '']
    if (demo.value || !current.value.plan) {
      try {
        prior[0] = localStorage.getItem(stationKey) ?? ''
        next.plan = decodeTariffRecord({ plan: JSON.parse(prior[0] || 'null'), book:null }).plan
      } catch { localNotice.value = demo.value ? '本机基础价读取失败，暂用默认价。' : '本机基础价读取失败。' }
    }
    if (demo.value || !current.value.book) {
      try {
        prior[1] = localStorage.getItem(bookKey.value) ?? ''
        next.book = decodeTariffRecord({ plan:null, book:JSON.parse(prior[1] || 'null') }).book
      } catch { localNotice.value += demo.value ? '本机方案读取失败，暂按基础平价对照。' : '本机方案读取失败。' }
    }
    local.value = next
  }
  function close() {
    editing.value = undefined
    error.value = ''
    if (conflict.value) readLocal()
    conflict.value = false
  }
  function open(mode: Editor) {
    if (!readable.value || saving.value || (mode === 'import' && !canImport.value)) return
    expected = revision.value
    feedback.value = ''
    editing.value = mode
  }
  function reload() {
    if (saving.value) return
    close()
    feedback.value = ''
    if (remote.value) void project.reload()
    else readLocal()
  }
  function changed() {
    conflict.value = true
    error.value = '本机电价已在其他窗口修改'
  }
  function sync(event: StorageEvent) {
    if (event.key && event.key !== stationKey && event.key !== bookKey.value) return
    if (editing.value && (!remote.value || editing.value === 'import')) {
      if (!saving.value) changed()
    } else readLocal()
  }
  async function save(change: Partial<TariffRecord>) {
    const mode = editing.value
    if (!mode || !writable.value || blocked.value) return
    error.value = ''
    let next: TariffRecord
    try { next = decodeTariffRecord({ ...current.value, ...change }) }
    catch (e) { error.value = (e as Error).message; return }
    if (!remote.value || mode === 'import') {
      try {
        if (((!remote.value || change.plan) && (localStorage.getItem(stationKey) ?? '') !== prior[0]) ||
            ((!remote.value || change.book) && (localStorage.getItem(bookKey.value) ?? '') !== prior[1])) return changed()
        if (!remote.value) {
          if (mode === 'import') return
          localStorage.setItem(mode === 'plan' ? stationKey : bookKey.value, JSON.stringify(next[mode]))
        }
      } catch { error.value = '本机存储不可用，未保存。'; return }
    }
    if (remote.value) {
      const epoch = generation
      const ok = await project.save(next, expected)
      if (!ok || epoch !== generation) return
      readLocal()
      feedback.value = mode === 'import' ? '已迁入本人账户，本机原件保留。' : '已保存至本人账户。'
    } else {
      readLocal()
      feedback.value = mode === 'plan' ? '基础价已保存在本机。' : '本机方案已保存。'
    }
    close()
  }
  watch([bookKey, readOnly], () => {
    generation++
    loaded.value = false
    editing.value = undefined
    conflict.value = false
    feedback.value = error.value = ''
    readLocal()
  }, { immediate:true, flush:'sync' })
  watch(state, status => {
    if (status === 'ready') {
      loaded.value = true
      if (!editing.value) readLocal()
    } else if (status === 'idle' || (status === 'stale' && !project.value.value)) loaded.value = false
  }, { immediate:true, flush:'sync' })
  onMounted(() => window.addEventListener('storage', sync))
  onBeforeUnmount(() => {
    generation++
    window.removeEventListener('storage', sync)
  })
  return { remote, readOnly, current, candidates, canImport, readable, writable, revision,
    state, editing, feedback, error, warning, localNotice, saving, blocked, open, close, reload, save }
}
