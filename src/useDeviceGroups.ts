import { computed, onBeforeUnmount, onMounted, readonly, shallowRef, watch, type Ref } from 'vue'
import { changeDeviceGroups, type DeviceGroup, type GroupChange } from './deviceGroups'
import type { Session } from './session'
import { currentStation, isSpecialist } from './projectProfile'

const prefix = 'huineng.device-groups.v1.'
const changedEvent = 'huineng:device-groups'
type GroupState = { revision: number; groups: DeviceGroup[] }
const empty: GroupState = { revision: 0, groups: [] }
const unsaved = new Map<string, GroupState>()

export function currentDeviceGroupScope(current?: Session, station: string = isSpecialist ? currentStation : 'park-example') {
  const owner = current?.mode === 'demo' ? 'demo' : current?.mode === 'authenticated' ? current.user?.id : undefined
  return owner ? encodeURIComponent(station) + ':' + encodeURIComponent(owner) : undefined
}

function read(scope?: string): GroupState {
  if (!scope) return empty
  const local = unsaved.get(scope)
  if (local) return local
  try {
    const saved = JSON.parse(localStorage.getItem(prefix + scope) ?? 'null')
    if (!saved || !Array.isArray(saved.groups) || !Number.isSafeInteger(saved.revision)) return empty
    return {
      revision: saved.revision,
      groups: saved.groups.flatMap((group: DeviceGroup) => group && typeof group.id === 'string' && typeof group.name === 'string' &&
        (group.kind === 'area' || group.kind === 'purpose') && Array.isArray(group.members)
        ? [{ ...group, members: [...new Set(group.members.filter(member => typeof member === 'string'))] }] : []),
    }
  } catch {
    return empty
  }
}

export function readDeviceGroups(scope?: string) {
  return structuredClone(read(scope).groups)
}

export function useDeviceGroups(scope: Ref<string | undefined>) {
  const state = shallowRef<GroupState>(empty)
  const error = shallowRef('')
  const temporary = shallowRef(false)
  const groups = readonly(computed(() => state.value.groups))
  const revision = computed(() => state.value.revision)

  function sync() {
    state.value = read(scope.value)
    temporary.value = Boolean(scope.value && unsaved.has(scope.value))
  }

  watch(scope, () => { error.value = ''; sync() }, { immediate: true })

  function observe(event: Event) {
    if (event instanceof StorageEvent && event.key !== null && event.key !== prefix + scope.value) return
    if (event instanceof CustomEvent && event.detail !== scope.value) return
    sync()
  }

  onMounted(() => {
    window.addEventListener('storage', observe)
    window.addEventListener(changedEvent, observe)
  })
  onBeforeUnmount(() => {
    window.removeEventListener('storage', observe)
    window.removeEventListener(changedEvent, observe)
  })

  async function save(change: GroupChange, expectedRevision = revision.value) {
    const owner = scope.value
    error.value = ''
    try {
      if (!owner) throw new Error('当前账号的本机配置不可用。')
      const update = () => {
        if (scope.value !== owner) throw new Error('账号已变更，请重新操作。')
        const latest = read(owner)
        if (latest.revision !== expectedRevision) {
          sync()
          throw new Error('其他标签页已更新分组。请核对当前内容后重试。')
        }
        const next = { revision: latest.revision + 1, groups: changeDeviceGroups(latest.groups, change) }
        try {
          localStorage.setItem(prefix + owner, JSON.stringify(next))
          unsaved.delete(owner)
        } catch {
          unsaved.set(owner, next)
        }
        sync()
        window.dispatchEvent(new CustomEvent(changedEvent, { detail: owner }))
      }
      if (navigator.locks) await navigator.locks.request(prefix + owner, update)
      else update()
      return true
    } catch (failure) {
      error.value = failure instanceof Error ? failure.message : '无法保存分组。'
      return false
    }
  }

  return { groups, error, revision, temporary, save }
}
