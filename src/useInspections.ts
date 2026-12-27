import { computed, ref, watch, type Ref } from 'vue'

export type InspectionPlan = {
  id: string; device: string; name: string; checklist: string; intervalDays: number
  nextDue: number; active: boolean; lastRun: number | null; revision: number
}
export type InspectionRecord = {
  id: string; planId: string; planName: string; device: string; checklist: string; dueAt: number
  executedAt: number; result: 'normal' | 'abnormal'; note: string; actor: string; workOrderId: string | null
  signed?: boolean; signature?: number[][]
}
export type InspectionPlanFeed = { plans: InspectionPlan[]; devices: string[]; supportsSignature?: boolean }
export type InspectionRecordFeed = { records: InspectionRecord[]; devices: string[] }
export const resultLabels = { normal: '正常', abnormal: '异常' } as const

const date = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
const dateTime = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
export const inspectionDate = (value: number) => date.format(value)
export const inspectionTime = (value: number) => dateTime.format(value)

export function dateInput(time: number) {
  const local = new Date(time)
  return [local.getFullYear(), local.getMonth() + 1, local.getDate()].map(part => String(part).padStart(2, '0')).join('-')
}

export function paginate<T>(entries: Ref<T[]>, filterSignature: Ref<string>) {
  const page = ref(1)
  const size = 15
  const pageCount = computed(() => Math.max(1, Math.ceil(entries.value.length / size)))
  const rows = computed(() => entries.value.slice((page.value - 1) * size, page.value * size))
  watch(filterSignature, () => { page.value = 1 })
  watch(pageCount, count => { page.value = Math.min(page.value, count) })
  return { page, pageCount, rows }
}
