import { stamp } from './projectRuntime'

export const resultLabels = { written: '实写', duplicate: '重复', expired: '过期' } as const
type Result = keyof typeof resultLabels
export type PointCounts = {
  total: number
  written: number
  duplicate: number
  expired: number
  skipped: number
}
export type PointReview = PointCounts & {
  receivedAt: number
  truncated: boolean
  details: { pointId: string; time: number; sentAt: number; reason: Result }[]
}

const timestamp = (ms: number) => Number.isSafeInteger(ms) && ms > 0 && ms < 8e15
export const precise = (ms: number) => stamp(ms) + (ms % 1000 ? '.' + String(ms % 1000).padStart(3, '0') : '')

export function validCounts(counts?: PointCounts): counts is PointCounts {
  if (!counts) return false
  const { total, written, duplicate, expired, skipped } = counts
  return [total, written, duplicate, expired, skipped].every(n => Number.isSafeInteger(n) && n >= 0) &&
    total === written + duplicate + expired + skipped
}

// Keep frame receipts usable if an older station omits the review or sends incomplete counts.
export function validReview(review?: PointReview): review is PointReview {
  if (!review || !timestamp(review.receivedAt) || !Array.isArray(review.details) ||
      review.details.length > 20 || typeof review.truncated !== 'boolean') return false
  if (!validCounts(review) || review.truncated !== (review.details.length < review.total - review.skipped)) return false
  const shown = { written: 0, duplicate: 0, expired: 0 }
  return review.details.every(row => typeof row?.pointId === 'string' && row.pointId.trim() &&
    timestamp(row.time) && timestamp(row.sentAt) && typeof row.reason === 'string' && Object.hasOwn(resultLabels, row.reason) &&
    ++shown[row.reason] <= review[row.reason])
}
