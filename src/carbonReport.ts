import { activityCarbon, activityMethods, carbonNumber, carbonRate, carbonTonnes, carbonTotal, emissionKinds, type CarbonPlan } from './carbonAnalysis'
import { displayTonnes, type Inventory, type Assessment } from './carbonAccounting'
import { siteDateTime } from './energyCalendar'
import type { PdfReport } from './reportPdf'

function snapshot(demo: boolean, plan: CarbonPlan, ledger: Inventory) {
  const { sources, elapsed, year } = ledger
  const rows = sources.flatMap(item => item.rows)
  const title = year + ' 年企业碳排放报告'
  const status = elapsed.length === 12 && sources.every(s => s.state === '已通过') ? '全年内部核查通过' : '阶段性测算'
  const scope = demo ? '本机测算，含参考用量及自设因子' : '本站临时测算'
  return { rows, title, status, scope, total: carbonTonnes(carbonTotal(rows)), budget: plan.budgets[year] }
}

export function carbonPdf(site: string, demo: boolean, plan: CarbonPlan, ledger: Inventory, assessment: Assessment): PdfReport {
  const { sources, elapsed } = ledger
  const { title, scope, status, total, budget, rows } = snapshot(demo, plan, ledger)
  const expected = sources.length * elapsed.length
  const gaps = sources.reduce((sum, source) => sum + source.gaps.length, 0)
  const score = assessment.score === null ? '—' : carbonNumber(assessment.score) + ' / 100'
  const scoreLabel = assessment.final ? '年度得分' : '预估得分'
  const detail: string[][] = []
  for (const item of sources) {
    const name = item.source.name
    const coverage = elapsed.length ? '齐报 ' + (elapsed.length - item.gaps.length) + ' / ' + elapsed.length + ' 月' : '暂无已结束月份'
    detail.push(['排放源', name, '全年已填报', displayTonnes(item.tonnes), item.state + ' · ' + coverage,
      item.gaps.map(gap => gap.period + ' ' + gap.state).join('、') || (elapsed.length ? '已结束月份均有整月记录' : '尚未到核查期')])
    for (const h of item.history) {
      detail.push(['核查', name, '截至 ' + h.through, displayTonnes(h.tonnes),
        (h.approved ? '通过' : '退回整改') + ' · ' + h.reviewer + '\n' + siteDateTime(h.time),
        '证据　' + h.evidence + '\n意见　' + h.note])
    }
  }
  for (const { project, source, baseline, actual, reduction, points, progress, missing } of assessment.projects) {
    detail.push(['减碳项目', project.name + '\n' + source.source.name, project.owner + '\n权重 ' + project.weight + '%',
      displayTonnes(actual), '基线 ' + displayTonnes(baseline) + ' · 目标 ' + displayTonnes(project.target) +
        '\n减排估算 ' + displayTonnes(reduction),
      missing.length ? missing.map(c => c.period + ' ' + c.issue).join('、') :
        progress === null || points === null ? '未到考核期' : '完成 ' + carbonNumber(progress) + '% · 得分 ' + carbonNumber(points)])
  }
  for (const r of rows) {
    detail.push([emissionKinds[r.kind], r.sourceName, r.month, displayTonnes(carbonTonnes(activityCarbon(r))),
      carbonRate(r.quantity) + ' ' + r.factor.unit + ' × ' + carbonRate(r.factor.kgPerUnit) + '\n' + r.factor.year + ' 年 · ' + r.factor.name,
      activityMethods[r.method] + ' · ' + r.reference + '\n因子 · ' + r.factor.reference])
  }
  return {
    title, filename: title + (demo ? '-本机测算' : '-临时'),
    subtitle: [site, scope, status, '核算范围为本站登记排放源', '核查截止月 ' + (elapsed.at(-1) ?? '—')].join('  ·  '),
    metrics: [
      { label: '已填报排放量 (tCO2e)', value: rows.length ? displayTonnes(total) : '—' },
      { label: '年度预算 (tCO2e) / 使用率', value: budget ? carbonNumber(budget) + ' / ' + carbonNumber(total / budget * 100) + '%' : '未设置' },
      { label: '整月覆盖（排放源 × 已结束月份）', value: expected ? (expected - gaps) + ' / ' + expected : '—' },
      { label: '减碳项目' + scoreLabel, value: score },
    ],
    columns: ['类别', '对象', '期间 / 责任', '排放 (tCO2e)', '核算依据 / 核查结论', '出处 / 说明'],
    rows: rows.length ? detail : [],
    note: '排放量 = 活动量 × 因子 (kgCO2e/单位) ÷ 1,000。合计含单日和未结月填报，缺报不补零。核查仅覆盖已结束月份。\n' +
      '项目基线按上年同期活动量及本期因子计算，减排估算不抵扣排放。项目按完成率加权，单项得分不超过权重。仅供内部分析。',
  }
}

function escape(value: unknown) {
  return String(value ?? '—').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function table(columns: string[], rows: unknown[][]) {
  if (!rows.length) return '<p>暂无记录</p>'
  return '<table><thead><tr>' + columns.map(label => '<th>' + escape(label) + '</th>').join('') + '</tr></thead><tbody>' +
    rows.map(row => '<tr>' + row.map(cell => '<td>' + escape(cell) + '</td>').join('') + '</tr>').join('') + '</tbody></table>'
}

export function exportCarbonReport(site: string, demo: boolean, plan: CarbonPlan, ledger: Inventory, assessment: Assessment) {
  const { sources, elapsed } = ledger
  const { rows, title, status, scope, total, budget } = snapshot(demo, plan, ledger)
  if (!rows.length) return
  const report = [
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>' + title + '</title><style>',
    'body{font:14px/1.6 "Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums;color:#172c3a;max-width:1100px;margin:auto;padding:24px}',
    'h1{border-top:4px solid #206483;padding-top:16px}h2{font-size:17px;margin:24px 0 8px;break-after:avoid}p{color:#455f72}',
    'table{width:100%;border-collapse:collapse;font-size:13px;text-align:left}th,td{border-bottom:1px solid #cbd5dd;padding:8px;overflow-wrap:anywhere}',
    'th{background:#eef3f6}tr{break-inside:avoid}@media print{@page{size:A4 landscape;margin:12mm}body{padding:0}th,td{padding:4px}}',
    '</style><body><h1>' + title + '</h1>',
    '<p>' + escape(site) + '　' + scope + '　' + status + '　生成于 ' + siteDateTime(Date.now(), true) + '（北京时间）</p>',
    '<p>核算边界为本站登记的排放源。活动量乘填报时的因子，除以 1,000 折算为 tCO₂e。合计含未结月和单日填报，缺报不补零。仅供内部分析。</p>',
    '<h2>一、排放与年度预算</h2>',
    table(['已填报量（tCO₂e）', '年度预算（tCO₂e）', '使用率', '核查截止月', '已通过排放源'],
      [[displayTonnes(total), budget ?? null, budget ? carbonNumber(total / budget * 100) + '%' : null,
        elapsed.at(-1), sources.filter(s => s.state === '已通过').length + ' / ' + sources.length]]),
    table(['排放源', '已填报量', '已结束月份排放', '缺报或单日月份', '当前核查状态'], sources.map(s => [
      s.source.name, displayTonnes(s.tonnes), displayTonnes(s.closedTonnes), s.gaps.map(g => g.period).join('、') || '—', s.state])),
    '<h2>二、核查与整改记录</h2>',
    table(['排放源', '截止月', '核查时排放量', '核查时间', '核查人', '结论', '证据索引', '核查意见'], sources.flatMap(s => s.history.map(h =>
      [s.source.name, h.through, displayTonnes(h.tonnes), siteDateTime(h.time, true), h.reviewer, h.approved ? '通过' : '退回整改', h.evidence, h.note]))),
    '<h2>三、减碳项目与考核</h2>',
    '<p>用上年同期活动量乘本期因子得到基线。减排估算不抵扣本站排放。按完成率加权，单项得分在 0 与项目权重之间。' +
      (assessment.final ? '年度得分' : '预估得分') + ' ' + (assessment.score === null ? '—' : carbonNumber(assessment.score)) + ' / 100</p>',
    table(['项目', '排放源', '责任人', '权重', '目标', '同期基线', '本期排放', '减排估算', '得分', '可比性问题'], assessment.projects.map(p =>
      [p.project.name, p.source.source.name, p.project.owner, p.project.weight + '%', p.project.target, displayTonnes(p.baseline),
        displayTonnes(p.actual), displayTonnes(p.reduction), p.points === null ? null : carbonNumber(p.points),
        p.missing.map(c => c.period + c.issue).join('、') || '—'])),
    '<h2>四、项目基线依据</h2>',
    table(['项目', '月份', '上年同期活动量', '上年活动出处', '本期因子（kgCO₂e/单位）', '基线（tCO₂e）', '本期排放（tCO₂e）', '可比性问题'],
      assessment.projects.flatMap(p => p.comparisons.map(c => [
        p.project.name, c.period, c.previous ? c.previous.quantity + ' ' + c.previous.factor.unit : null,
        c.previous?.reference, c.row?.factor.kgPerUnit, displayTonnes(c.baseline), displayTonnes(c.actual), c.issue || '—',
      ]))),
    '<h2>五、活动量和因子依据</h2>',
    table(['月份', '排放源', '类型', '活动量', '采集方式', '活动出处', '因子 / 年份', 'kgCO₂e/单位', '因子出处', 'tCO₂e'],
      rows.map(r => [r.month, r.sourceName, emissionKinds[r.kind], r.quantity + ' ' + r.factor.unit, activityMethods[r.method], r.reference,
        r.factor.name + ' / ' + r.factor.year, carbonRate(r.factor.kgPerUnit), r.factor.reference, displayTonnes(carbonTonnes(activityCarbon(r)))])),
    '</body></html>',
  ].join('')
  const url = URL.createObjectURL(new Blob([report], { type: 'text/html;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = title + (demo ? '-本机测算' : '-临时') + '.html'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
