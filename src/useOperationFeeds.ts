import { computed, inject, onScopeDispose, provide, ref, watch, type InjectionKey, type Ref, type WatchSource } from 'vue'
import { allows } from './permissions'
import type { InspectionRecordFeed } from './useInspections'
import { useMonitoringFeed } from './useMonitoringFeed'
import type { WorkFeed } from './useOperations'

function setupFeeds() {
  const workReaders = ref(0)
  const inspectionReaders = ref(0)
  const work = useMonitoringFeed<WorkFeed>(computed(() => workReaders.value && allows('workorders.view') ? '/api/workorders' : ''))
  const inspections = useMonitoringFeed<InspectionRecordFeed>(computed(() => inspectionReaders.value && allows('inspections.view') ? '/api/inspection-records' : ''))
  return { work, inspections, workReaders, inspectionReaders }
}

const operationFeedsKey: InjectionKey<ReturnType<typeof setupFeeds>> = Symbol('operationFeeds')

export function provideOperationFeeds() {
  provide(operationFeedsKey, setupFeeds())
}

function operationFeeds() {
  const feeds = inject(operationFeedsKey)
  if (!feeds) throw new Error('运维数据源尚未初始化。')
  return feeds
}

function listen(counter: Ref<number>, active: WatchSource<boolean>) {
  let counted = false
  watch(active, value => {
    if (value === counted) return
    counter.value += value ? 1 : -1
    counted = value
  }, { immediate: true, flush: 'sync' })
  onScopeDispose(() => { if (counted) counter.value -= 1 })
}

export function useWorkOrdersFeed(active: WatchSource<boolean> = () => true) {
  const feeds = operationFeeds()
  listen(feeds.workReaders, active)
  return feeds.work
}

export function useInspectionRecordsFeed(active: WatchSource<boolean> = () => true) {
  const feeds = operationFeeds()
  listen(feeds.inspectionReaders, active)
  return feeds.inspections
}
