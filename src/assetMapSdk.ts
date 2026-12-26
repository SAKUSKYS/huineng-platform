export type MapPoint = [longitude: number, latitude: number]
export type AMapLngLat = { getLng(): number; getLat(): number }

export type AMapMarker = {
  setPosition(point: MapPoint): void
  setContent(content: HTMLElement): void
  setzIndex(index: number): void
}

export type AMapInstance = {
  add(overlay: AMapMarker | AMapMarker[]): void
  remove(overlay: AMapMarker | AMapMarker[]): void
  setFitView(overlays: AMapMarker[], immediately: boolean, padding: number[], maxZoom: number): void
  setZoomAndCenter(zoom: number, point: MapPoint, immediately?: boolean): void
  zoomIn(): void
  zoomOut(): void
  destroy(): void
  on(type: 'click', listener: (event: { lnglat: AMapLngLat }) => void): void
  on(type: 'complete' | 'error', listener: () => void): void
}

export type AMapSdk = {
  Map: new (container: HTMLDivElement, options: {
    viewMode: '2D'; zoom: number; center: MapPoint; resizeEnable: boolean; scrollWheel: boolean
  }) => AMapInstance
  Marker: new (options: {
    position: MapPoint; content: HTMLElement; anchor: 'bottom-center'; bubble: boolean; zIndex: number
  }) => AMapMarker
  convertFrom(
    positions: MapPoint[], coordinateType: 'gps',
    callback: (status: string, result?: { info?: string; locations?: AMapLngLat[] }) => void,
  ): void
}

type MapGlobals = Window & {
  AMap?: AMapSdk
  _AMapSecurityConfig?: { serviceHost: string }
  [key: `__huinengAMapReady${number}`]: (() => void) | undefined
}

const globals = window as unknown as MapGlobals
let pending: Promise<AMapSdk> | undefined
let loaded: AMapSdk | undefined
let nextCallbackId = 0

export async function fetchMapConfig(signal: AbortSignal) {
  const response = await fetch('/api/map-config', { credentials: 'same-origin', signal, cache: 'no-store' })
  if (!response.ok) throw new Error('无法读取高德地图配置。')
  const config = await response.json() as { key?: unknown; serviceHost?: unknown }
  if (typeof config.key !== 'string' || !config.key.trim() || typeof config.serviceHost !== 'string' || !config.serviceHost.trim()) return
  const host = new URL(config.serviceHost, location.origin)
  if (host.origin !== location.origin || host.pathname !== '/api/_AMapService' || host.search || host.hash || host.username || host.password) {
    throw new Error('高德地图代理地址配置无效。')
  }
  return { key: config.key.trim(), serviceHost: host.href }
}

export function loadAMap(config: { key: string; serviceHost: string }): Promise<AMapSdk> {
  if (loaded) return Promise.resolve(loaded)
  if (pending) return pending
  pending = new Promise<AMapSdk>((resolve, reject) => {
    const callback = `__huinengAMapReady${++nextCallbackId}` as const
    const script = document.createElement('script')
    const source = new URL('https://webapi.amap.com/maps')
    source.search = new URLSearchParams({ v: '2.0', key: config.key, callback }).toString()
    script.async = true
    script.src = source.href
    script.referrerPolicy = 'origin'
    globals._AMapSecurityConfig = { serviceHost: config.serviceHost }

    const timeout = window.setTimeout(fail, 12_000)
    function cleanup() {
      window.clearTimeout(timeout)
      delete globals[callback]
      script.onerror = null
    }
    function fail() {
      cleanup()
      script.remove()
      reject(new Error('无法加载高德地图。'))
    }
    globals[callback] = () => {
      const sdk = globals.AMap
      if (!sdk?.Map || !sdk.Marker || typeof sdk.convertFrom !== 'function') { fail(); return }
      cleanup()
      loaded = sdk
      resolve(sdk)
    }
    script.onerror = fail
    document.head.append(script)
  }).finally(() => { pending = undefined })
  return pending
}

export function validPoint(longitude: unknown, latitude: unknown): MapPoint | undefined {
  if (typeof longitude === 'number' && Number.isFinite(longitude) && Math.abs(longitude) <= 180 &&
      typeof latitude === 'number' && Number.isFinite(latitude) && Math.abs(latitude) <= 90) return [longitude, latitude]
}

export function displayCoordinates(sdk: AMapSdk, points: MapPoint[]): Promise<Array<MapPoint | undefined>> {
  return new Promise(resolve => {
    const noResults = () => points.map(() => undefined)
    const timeout = window.setTimeout(() => resolve(noResults()), 8000)
    try {
      sdk.convertFrom(points, 'gps', (status, result) => {
        window.clearTimeout(timeout)
        const locations = result?.locations
        if (status !== 'complete' || result?.info !== 'ok' || locations?.length !== points.length) {
          resolve(noResults())
          return
        }
        resolve(locations.map(location => validPoint(location?.getLng?.(), location?.getLat?.())))
      })
    } catch {
      window.clearTimeout(timeout)
      resolve(noResults())
    }
  })
}
