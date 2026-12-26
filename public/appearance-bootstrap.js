(() => {
  const key = 'huineng.appearance.v1'
  const defaults = { mode: 'dark', accent: 'blue', shape: 'flat' }
  const modes = ['light', 'dark', 'system']
  const accents = ['blue', 'teal', 'emerald', 'purple', 'amber', 'rose']
  const shapes = ['square', 'round', 'flat']
  const system = window.matchMedia('(prefers-color-scheme: dark)')
  const root = document.documentElement
  let preference = readStored()

  function validate(value) {
    return {
      mode: modes.includes(value?.mode) ? value.mode : defaults.mode,
      accent: accents.includes(value?.accent) ? value.accent : defaults.accent,
      shape: shapes.includes(value?.shape) ? value.shape : value && typeof value === 'object' ? 'square' : defaults.shape,
    }
  }

  function readStored() {
    try {
      return validate(JSON.parse(localStorage.getItem(key)))
    } catch {
      return { ...defaults }
    }
  }

  function apply() {
    const dark = preference.mode === 'dark' || (preference.mode === 'system' && system.matches)
    root.dataset.theme = dark ? 'dark' : 'light'
    root.dataset.accent = preference.accent
    root.dataset.shape = preference.shape
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta) meta.content = preference.shape === 'flat'
      ? (dark ? '#111820' : '#edf1f5')
      : (dark ? '#101216' : '#f3f5f7')
    window.dispatchEvent(new Event('huineng-appearance'))
  }

  window.huinengAppearance = {
    read: () => ({ ...preference }),
    write(changes) {
      preference = validate({ ...preference, ...changes })
      try { localStorage.setItem(key, JSON.stringify(preference)) } catch { /* Apply in this tab. */ }
      apply()
    },
    reset() {
      preference = { ...defaults }
      try { localStorage.removeItem(key) } catch { /* Apply in this tab. */ }
      apply()
    },
  }
  system.addEventListener('change', () => {
    if (preference.mode === 'system') apply()
  })
  window.addEventListener('storage', event => {
    if (event.key !== null && event.key !== key) return
    preference = readStored()
    apply()
  })
  apply()
})()
