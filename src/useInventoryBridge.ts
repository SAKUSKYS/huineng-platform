import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { allows } from './permissions'
import { localProviderDemoEnabled } from './localProviderBridge'
import { isSpecialist } from './projectProfile'
import { readInventorySnapshot, type InventorySnapshot } from './siteInventory'

const providerOrigin = 'http://127.0.0.1:18732'
export const inventoryBridgeUrl = `${providerOrigin}/inventory-bridge.html`

export function useInventoryBridge() {
  const frame = ref<HTMLIFrameElement>()
  const bridgeKey = ref(0)
  const snapshot = shallowRef<InventorySnapshot>()
  const state = ref<'loading' | 'ready' | 'unavailable'>('loading')
  const enabled = computed(() => !isSpecialist && localProviderDemoEnabled.value && allows('devices.view'))
  let deadline: number | undefined

  function request() {
    if (enabled.value) frame.value?.contentWindow?.postMessage({ type: 'huineng:inventory-request', version: 1 }, providerOrigin)
  }

  function wait() {
    window.clearTimeout(deadline)
    if (enabled.value) deadline = window.setTimeout(() => {
      if (state.value === 'loading') state.value = 'unavailable'
    }, 4500)
  }

  function retry() {
    state.value = 'loading'
    snapshot.value = undefined
    bridgeKey.value++
    wait()
  }

  function receive(event: MessageEvent) {
    const source = frame.value?.contentWindow
    if (!enabled.value || !source || event.origin !== providerOrigin || event.source !== source) return
    const incoming = readInventorySnapshot(event.data)
    const previous = snapshot.value
    if (!incoming || (previous && incoming.revision < previous.revision)) return
    if (previous && incoming.revision === previous.revision) {
      if (incoming.catalogVersion !== null && incoming.catalogVersion !== previous.catalogVersion) {
        snapshot.value = { ...previous, catalogVersion: incoming.catalogVersion }
      }
      return
    }
    snapshot.value = incoming
    state.value = 'ready'
    window.clearTimeout(deadline)
  }

  onMounted(() => { window.addEventListener('message', receive); wait() })
  onBeforeUnmount(() => { window.removeEventListener('message', receive); window.clearTimeout(deadline) })
  return { frame, bridgeKey, snapshot, state, enabled, request, retry }
}
