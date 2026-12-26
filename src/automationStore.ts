import { computed, shallowRef, type Ref } from 'vue'
import { validateRule, type AutomationHistory, type AutomationRule } from './automationModel'
import type { Session } from './session'
import { hasCurrentStationAccess } from './siteScope'
import { isEnergyProject, project } from './projectProfile'

const prefix = `huineng.automation.demo.v1:${isEnergyProject ? project.profile : 'park'}:`
const changed = shallowRef(0)
const memory = new Map<string, AutomationHistory>()

export function automationScope(session?: Session) {
  if (session?.mode === 'demo') return prefix + 'demo'
  if (session?.mode === 'authenticated' && session.user && !session.user.mustChangePassword && hasCurrentStationAccess(session)) {
    return prefix + session.user.id
  }
  return undefined
}

export function canManageAutomation(session?: Session) {
  return Boolean(automationScope(session) && (session?.mode === 'demo' ||
    session?.user?.administrator || session?.user?.permissions.includes('alarms.manage')))
}

const emptyHistory = (): AutomationHistory => ({ rules: [], executions: [], latches: {} })

function read(key?: string): AutomationHistory {
  if (!key) return emptyHistory()
  if (memory.has(key)) return structuredClone(memory.get(key)!)
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null')
    if (Array.isArray(saved?.rules) && Array.isArray(saved?.executions) && saved?.latches) return saved
  } catch { /* Use memory if browser storage is unavailable. */ }
  return emptyHistory()
}

function write(key: string, history: AutomationHistory) {
  try {
    localStorage.setItem(key, JSON.stringify(history))
    memory.delete(key)
  } catch {
    memory.set(key, structuredClone(history))
  }
  changed.value += 1
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', event => {
    if (event.key?.startsWith(prefix)) changed.value += 1
  })
}

export function useAutomationStore(session: Ref<Session | undefined>) {
  const scope = computed(() => automationScope(session.value))
  const editable = computed(() => canManageAutomation(session.value))
  const history = computed(() => {
    void changed.value
    return read(scope.value)
  })
  const persisted = computed(() => {
    void changed.value
    return !scope.value || !memory.has(scope.value)
  })

  async function update<T>(change: (current: AutomationHistory) => { write: boolean; value: T }): Promise<T> {
    const key = scope.value
    const apply = () => {
      if (!key || key !== scope.value || !editable.value) throw new Error('当前账号无法修改联动规则。')
      const current = read(key)
      const next = change(current)
      if (next.write) write(key, current)
      return next.value
    }
    return key && navigator.locks ? navigator.locks.request(key, apply) : apply()
  }

  function save(rule: AutomationRule) {
    const copy: AutomationRule = {
      ...rule, name: rule.name.trim(),
      conditions: rule.conditions.map(condition => ({ ...condition })),
      hours: rule.hours ? { ...rule.hours } : null,
    }
    validateRule(copy)
    return update(current => {
      const index = current.rules.findIndex(candidate => candidate.id === copy.id)
      const previous = current.rules[index]
      if (copy.version > 0 && previous?.version !== copy.version) throw new Error('规则已在其他页面修改，请重新打开。')
      if (!previous && current.rules.length >= 40) throw new Error('最多可保存 40 条本机规则。')
      const normalized = copy.name.normalize('NFKC').toLocaleLowerCase('zh-CN')
      if (current.rules.some(candidate => candidate.id !== copy.id &&
          candidate.name.normalize('NFKC').toLocaleLowerCase('zh-CN') === normalized)) throw new Error('已有同名规则。')
      copy.version += 1
      if (previous) current.rules[index] = copy
      else current.rules.unshift(copy)
      const trigger = (candidate: AutomationRule) => JSON.stringify([candidate.enabled, candidate.logic, candidate.hours, candidate.conditions])
      if (!previous || trigger(previous) !== trigger(copy)) delete current.latches[copy.id]
      return { write: true, value: copy }
    })
  }

  function remove(rule: AutomationRule) {
    return update(current => {
      if (current.rules.find(candidate => candidate.id === rule.id)?.version !== rule.version) {
        throw new Error('规则已在其他页面修改，请重新打开。')
      }
      current.rules = current.rules.filter(candidate => candidate.id !== rule.id)
      delete current.latches[rule.id]
      return { write: true, value: undefined }
    })
  }

  return { scope, editable, history, persisted, update, save, remove }
}
