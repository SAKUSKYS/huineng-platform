import { isSolarProject, isStorageProject } from './projectProfile'

export const primaryDevice = isSolarProject ? 'pv1' : isStorageProject ? 'ess1' : 'in1'
export const primaryPower = primaryDevice + '.p'
export const primaryDeviceName = isSolarProject ? '屋顶光伏逆变器' : isStorageProject ? '储能系统' : '1号进线'
