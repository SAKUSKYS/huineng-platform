export const palettes = [
  { value: 'blue', label: '经典蓝', swatch: '#2266ae' },
  { value: 'teal', label: '青碧', swatch: '#087a70' },
  { value: 'emerald', label: '翠绿', swatch: '#2f7740' },
  { value: 'purple', label: '紫罗兰', swatch: '#774dbc' },
  { value: 'amber', label: '琥珀', swatch: '#925716' },
  { value: 'rose', label: '玫瑰', swatch: '#ab4261' },
] as const

export type Appearance = {
  mode: 'light' | 'dark' | 'system'
  accent: typeof palettes[number]['value']
  shape: 'square' | 'round' | 'flat' | 'industrial' | 'electric-v1' | 'electric-v2' | 'clarity' | 'glass' | GlassWallpaperShape
  motion: 'system' | 'reduce'
  glassFrost: 'low' | 'balanced' | 'high'
  glassOpacity: 'clear' | 'balanced' | 'solid'
  glassV2Frost: Appearance['glassFrost']
  glassV2Opacity: Appearance['glassOpacity']
  glassV2Background: 'wind' | 'plain' | 'local'
  glassV3Frost: Appearance['glassFrost']
  glassV3Opacity: Appearance['glassOpacity']
  glassV3Background: Appearance['glassV2Background']
  glassV3Corners: 'round' | 'square'
}

export type GlassWallpaperShape = 'glass-v2' | 'glass-v3'

declare global {
  interface Window {
    huinengAppearance: {
      read(): Appearance
      isIndustrialPreview(): boolean
      applyIndustrial(): boolean
      write(changes: Partial<Appearance>): boolean
      reset(): boolean
    }
  }
}

export const appearance = window.huinengAppearance
