import { computed } from 'vue'
import { session } from './session'
import { isDistributionProject, isSolarProject, isStorageProject } from './projectProfile'

export const providerOrigin = 'http://127.0.0.1:18732'
export const localProviderCustomer = isSolarProject ? 'HN-PV' : isStorageProject ? 'HN-ESS' : isDistributionProject ? 'HN-ROOM' : 'LOCAL-PARK'
const port = isSolarProject ? 18751 : isStorageProject ? 18761 : isDistributionProject ? 18741 : 18731
const customerOrigins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`])
export const localProviderAvailable = computed(() => session.value?.serviceTicketsDemo !== false &&
  customerOrigins.has(window.location.origin))
export const localProviderDemoEnabled = computed(() => session.value?.mode === 'demo' && localProviderAvailable.value)
