import { isDistributionProject } from './projectProfile'

// The electrical registers for out1–3 are shared with the factory demo, but
// this installation monitors their switchgear, not the downstream machinery.
export const cabinets = [
  { id: 'hv-in', code: 'AH01', model: '高压进线柜', key: 'ia' },
  { id: 'hv-pt', code: 'AH02', model: 'PT 柜', key: 'uab' },
  { id: 'hv-t1', code: 'AH03', model: '主变馈线柜', key: 'ia' },
  { id: 'hv-spare', code: 'AH04', model: '高压备用柜', key: 'ia' },
  { id: 'in1', code: 'AA01', model: '低压进线柜', key: 'p' },
  { id: 'out1', code: 'AA02', model: '动力出线柜', key: 'p' },
  { id: 'out2', code: 'AA03', model: '照明出线柜', key: 'p' },
  { id: 'out3', code: 'AA04', model: '空调出线柜', key: 'p' },
  { id: 'out4', code: 'AA05', model: '低压备用柜', key: 'p' },
] as const

export const transformerKva = 630
export const roomCabinet = (id: string) => isDistributionProject ? cabinets.find(item => item.id === id) : undefined
export const previewId = (id: string) => roomCabinet(id) || (isDistributionProject && id === 'power') ? 'room-' + id : id
