import { computed, ref, shallowRef, watch } from 'vue'
import { demoAssetDirectory, loadAssets, type AssetDirectory } from './assetManagement'
import { customerError } from './customerAccess'
import { allows } from './permissions'
import { session } from './session'
import { currentStation, hasCurrentStationAccess } from './siteScope'

export function useRenewableAssets(loadDirectory = true) {
  const demo = computed(() => session.value?.mode === 'demo')
  const directory = shallowRef<AssetDirectory>()
  const pending = ref(false)
  const error = ref('')
  const revision = ref(0)
  const canRead = computed(() => demo.value || (hasCurrentStationAccess() && allows('devices.view')))

  watch([demo, canRead, revision], async ([isDemo, allowed], _, onCleanup) => {
    error.value = ''
    if (!loadDirectory || isDemo || !allowed) {
      pending.value = false
      directory.value = undefined
      return
    }
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    pending.value = true
    try {
      const records = await loadAssets(controller.signal)
      if (!controller.signal.aborted) directory.value = records
    } catch (cause) {
      if (!controller.signal.aborted) error.value = customerError(cause)
    } finally {
      if (!controller.signal.aborted) pending.value = false
    }
  }, { immediate: true })

  const assets = computed(() => demo.value ? demoAssetDirectory().assets : (directory.value?.assets ?? []).filter(row => row.siteId === currentStation))
  const positions = computed(() => demo.value ? demoAssetDirectory().positions : (directory.value?.positions ?? []).filter(row => row.siteId === currentStation))
  const devices = computed(() => directory.value?.devices ?? [])
  const refresh = () => { revision.value++ }
  return { demo, assets, devices, positions, canRead, pending, error, refresh }
}
