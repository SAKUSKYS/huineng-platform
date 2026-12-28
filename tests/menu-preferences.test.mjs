import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

const visibilityKey = 'huineng.menu-visibility.v1.demo'
const layoutKey = 'huineng.menu-layout.v1.demo'

test('menu layouts follow the active project and account', async t => {
  const vite = await createServer({ configFile: false, appType: 'custom', logLevel: 'silent',
    optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, ws: false, watch: null } })
  t.after(async () => {
    delete globalThis.window
    await vite.close()
  })
  const store = new Map([[visibilityKey, '["history","settings","unknown"]']])
  const listeners = []
  const sync = key => listeners.forEach(listener => listener({ key }))
  globalThis.window = {
    location: { hash: '#/', origin: 'https://example.invalid' },
    addEventListener(type, listener) { if (type === 'storage') listeners.push(listener) },
    localStorage: {
      getItem: key => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, value),
      removeItem: key => store.delete(key),
    },
  }
  const load = name => vite.ssrLoadModule('/src/' + name + '.ts')
  const { session } = await load('session')
  session.value = { mode: 'demo' }
  const { hiddenMenuRoutes, menuLayout, defaultMenuLayout, saveMenuSettings } = await load('menuPreferences')
  const { startupOptions, defaultStart } = await load('startupPreference')
  const defaults = defaultMenuLayout()
  assert.deepEqual([...hiddenMenuRoutes.value], ['history'])
  assert.deepEqual(menuLayout.value, defaults)

  const partial = {
    groupOrder: ['unknown', 'renewable', 'renewable'],
    pageOrder: { renewable: ['storage', 'storage', 'unknown', 'history', 'project-hub'] },
    groupNames: { renewable: '  光储  监控 ', monitor: ' ', unknown: '新分组' },
    pageNames: { storage: '储能站', 'project-hub': '总览🌞'.repeat(6), settings: '设置页', history: 123 },
  }
  store.set(layoutKey, JSON.stringify(partial))
  sync(layoutKey)
  assert.deepEqual(menuLayout.value.groupOrder, ['renewable', ...defaults.groupOrder.filter(id => id !== 'renewable')])
  assert.deepEqual(menuLayout.value.pageOrder.renewable,
    ['storage', ...defaults.pageOrder.renewable.filter(id => id !== 'storage')])
  assert.deepEqual(menuLayout.value.groupNames, { renewable: '光储 监控' })
  assert.deepEqual(menuLayout.value.pageNames, { storage: '储能站', 'project-hub': '总览🌞'.repeat(5) + '总' })
  assert.equal(defaultStart.value.label, menuLayout.value.pageNames['project-hub'])
  assert.equal(startupOptions.value[1].label, '光储 监控')
  assert.equal(saveMenuSettings(new Set(['project-hub', 'settings']), menuLayout.value), true)
  assert.equal(defaultStart.value.route, 'storage')
  assert.equal(defaultStart.value.label, '储能站')
  assert.deepEqual(JSON.parse(store.get(visibilityKey)), ['project-hub'])
  assert.deepEqual(JSON.parse(store.get(layoutKey)), menuLayout.value)

  session.value = { mode: 'authenticated', user: { id: 'demo', permissions: ['devices.view'] } }
  assert.deepEqual(menuLayout.value, defaults)
  assert.equal(hiddenMenuRoutes.value.size, 0)
  assert.equal(saveMenuSettings(new Set(), partial), true)
  assert.equal(startupOptions.value.some(group => group.id === 'renewable'), false)
  assert.equal(startupOptions.value.some(group => group.id === 'home'), false)
  assert.deepEqual(JSON.parse(store.get(visibilityKey)), ['project-hub'])
  session.value = { mode: 'demo' }
  assert.equal(defaultStart.value.label, '储能站')

  assert.equal(saveMenuSettings(new Set(), defaultMenuLayout()), true)
  assert.equal(store.has(visibilityKey) || store.has(layoutKey), false)
  store.set(layoutKey, '{bad')
  sync(layoutKey)
  assert.deepEqual(menuLayout.value, defaults)
  window.localStorage.setItem = () => { throw new Error('quota') }
  assert.equal(saveMenuSettings(new Set(['project-hub']), partial), false)
  assert.equal(defaultStart.value.label, '储能站')
  store.clear()
  sync(null)
  assert.deepEqual(menuLayout.value, defaults)
  assert.equal(defaultStart.value.route, 'project-hub')
})
