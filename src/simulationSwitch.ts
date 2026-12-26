import { inject, provide, ref, shallowRef, type InjectionKey } from 'vue'
import { apiFetch } from './session'
import type { SecuritySummary, Verification } from './operationSecurity'

export type SwitchBit = 0 | 1
export type SwitchPoint = {
  pointId: string
  device: string
  value: SwitchBit | null
  sampleTime: number | null
  blocked: string | null
}

export type SwitchRequest = {
  requestId: string
  pointId: string
  expected: SwitchBit
  target: SwitchBit
  sampleTime: number
  reason: string
}

export const controlStates = {
  sending: '正在下发', awaiting: '等待网关回读', verified: '回读一致',
  mismatch: '回读不一致', timeout: '回读超时', rejected: '操作被拒绝',
}
export type ControlRecord = SwitchRequest & {
  device: string
  actor: string
  status: keyof typeof controlStates
  requestedAt: number
  acceptedAt: number | null
  readAt: number | null
  readValue: SwitchBit | null
  deadline: number
  detail: string
}
export type StationControl = { canControl: boolean; points: SwitchPoint[]; records: ControlRecord[]; security?: SecuritySummary }

export function controlLabel(record: ControlRecord) {
  if (record.status === 'timeout' && record.acceptedAt == null) return '网关应答超时'
  return controlStates[record.status]
}

export const pendingControl = (record: ControlRecord) => record.status === 'sending' || record.status === 'awaiting'
export const switchState = (bit?: SwitchBit | null) => bit === 0 ? '分闸' : bit === 1 ? '合闸' : '未知'

export class SwitchError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

async function request(input?: SwitchRequest & { verification: Verification }) {
  const response = await apiFetch('/api/station-control', {
    method: input ? 'POST' : 'GET',
    headers: input ? { 'Content-Type': 'application/json', 'X-Role': 'operator' } : { 'X-Role': 'operator' },
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(9000),
    body: input && JSON.stringify(input),
  })
  const data = await response.json().catch(() => null)
  if (!response.ok) throw new SwitchError(typeof data?.error === 'string' ? data.error : '开关操作请求失败。', response.status)
  return data
}

export async function fetchControls(): Promise<StationControl> {
  const data = await request()
  if (!Array.isArray(data?.points) || !Array.isArray(data?.records)) throw new SwitchError('站端控制状态不完整。', 502)
  return data
}

export async function sendControl(input: SwitchRequest, verification: Verification): Promise<ControlRecord> {
  const { record } = await request({ ...input, verification })
  if (record?.requestId !== input.requestId || record.pointId !== input.pointId || record.target !== input.target)
    throw new SwitchError('回执与本次操作不对应。', 502)
  return record
}

// The workbench owns this instance. Neither links nor saved browser state can stage an operation.
const controlKey: InjectionKey<ReturnType<typeof provideSimulationSwitch>> = Symbol('simulation-switch')
export const switchList = 'switch-list'
export function provideSimulationSwitch() {
  const available = shallowRef(new Set<string>())
  const writable = ref(false)
  const selected = ref('')
  const has = (id: string) => available.value.has(id)
  function list() {
    if (available.value.size && !selected.value) selected.value = switchList
  }
  function open(id: string) {
    if (has(id) && (!selected.value || selected.value === switchList)) selected.value = id
  }
  const context = { available, writable, selected, open, has, list }
  provide(controlKey, context)
  return context
}

export const useSimulationSwitch = () => inject(controlKey, null)
