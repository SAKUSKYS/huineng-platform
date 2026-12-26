import { dateInput, type InspectionPlan, type InspectionRecord } from './useInspections'

export const inPeriod = (date: string, from: string, to: string) => (!from || from <= date) && (!to || date <= to)
export const missedDay = (plan: InspectionPlan, now: number) => plan.active && dateInput(plan.nextDue) < dateInput(now)
export const lateVisit = (r: InspectionRecord) => dateInput(r.executedAt) > dateInput(r.dueAt)

// A later visit to the same plan and device is evidence of another inspection, not a repair.
export function inspectionReview(records: InspectionRecord[]) {
  const groups = new Map<string,InspectionRecord[]>()
  for (const r of records) {
    const key = JSON.stringify([r.device,r.planId])
    if (!groups.has(key)) groups.set(key,[])
    groups.get(key)!.push(r)
  }
  const result = new Map<string,{ previous?: InspectionRecord; next?: InspectionRecord; abnormal: number }>()
  for (const list of groups.values()) {
    list.sort((a,b) => a.executedAt-b.executedAt)
    const abnormal = list.filter(r => r.result === 'abnormal').length
    // Simultaneous records cannot establish which inspection happened first.
    for (let i = 0; i < list.length;) {
      let j = i + 1
      while (j < list.length && list[j].executedAt === list[i].executedAt) j++
      for (let k = i; k < j; k++) result.set(list[k].id,{ previous:list[i-1], next:list[j], abnormal })
      i = j
    }
  }
  return result
}
