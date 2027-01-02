(() => {
  const key = 'huineng.appearance.v1'
  const defaults = {
    mode: 'dark', accent: 'blue', shape: 'electric-v1', motion: 'system',
    glassFrost: 'balanced', glassOpacity: 'balanced',
    glassV2Frost: 'balanced', glassV2Opacity: 'balanced', glassV2Background: 'wind',
    glassV3Frost: 'balanced', glassV3Opacity: 'balanced', glassV3Background: 'wind', glassV3Corners: 'round',
  }
  const modes = ['light', 'dark', 'system']
  const accents = ['blue', 'teal', 'emerald', 'purple', 'amber', 'rose']
  const fixedPalettes = ['electric-v1', 'electric-v2', 'clarity']
  const shapes = ['square', 'round', 'flat', 'glass', 'glass-v2', 'glass-v3', 'industrial', ...fixedPalettes]
  const glassFrost = ['low', 'balanced', 'high']
  const glassOpacity = ['clear', 'balanced', 'solid']
  const glassBackgrounds = ['wind', 'plain', 'local']
  const system = window.matchMedia('(prefers-color-scheme: dark)')
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  const root = document.documentElement
  // Preview links change the rendered document only. Keep the stored shape,
  // accent and wallpaper intact for other tabs and ordinary visits.
  const previewInUrl = () => new URLSearchParams(window.location.search).get('ui') === 'industrial'
  let industrialPreview = previewInUrl()
  let preference = readStored()

  function validate(value) {
    return {
      mode: modes.includes(value?.mode) ? value.mode : defaults.mode,
      accent: accents.includes(value?.accent) ? value.accent : defaults.accent,
      shape: shapes.includes(value?.shape) ? value.shape : defaults.shape,
      motion: value?.motion === 'reduce' ? 'reduce' : defaults.motion,
      glassFrost: glassFrost.includes(value?.glassFrost) ? value.glassFrost : defaults.glassFrost,
      glassOpacity: glassOpacity.includes(value?.glassOpacity) ? value.glassOpacity : defaults.glassOpacity,
      glassV2Frost: glassFrost.includes(value?.glassV2Frost) ? value.glassV2Frost : defaults.glassV2Frost,
      glassV2Opacity: glassOpacity.includes(value?.glassV2Opacity) ? value.glassV2Opacity : defaults.glassV2Opacity,
      glassV2Background: glassBackgrounds.includes(value?.glassV2Background) ? value.glassV2Background : defaults.glassV2Background,
      glassV3Frost: glassFrost.includes(value?.glassV3Frost) ? value.glassV3Frost : defaults.glassV3Frost,
      glassV3Opacity: glassOpacity.includes(value?.glassV3Opacity) ? value.glassV3Opacity : defaults.glassV3Opacity,
      glassV3Background: glassBackgrounds.includes(value?.glassV3Background) ? value.glassV3Background : defaults.glassV3Background,
      glassV3Corners: value?.glassV3Corners === 'square' ? 'square' : defaults.glassV3Corners,
    }
  }

  function readStored() {
    try {
      const saved = JSON.parse(localStorage.getItem(key))
      // Before the shape selector, a saved mode and accent described the square theme.
      if (saved?.shape === undefined && modes.includes(saved?.mode) && accents.includes(saved?.accent)) {
        return validate({ ...saved, shape: 'square' })
      }
      return validate(saved)
    } catch {
      return { ...defaults }
    }
  }

  function apply() {
    const dark = preference.mode === 'dark' || (preference.mode === 'system' && system.matches)
    const industrial = industrialPreview || preference.shape === 'industrial'
    const glassV3 = !industrial && preference.shape === 'glass-v3'
    if (industrial) root.dataset.ui = 'industrial'
    else root.removeAttribute('data-ui')
    root.dataset.theme = dark ? 'dark' : 'light'
    root.dataset.accent = industrial || fixedPalettes.includes(preference.shape) ? 'blue' : preference.accent
    root.dataset.shape = industrial ? 'square' : preference.shape
    root.dataset.glassFrost = preference.glassFrost
    root.dataset.glassOpacity = preference.glassOpacity
    root.dataset.glassV2Frost = glassV3 ? preference.glassV3Frost : preference.glassV2Frost
    root.dataset.glassV2Opacity = glassV3 ? preference.glassV3Opacity : preference.glassV2Opacity
    root.dataset.glassV2Background = glassV3 ? preference.glassV3Background : preference.glassV2Background
    if (glassV3) root.dataset.glassV3Corners = preference.glassV3Corners
    else root.removeAttribute('data-glass-v3-corners')
    root.dataset.motion = preference.motion === 'reduce' || reducedMotion.matches ? 'reduce' : 'full'
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta) {
      const surfaces = {
        'glass': ['#0f1c2b', '#e0eaf1'], 'glass-v2': ['#181d26', '#e9edf2'], 'glass-v3': ['#181d26', '#e9edf2'],
        'flat': ['#111820', '#edf1f5'], 'square': ['#101216', '#f3f5f7'], 'round': ['#101216', '#f3f5f7'],
        'electric-v1': ['#071b35', '#e8f2ff'],
        'electric-v2': ['#06172a', '#eaf3fc'],
        'clarity': ['#111624', '#f1f4fa'],
      }
      meta.content = industrial ? '#0b2034' : surfaces[preference.shape][dark ? 0 : 1]
    }
    window.dispatchEvent(new Event('huineng-appearance'))
  }

  window.huinengAppearance = {
    read: () => ({ ...preference }),
    isIndustrialPreview: () => industrialPreview,
    applyIndustrial() {
      if (industrialPreview) {
        const url = new URL(window.location.href)
        url.searchParams.delete('ui')
        window.history.replaceState(window.history.state, '', url.href)
        industrialPreview = false
        // Save only the shape, discarding any temporary preview edits.
        preference = readStored()
      }
      return window.huinengAppearance.write({ shape: 'industrial' })
    },
    write(changes) {
      preference = validate({ ...preference, ...changes })
      let saved = false
      if (!industrialPreview) {
        try { localStorage.setItem(key, JSON.stringify(preference)); saved = true } catch { /* Apply in this tab. */ }
      }
      apply()
      return saved
    },
    reset() {
      preference = { ...defaults }
      let saved = false
      if (!industrialPreview) {
        try { localStorage.removeItem(key); saved = true } catch { /* Apply in this tab. */ }
      }
      apply()
      return saved
    },
  }
  system.addEventListener('change', () => {
    if (preference.mode === 'system') apply()
  })
  reducedMotion.addEventListener('change', apply)
  window.addEventListener('popstate', () => {
    const preview = previewInUrl()
    if (preview === industrialPreview) return
    industrialPreview = preview
    preference = readStored()
    apply()
  })
  window.addEventListener('storage', event => {
    if (event.key !== null && event.key !== key) return
    preference = readStored()
    apply()
  })
  apply()
})()
