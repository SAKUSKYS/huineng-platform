import defaults from '../projects/enterprise-demo/project.json'

// Read the release's embedded manifest once, before the router or the Vue app starts.
// The profile controls site-specific content. Only the module list grants page access.
type Project = { home: string; modules: string[]; name?: string; profile?: string; facility?: string }
const binding = typeof document === 'undefined' ? undefined : document.getElementById('project-modules')
export const project: Project = binding ? JSON.parse(binding.textContent ?? '') : { home: defaults.home, modules: defaults.modules }
if (!Array.isArray(project.modules) || !project.modules.includes(project.home) ||
    new Set(project.modules).size !== project.modules.length) {
  throw new Error('项目首页或模块清单无效。')
}

export const isDistributionProject = project.profile === 'distribution'
export const isSolarProject = project.profile === 'solar'
export const isStorageProject = project.profile === 'storage'
export const isEnergyProject = isSolarProject || isStorageProject
export const isSpecialist = isEnergyProject || isDistributionProject
export const projectName = project.name || '汇能智能'
const facilityNames = {cooling:'中央空调',charging:'充电设施',air:'空压站',water:'给排水',data:'数据中心'}
export const projectFacility = (Object.keys(facilityNames) as (keyof typeof facilityNames)[]).find(k=>k===project.facility)
export const platformTitle = projectFacility ? facilityNames[projectFacility]+'监测平台'
  : isSolarProject ? '光伏运营平台' : isStorageProject ? '储能运营平台' : isDistributionProject ? '配电房监测平台' : '综合能源监测平台'
export const stationName = isSpecialist || projectFacility ? projectName : '园区配电站'
export const liveStationName = isSpecialist ? projectName : '当前采集站'
export const currentStation = '@current-station'
export const demoStation = isSpecialist ? currentStation : 'LOCAL-PARK-01'
