import type { InjectionKey, Ref } from 'vue'
import type { AlarmLevel } from './useMonitoringFeed'

export const popupDurations = ['auto', '5', '10', '15', '30', 'manual'] as const
export const popupPositions = ['auto', 'top', 'bottom'] as const
export type PopupDuration = typeof popupDurations[number]
export type PopupPosition = typeof popupPositions[number]
export type PopupDisplay = { duration: PopupDuration; position: PopupPosition }

export type PopupPreferences = {
  enabled: boolean
  soundEnabled: boolean
  levels: AlarmLevel[]
  includeRecovery: boolean
  volume: number
} & PopupDisplay

export const popupSettingsKey: InjectionKey<{
  preferences: Ref<PopupPreferences>
  previewPopup: (level: AlarmLevel, display: PopupDisplay) => void
  previewSound: (volume: number) => Promise<boolean>
}> = Symbol('popup-settings')

const storageKey = 'huineng.popup-preferences.v1'
const defaults: PopupPreferences = { enabled: true, soundEnabled: false, levels: [1, 2, 3], includeRecovery: true,
  volume: 100, duration: 'auto', position: 'auto' }

export function popupDurationMs(duration: PopupDuration, extended: boolean) {
  return duration === 'manual' ? Infinity : duration === 'auto' ? (extended ? 15_000 : 10_000) : Number(duration) * 1000
}

export function readPopupPreferences(): PopupPreferences {
  try {
    const value = JSON.parse(window.localStorage.getItem(storageKey) ?? 'null')
    if (value && Array.isArray(value.levels)) {
      return {
        enabled: value.enabled !== false,
        soundEnabled: value.soundEnabled === true,
        levels: [...new Set<AlarmLevel>(value.levels.filter((level: unknown) => level === 1 || level === 2 || level === 3))],
        includeRecovery: value.includeRecovery !== false,
        duration: popupDurations.includes(value.duration) ? value.duration : defaults.duration,
        position: popupPositions.includes(value.position) ? value.position : defaults.position,
        volume: Number.isInteger(value.volume) && value.volume >= 0 && value.volume <= 100 ? value.volume : defaults.volume,
      }
    }
  } catch { /* Browser storage is optional for the current session. */ }
  return { ...defaults, levels: [...defaults.levels] }
}

export function writePopupPreferences(preferences: PopupPreferences) {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(preferences))
    return true
  } catch {
    return false
  }
}
