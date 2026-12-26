export const widgetLabels = { value: '实时数值', history: '历史趋势', gauge: '量程仪表', ranking: '测点排行' } as const
export const widthLabels = { compact: '一列', wide: '两列', full: '整行' } as const
export const historyOptions = [1, 6, 24, 168] as const

export type WidgetKind = keyof typeof widgetLabels
export type WidgetWidth = keyof typeof widthLabels
export type WidgetHours = (typeof historyOptions)[number]
export type DashboardWidget = {
  id: string; title: string; kind: WidgetKind; width: WidgetWidth; points: string[]
  min: number; max: number; hours: WidgetHours
}
export type Dashboard = { id: string; name: string; widgets: DashboardWidget[] }
export type DashboardPreferences = { selected: string; boards: Dashboard[] }

export function widget(id: string, points: string[], options: Partial<DashboardWidget> = {}): DashboardWidget {
  return { id, points, title: '', kind: 'value', width: 'compact', min: 0, max: 100, hours: 24, ...options }
}

export function dutyBoard(id: string, name?: string, profile?: string): Dashboard {
  if (profile === 'solar') return { id, name: name ?? '光伏值班', widgets: [
    widget(`${id}-power`, ['pv1.p'], { title: '交流输出功率' }),
    widget(`${id}-irr`, ['pv1.irr'], { title: '组件面辐照度', kind: 'gauge', max: 1400 }),
    widget(`${id}-panel`, ['pv1.panel'], { title: '组件温度' }),
    widget(`${id}-history`, ['pv1.p'], { title: '光伏出力 · 近 24 小时', kind: 'history', width: 'wide' }),
    widget(`${id}-eff`, ['pv1.eff'], { title: '逆变效率', kind: 'gauge' }),
  ] }
  if (profile === 'storage') return { id, name: name ?? '储能值班', widgets: [
    widget(`${id}-power`, ['ess1.p'], { title: '充放电功率' }),
    widget(`${id}-soc`, ['ess1.soc'], { title: '荷电状态', kind: 'gauge' }),
    widget(`${id}-temp`, ['ess1.tmax'], { title: '单体最高温度' }),
    widget(`${id}-history`, ['ess1.p'], { title: '充放电功率 · 近 24 小时', kind: 'history', width: 'wide' }),
    widget(`${id}-soh`, ['ess1.soh'], { title: '电池健康度', kind: 'gauge' }),
  ] }
  name ??= '配电值班'
  return { id, name, widgets: [
    widget(`${id}-load`, ['in1.p'], { title: '主进线有功功率' }),
    widget(`${id}-current`, ['in1.i'], { title: '主进线电流', kind: 'gauge', max: 250 }),
    widget(`${id}-voltage`, ['in1.u'], { title: '主进线线电压' }),
    widget(`${id}-history`, ['in1.p'], { title: '主进线 24 小时负荷', kind: 'history', width: 'wide' }),
    widget(`${id}-ranking`, ['out1.p', 'out2.p', 'out3.p', 'out4.p'], { title: '支路有功功率排行', kind: 'ranking' }),
  ] }
}

export function startingBoards(profile?: string): DashboardPreferences {
  const points = profile === 'solar' ? ['pv1.p', 'pv1.irr', 'pv1.pdc', 'pv1.udc', 'pv1.idc', 'pv1.temp']
    : profile === 'storage' ? ['ess1.p', 'ess1.soc', 'ess1.soh', 'ess1.vmin', 'ess1.vmax', 'ess1.insulation']
    : ['in1.p', 'in1.i', 'in1.u', 'out1.i', 'out2.p', 'out3.p']
  return { selected: 'default', boards: [dutyBoard('default', undefined, profile), { id: 'common', name: '常用测点',
    widgets: points.map(point => widget(`common-${point}`, [point])) }] }
}

function pointIds(value: unknown) {
  return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string' && Boolean(id)))] : []
}

function readWidget(value: unknown): DashboardWidget | undefined {
  if (!value || typeof value !== 'object') return
  const data = value as Partial<DashboardWidget>
  if (typeof data.id !== 'string' || !data.id) return
  const kind = data.kind && Object.hasOwn(widgetLabels, data.kind) ? data.kind : 'value'
  const width = data.width && Object.hasOwn(widthLabels, data.width) ? data.width : 'compact'
  const points = pointIds(data.points).slice(0, kind === 'ranking' ? 8 : 1)
  if (!points.length) return
  const rangeValid = typeof data.min === 'number' && typeof data.max === 'number' && Number.isFinite(data.min) && Number.isFinite(data.max) && data.max > data.min
  return widget(data.id, points, {
    title: typeof data.title === 'string' ? data.title : '', kind, width,
    min: rangeValid ? data.min! : 0, max: rangeValid ? data.max! : 100,
    hours: data.hours && historyOptions.includes(data.hours) ? data.hours : 24,
  })
}

export function parseDashboards(value: unknown): DashboardPreferences | undefined {
  if (!value || typeof value !== 'object') return
  const data = value as { boards?: unknown; selected?: unknown }
  if (!Array.isArray(data.boards)) return
  const boards: Dashboard[] = []
  for (const entry of data.boards) {
    if (!entry || typeof entry.id !== 'string' || typeof entry.name !== 'string' || boards.some(board => board.id === entry.id)) continue
    const widgets = Array.isArray(entry.widgets)
      ? entry.widgets.map(readWidget).filter((item: DashboardWidget | undefined): item is DashboardWidget => Boolean(item))
      : pointIds(entry.points).map((point, index) => widget(`${entry.id}-point-${index}`, [point]))
    boards.push({ id: entry.id, name: entry.name, widgets })
  }
  if (!boards.length) return
  const selected = boards.find(board => board.id === data.selected)?.id ?? boards[0]!.id
  return { selected, boards }
}
