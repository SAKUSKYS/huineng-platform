import assert from 'node:assert/strict'

export function selectField(scope, label) {
  const original = scope.getByLabel(label, { exact: true }).and(scope.locator('select'))
  const enhanced = scope.getByRole('combobox', { name: label, exact: true })
    .and(scope.locator('button[data-search-select-trigger]')).locator('xpath=preceding-sibling::select[1]')
  return original.or(enhanced)
}

export async function chooseField(scope, label, choice) {
  const select = selectField(scope, label)
  const requested = typeof choice === 'string' ? { value: choice } : choice
  const optionNamed = name => select.getByRole('option', { name, exact: true, includeHidden: true })
  const optionLocator = requested.index !== undefined ? select.locator('option').nth(requested.index)
    : requested.label !== undefined ? optionNamed(requested.label)
      : select.locator(`option[value=${JSON.stringify(requested.value)}]`).or(optionNamed(requested.value).and(select.locator('option:not([value])')))
  await optionLocator.first().waitFor({ state: 'attached' })
  const option = await select.evaluate((element, choice) => {
    const requested = typeof choice === 'string' ? { value: choice } : choice
    const entries = Array.from(element.options)
    const match = requested.index === undefined
      ? entries.find(option => requested.value !== undefined ? option.value === requested.value : option.label === requested.label)
      : entries[requested.index]
    return {
      found: Boolean(match), text: match?.label, value: match?.value,
      enhanced: element.nextElementSibling?.matches('button[data-search-select-trigger]'),
    }
  }, choice)
  assert.ok(option.found, `${label} 缺少选项 ${JSON.stringify(choice)}`)
  if (!option.enhanced) return select.selectOption(choice)

  const trigger = select.locator('xpath=following-sibling::button[1]')
  await trigger.click()
  const listId = await trigger.getAttribute('aria-controls')
  assert.ok(listId, `${label} 应打开与字段关联的选项列表`)
  const list = trigger.locator('xpath=ancestor::html[1]').locator(`[id=${JSON.stringify(listId)}]`)
  await list.getByRole('option', { name: option.text, exact: true }).click()
  assert.equal(await select.inputValue(), option.value)
}
