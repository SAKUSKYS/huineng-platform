import { shallowRef, watch, type Ref } from 'vue'
import { createEventNoticeTracker, type EventNotice, type TelemetryCheck } from './eventNoticeTracker'
import type { Point } from './model'
import type { SharedAlarmFeed } from './useMonitoringFeed'

export type { EventNotice } from './eventNoticeTracker'

function getSessionStorage(scope: string) {
  try {
    const storage = window.sessionStorage
    if (scope === 'demo') return storage
    return {
      getItem: (key: string) => storage.getItem(`${key}.${scope}`),
      setItem: (key: string, value: string) => storage.setItem(`${key}.${scope}`, value),
    }
  } catch { return undefined }
}

export function useEventNotices({ alarmFeed, telemetryCheck, pointById, noticeScope }: {
  alarmFeed: SharedAlarmFeed
  telemetryCheck: Ref<TelemetryCheck | undefined>
  pointById: Ref<Map<string, Point>>
  noticeScope: string
}) {
  const tracker = createEventNoticeTracker(getSessionStorage(noticeScope))
  const notices = shallowRef<EventNotice[]>([])

  watch([alarmFeed.data, telemetryCheck], ([alarms, check], [previousAlarms, previousCheck]) => {
    const batch: EventNotice[] = []
    const time = alarmFeed.requestedAt.value
    if (alarms !== previousAlarms && Array.isArray(alarms?.events) && time !== undefined) {
      batch.push(...tracker.observeAlarms(alarms.events, time, id => pointById.value.get(id)?.name))
    }
    if (check && check !== previousCheck) batch.push(...tracker.observeTelemetry(check))
    if (batch.length) notices.value = batch
  })

  return notices
}
