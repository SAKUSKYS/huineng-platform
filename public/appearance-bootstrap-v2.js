(() => {
  const key = 'huineng.appearance.v1'
  const defaults = { mode: 'dark', accent: 'blue', shape: 'flat', motion: 'system' }
  const modes = ['light', 'dark', 'system']
  const accents = ['blue', 'teal', 'emerald', 'purple', 'amber', 'rose']
  const shapes = ['square', 'round', 'flat']
  const system = window.matchMedia('(prefers-color-scheme: dark)')
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  const root = document.documentElement
  let preference = readStored()

  function validate(value) {
    return {
      mode: modes.includes(value?.mode) ? value.mode : defaults.mode,
      accent: accents.includes(value?.accent) ? value.accent : defaults.accent,
      shape: shapes.includes(value?.shape) ? value.shape : value && typeof value === 'object' ? 'square' : defaults.shape,
      motion: value?.motion === 'reduce' ? 'reduce' : defaults.motion,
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
    root.dataset.motion = preference.motion === 'reduce' || reducedMotion.matches ? 'reduce' : 'full'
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
      let saved = false
      try { localStorage.setItem(key, JSON.stringify(preference)); saved = true } catch { /* Apply in this tab. */ }
      apply()
      return saved
    },
    reset() {
      preference = { ...defaults }
      let saved = false
      try { localStorage.removeItem(key); saved = true } catch { /* Apply in this tab. */ }
      apply()
      return saved
    },
  }
  system.addEventListener('change', () => {
    if (preference.mode === 'system') apply()
  })
  reducedMotion.addEventListener('change', apply)
  window.addEventListener('storage', event => {
    if (event.key !== null && event.key !== key) return
    preference = readStored()
    apply()
  })
  apply()
})()
