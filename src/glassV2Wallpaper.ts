import { reactive } from 'vue'
import type { GlassWallpaperShape } from './appearance'

const databaseName = 'huineng.appearance.media.v1'
const storeName = 'wallpapers'
const maxFileSize = 12 * 1024 * 1024
const maxSavedSize = 2 * 1024 * 1024
const maxPixelCount = 24_000_000
const maxImageSide = 8192
const malformedImage = '无法读取这张图片。请选择有效的 JPG、PNG 或 WebP 图片。'
const storageUnavailable = '浏览器无法使用本机图片存储。'
const root = document.documentElement

function matches(bytes: Uint8Array, offset: number, tag: string) {
  return [...tag].every((value, index) => bytes[offset + index] === value.charCodeAt(0))
}

function jpegSize(bytes: Uint8Array, view: DataView) {
  let index = 2
  while (index + 4 <= view.byteLength) {
    if (bytes[index++] !== 0xff) return
    while (bytes[index] === 0xff) index++
    const marker = bytes[index++]
    if (marker === 0xd9 || marker === 0xda || index + 2 > view.byteLength) return
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    const length = view.getUint16(index)
    if (length < 2 || index + length > view.byteLength) return
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && length >= 8) {
      return { width: view.getUint16(index + 5), height: view.getUint16(index + 3) }
    }
    index += length
  }
}

function webpSize(bytes: Uint8Array, view: DataView) {
  if (view.byteLength < 25 || view.getUint32(4, true) + 8 > view.byteLength || !matches(bytes, 8, 'WEBP')) return
  if (matches(bytes, 12, 'VP8X') && view.byteLength >= 30) {
    const width = bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)
    const height = bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)
    return { width: width + 1, height: height + 1 }
  }
  if (matches(bytes, 12, 'VP8L') && bytes[20] === 0x2f) {
    const dimensions = view.getUint32(21, true)
    return { width: (dimensions & 0x3fff) + 1, height: ((dimensions >>> 14) & 0x3fff) + 1 }
  }
  if (matches(bytes, 12, 'VP8 ') && view.byteLength >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
    return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff }
  }
}

async function readImageSize(blob: Blob) {
  const buffer = await blob.arrayBuffer()
  const bytes = new Uint8Array(buffer)
  const view = new DataView(buffer)
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return jpegSize(bytes, view)
  if (view.byteLength >= 24 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a &&
    view.getUint32(8) === 13 && matches(bytes, 12, 'IHDR')) return { width: view.getUint32(16), height: view.getUint32(20) }
  if (matches(bytes, 0, 'RIFF')) return webpSize(bytes, view)
}

function safeDimensions(size: { width: number; height: number }) {
  return size.width > 0 && size.height > 0 && size.width <= maxImageSide && size.height <= maxImageSide &&
    size.width * size.height <= maxPixelCount
}

async function prepareImage(file: File) {
  if (!file.size || file.size > maxFileSize) throw new Error('图片体积须在 12 MB 以内。')
  const size = await readImageSize(file)
  if (!size) throw new Error(malformedImage)
  if (!safeDimensions(size)) throw new Error('图片须在 2400 万像素以内，单边不得超过 8192 像素。')
  let bitmap: ImageBitmap
  try { bitmap = await createImageBitmap(file) } catch { throw new Error(malformedImage) }
  try {
    if (!safeDimensions(bitmap)) throw new Error('这张图片尺寸过大。')
    const scale = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('浏览器无法处理这张图片。')
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const compressed = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', .82))
    if (!compressed || compressed.size > maxSavedSize) throw new Error('压缩后的图片仍过大，请选择较小的图片。')
    return compressed
  } finally { bitmap.close() }
}

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    try {
      const request = window.indexedDB.open(databaseName, 1)
      let blocked = false
      request.onupgradeneeded = () => request.result.createObjectStore(storeName)
      request.onblocked = () => { blocked = true; reject(new Error(storageUnavailable)) }
      request.onerror = () => reject(new Error(storageUnavailable))
      request.onsuccess = () => {
        if (blocked) request.result.close()
        else resolve(request.result)
      }
    } catch { reject(new Error(storageUnavailable)) }
  })
}

async function useStore<T>(mode: IDBTransactionMode, operate: (store: IDBObjectStore) => IDBRequest<T>) {
  const database = await openDatabase()
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(storeName, mode)
      const request = operate(transaction.objectStore(storeName))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onabort = transaction.onerror = () => reject(new Error(storageUnavailable))
    })
  } catch { throw new Error(storageUnavailable) }
  finally { database.close() }
}

function clearDisplayedWallpaper() {
  root.removeAttribute('data-glass-v2-wallpaper')
  root.style.removeProperty('--glass-v2-wallpaper')
}

function createWallpaper(shape: GlassWallpaperShape) {
  const state = reactive({ hasSaved: false, pending: false, message: '' })
  let active = false
  let localBackground = false
  let activeUrl: string | undefined
  let refreshRevision = 0
  let refreshAfterWrite = false
  let channel: BroadcastChannel | undefined

  function showWallpaper(image?: Blob) {
    if (activeUrl) URL.revokeObjectURL(activeUrl)
    activeUrl = undefined
    if (root.dataset.shape !== shape) return
    clearDisplayedWallpaper()
    if (!localBackground || !image) return
    activeUrl = URL.createObjectURL(image)
    root.style.setProperty('--glass-v2-wallpaper', `url("${activeUrl}")`)
    root.dataset.glassV2Wallpaper = 'on'
  }

  async function restoreWallpaper() {
    if (!active) return
    if (state.pending) { refreshAfterWrite = true; return }
    const revision = ++refreshRevision
    try {
      const image: unknown = await useStore('readonly', store => store.get(shape))
      let valid = false
      if (localBackground && image instanceof Blob && image.size > 0 && image.size <= maxSavedSize && ['image/webp', 'image/png'].includes(image.type)) {
        const size = await readImageSize(image)
        if (size && safeDimensions(size)) {
          const decoded = await createImageBitmap(image).catch(() => undefined)
          valid = Boolean(decoded)
          decoded?.close()
        }
      }
      if (revision !== refreshRevision) return
      state.hasSaved = image !== undefined
      if (localBackground && image !== undefined && !valid) state.message = '本机背景已损坏，当前显示素色。'
      showWallpaper(valid ? image as Blob : undefined)
    } catch {
      if (revision !== refreshRevision) return
      if (localBackground) state.message = storageUnavailable
    }
  }

  async function changeWallpaper(prepare: () => Promise<Blob | undefined>) {
    if (state.pending) return false
    refreshRevision++
    state.pending = true
    state.message = ''
    try {
      const image = await prepare()
      if (image) await useStore('readwrite', store => store.put(image, shape))
      else await useStore('readwrite', store => store.delete(shape))
      state.hasSaved = Boolean(image)
      state.message = image ? '本机背景已保存。' : '已恢复默认背景。'
      showWallpaper(image)
      try { channel?.postMessage('updated') } catch { /* The next visit reads the saved image. */ }
      return true
    } catch (error) {
      state.message = error instanceof Error ? error.message : '无法保存本机背景。'
      return false
    } finally {
      state.pending = false
      if (refreshAfterWrite) {
        refreshAfterWrite = false
        void restoreWallpaper()
      }
    }
  }

  function sync() {
    const selected = root.dataset.shape === shape
    const local = selected && root.dataset.glassV2Background === 'local'
    if (selected === active && local === localBackground) return
    active = selected
    localBackground = local
    refreshRevision++
    if (!localBackground) showWallpaper()
    if (active) void restoreWallpaper()
  }

  try {
    channel = new BroadcastChannel(`huineng.${shape}-wallpaper`)
    channel.addEventListener('message', () => { void restoreWallpaper() })
  } catch { /* Background still persists without cross-tab events. */ }

  return {
    state, sync,
    save: (file: File) => changeWallpaper(() => prepareImage(file)),
    clear: () => changeWallpaper(async () => undefined),
  }
}

export const glassWallpapers = {
  'glass-v2': createWallpaper('glass-v2'),
  'glass-v3': createWallpaper('glass-v3'),
}

let previousShape: string | undefined
function syncAppearance() {
  const shape = root.dataset.shape
  if (shape !== previousShape) {
    clearDisplayedWallpaper()
    previousShape = shape
  }
  for (const wallpaper of Object.values(glassWallpapers)) wallpaper.sync()
}

window.addEventListener('huineng-appearance', syncAppearance)
syncAppearance()
