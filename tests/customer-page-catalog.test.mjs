import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import catalog from '../provider/site/customer-page-catalog.json' with { type: 'json' }

test('the 3D dashboard is the single home entry and the chart overview leads monitoring', () => {
  const home = catalog.pages.filter(page => page.group === 'home' && !page.legacy)
  assert.deepEqual(home.map(page => page.id), ['twin'])
  assert.equal(home[0].displayName, '三维看板')
  const monitor = catalog.pages.filter(page => page.group === 'monitor' && !page.legacy)
  assert.deepEqual(monitor.slice(0, 4).map(page => page.id), ['overview', 'live', 'points', 'my-dashboard'])
  assert.equal(monitor[0].displayName, '运行总览')
  assert.ok(catalog.templates.find(template => template.id === 'distribution').routeIds.includes('twin'))
})

test('customer menu, detail routes, and industry templates use the shared catalogue', () => {
  const source = readFileSync(new URL('../src/navigation.ts', import.meta.url), 'utf8')
  const declaration = source.match(/const routes = \[([\s\S]*?)\] as const/)
  assert.ok(declaration)
  const routes = [...declaration[1].matchAll(/'([^']+)'/g)].map(match => match[1])
  const pageIds = catalog.pages.map(page => page.id)
  const aliases = catalog.pages.flatMap(page => page.related ?? [])
  const groupIds = new Set(catalog.groups.map(group => group.id))
  assert.equal(catalog.schemaVersion, 1)
  assert.equal(new Set([...pageIds, ...aliases]).size, pageIds.length + aliases.length)
  assert.deepEqual([...pageIds, ...aliases, 'settings'].sort(), routes.sort())
  assert.deepEqual(catalog.pages.filter(page => page.legacy).map(page => page.id), ['notifications', 'account'])
  assert.equal(groupIds.size, catalog.groups.length)
  assert.ok(catalog.pages.every(page => groupIds.has(page.group) && page.displayName))
  const templateIds = new Set(catalog.templates.map(template => template.id))
  assert.equal(templateIds.size, catalog.templates.length)
  for (const template of catalog.templates) {
    if (template.id === 'complete') assert.equal(template.routeIds, null)
    else {
      assert.equal(new Set(template.routeIds).size, template.routeIds.length)
      assert.ok(template.routeIds.every(id => catalog.pages.some(page => page.id === id && !page.legacy)))
    }
  }
})
