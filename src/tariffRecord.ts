import { tariffKinds, validateTariffPlan, type TariffPlan } from './energyCalendar'
import { bookError, levels, type ComparisonBook, type RateBand, type RateRule } from './tariffComparison'

export type TariffRecord = { plan: TariffPlan | null; book: ComparisonBook | null }

// The same record feeds both the cost comparison and the storage calculator.
// Never turn a malformed half of a record into an empty setting on the next save.
function fields(value: unknown, names: readonly string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== names.length || !names.every(k => Object.hasOwn(value, k))) {
    throw Error('电价记录格式无效')
  }
}

function bands(items: RateBand[]) {
  if (items.length > 96) throw Error('每条规则最多 96 个时段')
  for (const band of items) fields(band, ['start','end','kind'])
}

function checkRates(rates: Record<string, number>) {
  if (Object.values(rates).some(rate => rate > 10000)) throw Error('单价上限为 10000 元/kWh')
}

function cleanRule(rule: RateRule) {
  fields(rule, ['name','scope','from','to','flat','rates','bands'])
  fields(rule.rates, levels)
  checkRates(rule.rates)
  bands(rule.bands)
  return { ...rule, from: rule.scope === 'base' ? '' : rule.from, to: rule.scope === 'range' ? rule.to : '' }
}

function cleanRules(rules: RateRule[]) {
  const names = new Set<string>()
  return rules.map(rule => {
    const name = rule.name.normalize('NFKC').trim()
    if (!name || name.length > 24) throw Error('请输入 1 至 24 字的规则名。')
    if (names.has(name)) throw Error('规则名称重复，请检查全角、半角字符。')
    names.add(name)
    return cleanRule(rule)
  })
}

export function decodeTariffRecord(raw: unknown): TariffRecord {
  fields(raw, ['plan','book'])
  const { plan, book } = raw as TariffRecord
  if (plan !== null) {
    fields(plan, ['rates','bands'])
    fields(plan.rates, tariffKinds)
    const problem = validateTariffPlan(plan).error
    if (problem) throw Error(problem)
    checkRates(plan.rates)
    bands(plan.bands)
  }
  if (book !== null) {
    fields(book, ['current','alternative'])
    if (book.current?.length > 100 || book.alternative?.length > 100) throw Error('每套方案最多 100 条规则')
    const problem = bookError(book)
    if (problem) throw Error(problem)
    return { plan, book: { current:cleanRules(book.current), alternative:cleanRules(book.alternative) } }
  }
  return { plan, book }
}
