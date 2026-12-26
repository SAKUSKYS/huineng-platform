import type { Asset } from './assetManagement'
import type { DeviceGroup } from './deviceGroups'
import type { Doc, Item } from './model'
import type { Inventory, InventoryDevice, InventorySite } from './siteInventory'

type TopologyGroup = Readonly<Omit<DeviceGroup, 'members'>> & { readonly members: readonly string[] }

export type TopologyNode = {
  key: string; id: string; title: string; kind: 'project' | 'site' | 'area' | 'device' | 'gateway' | 'asset' | 'group'
  site?: InventorySite; device?: InventoryDevice; asset?: Asset; group?: TopologyGroup; children: TopologyNode[]
}

export function linkedAssets(assets: Asset[], site: InventorySite, device: InventoryDevice) {
  return assets.filter(asset => asset.siteId === site.id && asset.deviceId !== null &&
    (asset.deviceId === device.id || asset.deviceId === device.telemetryDeviceCode))
}

const node = (kind: TopologyNode['kind'], id: string, title: string, parent = ''): TopologyNode => ({
  key: `${parent}/${kind}:${id}`, kind, id, title, children: [],
})

export function buildDeviceTopology(inventory: Inventory, assets: Asset[], groups: readonly TopologyGroup[], collectionSite: string) {
  function assetNode(asset: Asset, site: InventorySite, owner: TopologyNode) {
    return { ...node('asset', asset.id, asset.name, owner.key), site, asset }
  }

  function deviceNode(device: InventoryDevice, site: InventorySite, owner: TopologyNode) {
    const record = { ...node(device.role, device.id, device.name, owner.key), site, device }
    record.children = linkedAssets(assets, site, device).map(asset => assetNode(asset, site, record))
    return record
  }

  return inventory.projects.map(project => {
    const projectNode = node('project', project.id, project.name)
    projectNode.children = inventory.sites.filter(site => site.projectId === project.id).map(site => {
      const siteNode = { ...node('site', site.id, site.name, projectNode.key), site }
      const allAssets = assets.filter(asset => asset.siteId === site.id)
      const assigned = new Set(site.devices.flatMap(device => linkedAssets(allAssets, site, device).map(asset => asset.id)))
      siteNode.children = site.areas.map(area => {
        const areaNode = { ...node('area', area.id, area.name, siteNode.key), site }
        areaNode.children = [
          ...site.devices.filter(device => device.areaId === area.id).map(device => deviceNode(device, site, areaNode)),
          ...allAssets.filter(asset => asset.areaId === area.id && !assigned.has(asset.id)).map(asset => assetNode(asset, site, areaNode)),
        ]
        return areaNode
      })
      siteNode.children.push(...allAssets.filter(asset => !assigned.has(asset.id) && !site.areas.some(area => area.id === asset.areaId))
        .map(asset => assetNode(asset, site, siteNode)))
      if (site.id === collectionSite) siteNode.children.push(...groups.map(group => {
        const groupNode = { ...node('group', group.id, group.name, siteNode.key), group, site }
        groupNode.children = group.members.flatMap(code => {
          const record = site.devices.find(device => device.telemetryDeviceCode === code)
          return record ? [deviceNode(record, site, groupNode)] : [{ ...node('device', code, code, groupNode.key), site }]
        })
        return groupNode
      }))
      return siteNode
    })
    return projectNode
  })
}

export function topologyMatches(node: TopologyNode, query: string) {
  return [node.title, node.id, node.device?.modelId, node.device?.telemetryDeviceCode, node.asset?.code].some(value =>
    value?.toLocaleLowerCase('zh-CN').includes(query))
}

export function filterDeviceTopology(nodes: TopologyNode[], query: string): TopologyNode[] {
  return nodes.flatMap(node => {
    if (topologyMatches(node, query)) return [node]
    const children = filterDeviceTopology(node.children, query)
    return children.length ? [{ ...node, children }] : []
  })
}

export function indexTopology(nodes: TopologyNode[], result = new Map<string, TopologyNode>()) {
  for (const node of nodes) {
    result.set(node.key, node)
    indexTopology(node.children, result)
  }
  return result
}

const deviceCode = (item?: Item) => item?.pointId?.split('.')[0]

export function publishedConnections(doc?: Doc, device?: string) {
  if (!doc || !Array.isArray(doc.items) || !Array.isArray(doc.wires)) return []
  const items = new Map(doc.items.map(item => [item.id, item]))
  return doc.wires.flatMap(wire => {
    const from = items.get(wire.from.id)
    const to = items.get(wire.to.id)
    if (!from || !to || (device && deviceCode(from) !== device && deviceCode(to) !== device)) return []
    return [{ id: wire.id, from, to, fromPort: wire.from.port, toPort: wire.to.port }]
  })
}
