import { activityCarbon, carbonNumber, carbonTonnes, carbonTotal, type CarbonPlan, type CarbonProject, type EmissionActivity } from './carbonAnalysis'

export function displayTonnes(value: number | null) {
  if (value === null) return '—'
  if (value !== 0 && Math.abs(value) < .001) return value > 0 ? '< 0.001' : '> −0.001'
  return carbonNumber(value)
}

export function inventory(plan: CarbonPlan, year: number, currentMonth: string) {
  const periods = Array.from({ length: 12 }, (_, i) => year + '-' + String(i + 1).padStart(2, '0'))
  const elapsed = periods.filter(period => period < currentMonth)
  const bySource = new Map<string, Map<string, EmissionActivity>>()
  for (const row of plan.activities) {
    if (!bySource.has(row.sourceId)) bySource.set(row.sourceId, new Map())
    bySource.get(row.sourceId)!.set(row.month, row)
  }
  const sources = plan.sources.map(source => {
    const data = bySource.get(source.id)
    const cells = periods.map(period => {
      const row = data?.get(period)
      const tonnes = row ? carbonTonnes(activityCarbon(row)) : null
      const state = row?.method === 'demo-meter' ? '单日' : period >= currentMonth ? '未结月' : row ? '已填' : '缺报'
      return { period, row, state, tonnes }
    })
    const rows = cells.flatMap(cell => cell.row ?? [])
    const closed = rows.filter(row => row.month < currentMonth)
    const gaps = cells.filter(cell => cell.period < currentMonth && cell.state !== '已填')
    const history = plan.reviews.filter(r => r.year === year && r.sourceId === source.id)
    const last = history.at(-1)
    const through = elapsed.at(-1) ?? ''
    // A review covers closed months and the factors that were actually applied, independent of later factor-library edits.
    const snapshot = JSON.stringify([source.name, source.kind, through, closed])
    const state = !through ? '未到期' : last && last.snapshot !== snapshot ? '待复核'
      : last?.approved ? '已通过' : last ? '待整改' : gaps.length ? '待补报' : '待核查'
    return { source, cells, rows, gaps, history, last, through, snapshot, state,
      closedTonnes: closed.length ? carbonTonnes(carbonTotal(closed)) : null,
      tonnes: rows.length ? carbonTonnes(carbonTotal(rows)) : null }
  })
  return { sources, periods, elapsed, year, currentMonth }
}
export type Inventory = ReturnType<typeof inventory>
export type SourceSummary = Inventory['sources'][number]

export function projectError(plan: CarbonPlan, project: CarbonProject) {
  if (!project.name.trim() || !project.owner.trim()) return '请填写项目名称和责任人。'
  if (!plan.sources.some(item => item.id === project.sourceId)) return '请选择排放源。'
  if (!Number.isFinite(project.target) || project.target < .001 || project.target > 1e9) return '请填写有效的年度减排目标。'
  if (!Number.isInteger(project.weight) || project.weight < 1 || project.weight > 100) return '权重应为 1 至 100 的整数。'
  const others = plan.projects.filter(p => p.year === project.year && p.id !== project.id)
  if (others.some(p => p.sourceId === project.sourceId)) return '本年度该排放源已有项目，请合并措施以免重复计算。'
  if (others.some(p => p.name === project.name.trim())) return '本年度已有同名项目。'
  if (others.reduce((sum, row) => sum + row.weight, project.weight) > 100) return '年度项目总权重不能超过 100%。'
  return ''
}

export function assessProjects(plan: CarbonPlan, current: Inventory) {
  const prior = inventory(plan, current.year - 1, current.currentMonth)
  const projects = plan.projects.filter(p => p.year === current.year).map(project => {
    const source = current.sources.find(item => item.source.id === project.sourceId)!
    const base = prior.sources.find(item => item.source.id === project.sourceId)!
    const comparisons = current.elapsed.map((period, index) => {
      const row = source.cells[index].row
      const previous = base.cells[index].row
      const issue = !previous ? '基期缺报' : !row ? '本期缺报'
        : row.method === 'demo-meter' || previous.method === 'demo-meter' ? '仅有单日'
        : row.factor.unit !== previous.factor.unit || row.kind !== previous.kind ? '单位或类型变化' : ''
      if (!row || !previous || issue) return { period, issue, baseline: null, actual: null, row, previous }
      return { period, issue, row, previous, baseline: carbonTonnes(previous.quantity * row.factor.kgPerUnit),
        actual: carbonTonnes(activityCarbon(row)) }
    })
    const missing = comparisons.filter(c => c.issue)
    const complete = comparisons.length > 0 && !missing.length
    const baseline = complete ? comparisons.reduce((sum, row) => sum + row.baseline!, 0) : null
    const actual = complete ? comparisons.reduce((sum, row) => sum + row.actual!, 0) : null
    const reduction = complete ? Number((baseline! - actual!).toPrecision(12)) : null
    const progress = reduction === null ? null : reduction / project.target * 100
    const points = progress === null ? null : Math.min(100, Math.max(0, progress)) * project.weight / 100
    const reviewed = source.state === '已通过' && base.state === '已通过'
    return { project, source, comparisons, missing, baseline, actual, reduction, progress, points, reviewed }
  })
  const weight = projects.reduce((sum, p) => sum + p.project.weight, 0)
  const complete = projects.length > 0 && projects.every(p => p.points !== null)
  return { projects, weight, target: projects.reduce((sum, p) => sum + p.project.target, 0),
    reduction: complete ? projects.reduce((sum, p) => sum + p.reduction!, 0) : null,
    score: complete && weight === 100 ? projects.reduce((sum, p) => sum + p.points!, 0) : null,
    final: complete && weight === 100 && current.elapsed.length === 12 && projects.every(p => p.reviewed) }
}
export type Assessment = ReturnType<typeof assessProjects>
