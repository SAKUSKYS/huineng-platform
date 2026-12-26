const digits = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 })
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Shanghai' })
const calendar = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Shanghai' })
const full = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Shanghai',
})

export const isReading = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
export const readingText = (value: number | null | undefined) => isReading(value) ? digits.format(value) : '—'
export const pointTime = (time: number) => full.format(time)
export const axisTime = (time: number, range: number) => (range > 86_400_000 ? calendar : clock).format(time)

export function plotScale(values: number[], startAtZero = false) {
  const low = values.length ? Math.min(...values) : 0
  const high = values.length ? Math.max(...values) : 1
  const pad = Math.max((high - low) * .08, Math.max(Math.abs(high), Math.abs(low)) * .02, .001)
  const start = startAtZero || (low >= 0 && low - pad < 0) ? 0 : low - pad
  const end = high + pad
  const approximate = Math.max(end - start, .001) / 4
  const magnitude = 10 ** Math.floor(Math.log10(approximate))
  const step = ([1, 2, 2.5, 5, 10].find(part => part * magnitude >= approximate) ?? 10) * magnitude
  const minimum = Math.floor(start / step) * step
  const maximum = Math.max(minimum + step, Math.ceil(end / step) * step)
  const length = Math.round((maximum - minimum) / step) + 1
  const ticks = Array.from({ length }, (_, index) => +(minimum + index * step).toPrecision(12))
  return { minimum, maximum, ticks }
}

export function nearestTime<T extends { time: number }>(samples: readonly T[], time: number) {
  if (!samples.length) return undefined
  let left = 0
  let right = samples.length - 1
  while (left < right) {
    const middle = Math.floor((left + right) / 2)
    if (samples[middle]!.time < time) left = middle + 1
    else right = middle
  }
  const current = samples[left]!
  const previous = samples[left - 1]
  return previous && Math.abs(previous.time - time) < Math.abs(current.time - time) ? previous : current
}
