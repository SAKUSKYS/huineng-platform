'use strict'

// Only the native transport can access a station. Requests and callbacks never cross a connection change.
const station = (() => {
  const bridge = window.HuinengNative
  const debug = !!(bridge && bridge.isDebugBuild && bridge.isDebugBuild())
  let sequence = 0
  const pending = new Map()

  function parseOrigin(text) {
    if (typeof text !== 'string' || text.length > 320 ||
        !/^https?:\/\/[^\s\\/?#@%]+(?:\/(?:#\/(?:login)?)?)?$/i.test(text)) {
      throw new Error('仅支持站点首页或登录页地址，请勿携带账号、密码或参数。')
    }
    let url
    try { url = new URL(text) } catch (_) { throw new Error('请输入完整的 HTTPS 站点地址。') }
    if (url.port === '0' || /:(?:\/|$)/.test(text.slice(text.indexOf('//') + 2)) ||
        !['', '#/', '#/login'].includes(url.hash) || url.hostname === 'appassets.androidplatform.net') {
      throw new Error('请检查站点域名与端口。')
    }
    const local = /^(localhost|\[::1\]|(?:127|10)\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(url.hostname)
    if (url.protocol !== 'https:' && !(debug && local && url.protocol === 'http:')) {
      throw new Error(debug ? '仅本机和局域网可用 HTTP，请使用 HTTPS。' : '请使用 HTTPS 站点地址。')
    }
    return url.origin
  }

  function named(origin, name) {
    const address = parseOrigin(origin)
    if (typeof name !== 'string' || !name.trim() || name.length > 80 ||
        /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/.test(name)) {
      throw new Error('站点名称无效。')
    }
    return { origin:address, name:name.trim() }
  }

  function parse(value) {
    if (typeof value !== 'string' || value.length > 2048) throw new Error('站点信息无效。')
    const text = value.trim()
    if (text.startsWith('{')) {
      let item
      try { item = JSON.parse(text) } catch (_) { throw new Error('站点码格式有误。') }
      if (Object.keys(item).sort().join(',') !== 'name,origin,type,version' ||
          item.type !== 'huineng-station' || item.version !== 1) {
        throw new Error('站点码格式有误，请勿携带凭据或其他参数。')
      }
      return named(item.origin,item.name)
    }
    const origin = parseOrigin(text)
    const host = new URL(origin).host
    return { origin, name:host.length <= 80 ? host : '站点' }
  }

  function saved() {
    if (!bridge || !bridge.savedStation) return null
    try {
      const item = JSON.parse(bridge.savedStation())
      return named(item.origin,item.name)
    } catch (_) { return null }
  }
  function save(item) {
    try { return !!(bridge && bridge.saveStation && bridge.saveStation(item.origin,item.name)) }
    catch (_) { return false }
  }
  function forget() {
    try { return bridge && bridge.forgetStation && bridge.forgetStation() !== false }
    catch (_) { return false }
  }
  function favorites() {
    try {
      const ids = JSON.parse(bridge.favorites())
      return Array.isArray(ids) && ids.length <= 8 && ids.every(id => typeof id === 'string') ? ids : []
    } catch (_) { return [] }
  }
  function setFavorites(ids) {
    if (!Array.isArray(ids) || ids.length > 8 || !ids.every(id => typeof id === 'string')) return false
    try { return bridge.setFavorites(JSON.stringify(ids)) === true }
    catch (_) { return false }
  }
  function scan(image) {
    const method = image ? 'scanSiteImage' : 'scanSite'
    if (!bridge || !bridge[method]) throw new Error('当前版本不支持扫码，请输入站点地址。')
    bridge[method]()
  }

  function receive(id, status, data) {
    const item = pending.get(id)
    if (!item) return
    clearTimeout(item.timeout)
    pending.delete(id)
    item.resolve({ status, data: data && typeof data === 'object' ? data : {} })
  }
  window.onHuinengResponse = receive

  function request(origin, path, body) {
    const id = ++sequence
    return new Promise(resolve => {
      const timeout = setTimeout(() => receive(id, 0, { error: '连接超时，请检查网络。' }), 18000)
      pending.set(id, { resolve, timeout })
      try {
        bridge.request(JSON.stringify({ id, origin, path: '/api/' + path, method: body ? 'POST' : 'GET', body: body || null }))
      } catch (_) {
        receive(id, 0, { error: '请在汇能智能应用内连接站点。' })
      }
    })
  }

  function reset() {
    pending.forEach((_, id) => receive(id, 0, {}))
    if (bridge && bridge.clearSession) bridge.clearSession()
  }
  return { debug, parse, named, request, reset, saved, save, forget, favorites, setFavorites, scan }
})()
