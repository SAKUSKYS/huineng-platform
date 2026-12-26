(() => {
  const key = 'huineng.appearance.v1'
  const defaults = {
    mode: 'dark', accent: 'blue', shape: 'flat', motion: 'system',
    glassFrost: 'balanced', glassOpacity: 'balanced', glassV2Frost: 'balanced', glassV2Opacity: 'balanced', glassV2Background: 'wind',
  }
  const modes = ['light', 'dark', 'system']
  const accents = ['blue', 'teal', 'emerald', 'purple', 'amber', 'rose']
  const shapes = ['square', 'round', 'flat', 'glass', 'glass-v2']
  const glassFrost = ['low', 'balanced', 'high']
  const glassOpacity = ['clear', 'balanced', 'solid']
  const glassV2Backgrounds = ['wind', 'plain', 'local']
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
      glassFrost: glassFrost.includes(value?.glassFrost) ? value.glassFrost : defaults.glassFrost,
      glassOpacity: glassOpacity.includes(value?.glassOpacity) ? value.glassOpacity : defaults.glassOpacity,
      glassV2Frost: glassFrost.includes(value?.glassV2Frost) ? value.glassV2Frost : defaults.glassV2Frost,
      glassV2Opacity: glassOpacity.includes(value?.glassV2Opacity) ? value.glassV2Opacity : defaults.glassV2Opacity,
      glassV2Background: glassV2Backgrounds.includes(value?.glassV2Background) ? value.glassV2Background : defaults.glassV2Background,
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
    root.dataset.glassFrost = preference.glassFrost
    root.dataset.glassOpacity = preference.glassOpacity
    root.dataset.glassV2Frost = preference.glassV2Frost
    root.dataset.glassV2Opacity = preference.glassV2Opacity
    root.dataset.glassV2Background = preference.glassV2Background
    root.dataset.motion = preference.motion === 'reduce' || reducedMotion.matches ? 'reduce' : 'full'
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta) {
      const surfaces = {
        'glass': ['#0f1c2b', '#e0eaf1'], 'glass-v2': ['#181d26', '#e9edf2'],
        'flat': ['#111820', '#edf1f5'], 'square': ['#101216', '#f3f5f7'], 'round': ['#101216', '#f3f5f7'],
      }
      meta.content = surfaces[preference.shape][dark ? 0 : 1]
    }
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
