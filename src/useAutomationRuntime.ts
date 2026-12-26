import { onBeforeUnmount, onMounted, shallowRef, watch, type Ref } from 'vue'
import { runAutomatic, type AutomationExecution } from './automationModel'
import { useAutomationStore } from './automationStore'
import type { EventNotice } from './eventFeed'
import type { Point } from './model'
import type { Session } from './session'

type RuntimeInputs = {
  points: Ref<Point[]>; timestamp: Ref<number | undefined>; telemetryError: Ref<boolean>
  session: Ref<Session | undefined>
}

export function automationNotice(execution: AutomationExecution): EventNotice {
  return {
    id: 'automation:' + execution.id, kind: 'automation', executionId: execution.id,
    level: execution.level, title: execution.ruleName, time: execution.time,
    message: execution.result.conditions.find(condition => condition.matched === true)?.label || '规则条件已满足。',
  }
}

export function useAutomationRuntime({ points, timestamp, telemetryError, session }: RuntimeInputs) {
  const store = useAutomationStore(session)
  const notices = shallowRef<EventNotice[]>([])
  let alive = true
  let timer: number | undefined

  async function observe() {
    if (!alive || document.hidden || !store.editable.value || !store.history.value.rules.some(rule => rule.enabled)) return
    const scope = store.scope.value
    const snapshot = { points: points.value, timestamp: timestamp.value, telemetryError: telemetryError.value, time: Date.now() }
    try {
      const executions = await store.update(current => {
        if (!alive || document.hidden) return { write: false, value: [] as AutomationExecution[] }
        const match = runAutomatic(current, snapshot)
        return { write: match.change, value: match.executions }
      })
      const visible = executions.filter(execution => execution.notice).map(automationNotice)
      if (visible.length && alive && store.editable.value && scope === store.scope.value) notices.value = visible
    } catch { /* The active account may have changed while waiting for the storage lock. */ }
  }

  watch([points, timestamp, telemetryError, store.editable], observe)
  onMounted(() => {
    void observe()
    timer = window.setInterval(observe, 15_000)
    document.addEventListener('visibilitychange', observe)
  })
  onBeforeUnmount(() => {
    alive = false
    window.clearInterval(timer)
    document.removeEventListener('visibilitychange', observe)
  })

  return { notices }
}
