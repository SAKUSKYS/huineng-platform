import { computed, ref } from 'vue'
import { readNavPreference, saveNavPreference } from './navigation'

export type ScreenTheme = 'electric' | 'classic'

const key = 'huineng.screen-theme.v1'
const readTheme = (): ScreenTheme => readNavPreference(key) === 'classic' ? 'classic' : 'electric'
const current = ref(readTheme())

// Read the latest value after a cross-tab change without writing it back.
window.addEventListener('storage', event => {
  if (event.key === key || event.key === null) current.value = readTheme()
})

export function useScreenTheme() {
  return computed<ScreenTheme>({
    get: () => current.value,
    set(theme) {
      current.value = theme
      saveNavPreference(key, theme)
    },
  })
}
