(() => {
  'use strict'
  const languages = { 'zh-CN': '简体中文', en: 'English', ja: '日本語' }
  const key = 'hn.language'
  // guard.js replaces the storage objects with per-site session storage.
  const storage = []
  for (const name of ['localStorage', 'sessionStorage']) {
    try { storage.push(window[name]) } catch { /* Storage may be disabled. */ }
  }
  let language = 'zh-CN'
  for (const store of storage) {
    try {
      const saved = store.getItem(key)
      if (Object.hasOwn(languages, saved)) { language = saved; break }
    } catch { /* Continue with session storage or the default. */ }
  }
  document.documentElement.lang = language

  const translations = window.HNTranslations || Object.create(null)
  const sampleSites = ['汇能智能', '园区配电站', '1号配电房', '东区屋顶光伏电站', '园区储能电站']
  let projectName
  const han = /[\u3400-\u9fff]/
  const fragments = new Map()
  const punctuation = { '，': ', ', '、': ', ', '。': '. ', '：': ': ', '；': '; ', '（': ' (', '）': ')', '！': '! ', '？': '? ' }
  const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')
  function dates(text) {
    return text.replace(/(?:(\d{4})\s*年\s*)?(1[0-2]|0?[1-9])\s*月\s*([0-3]?\d)\s*日/g,
      (_, year, month, day) => months[+month - 1] + ' ' + +day + (year ? ', ' + year : ''))
      .replace(/(\d{4})\s*年(?:\s*(1[0-2]|0?[1-9])\s*月)?/g,
        (_, year, month) => month ? months[+month - 1] + ' ' + year : year)
      .replace(/(\d{1,2})时(\d{1,2})分(?:(\d{1,2})秒)?/g,
        (_, h, m, s) => h + ':' + m.padStart(2, '0') + (s ? ':' + s.padStart(2, '0') : ''))
  }
  function englishNumber(word, prefix) {
    if (word === 'batch' && /\d\s*$/.test(prefix) && !/\b1\s*$/.test(prefix)) return 'batches'
    if (word === 'section' && /\d\s*$/.test(prefix) && !/\b1\s*$/.test(prefix)) return 'sections'
    if (/^(?:days|months|years|sites|reports|orders|records|items|units|devices|points|times|tenants|groups)$/.test(word)
        && /\b1\s*$/.test(prefix)) return word.slice(0, -1)
    return word
  }

  // Prefer a complete label. For a live reading, match the longest known
  // phrases around its values without passing translated output back in.
  function translate(value) {
    if (language === 'zh-CN' || typeof value !== 'string' || !han.test(value)) return value
    if (projectName && value.includes(projectName)) return value.split(projectName).map(translate).join(projectName)
    const column = language === 'en' ? 0 : 1
    const source = value.trim()
    if (translations[source]) return value.replace(source, () => translations[source][column])
    if (!fragments.size) {
      for (const term of Object.keys(translations).sort((a, b) => b.length - a.length)) {
        if (!han.test(term)) continue
        if (!fragments.has(term[0])) fragments.set(term[0], [])
        fragments.get(term[0]).push(term)
      }
    }
    const text = column === 0 ? dates(source) : source
    let result = '', word = false
    for (let i = 0; i < text.length;) {
      const char = text[i]
      let term = fragments.get(char)?.find(part => text.startsWith(part, i))
      // Short labels such as 电 and 总 are not word stems. Keep classifiers
      // after a number, and match isolated labels in lists such as 水 · 82 m³.
      if (term?.length === 1 && (han.test(text[i - 1]) || han.test(text[i + 1]))) term = undefined
      let piece = term ? translations[term][column] : (column === 0 && punctuation[char]) || char
      if (column === 0 && term) piece = englishNumber(piece, result)
      if (column === 0 && (term || word) && /[a-z\d%)]$/i.test(result) && /^[a-z\d]/i.test(piece)) result += ' '
      result += piece
      word = !!term
      i += term?.length || 1
    }
    if (column === 0) result = result.trim().replace(/ +([,.)])/g, '$1')
    return value.replace(source, () => result)
  }

  // Keep the Chinese source on the node, never in the HTML, and let the
  // application replace it when a reading or a Vue binding changes.
  const originals = new WeakMap()
  const attributes = ['aria-label', 'aria-description', 'aria-valuetext', 'title', 'alt', 'placeholder', 'label']
  const excluded = 'script,style,noscript,code,pre,kbd,[contenteditable]:not([contenteditable=false]),[translate=no],[data-hn-language],#hn-language-menu,footer a[href*="beian."],.customer-accounts-table tbody td:first-child'
  function update(node, name = '') {
    const value = name ? node.getAttribute(name) : node.data
    if (!originals.has(node) && (!value || !han.test(value))) return
    if (!window.HNExperience && (!name || name === 'title')) {
      const parent = name ? node : node.parentElement
      if (parent?.matches('.session-tools > a')) return
    }
    let fields = originals.get(node)
    const saved = fields?.get(name)
    const source = saved && saved.output === value ? saved.source : value
    const weekday = !name && language !== 'zh-CN' && /^[一二三四五六日]$/.test(source) &&
      node.parentElement?.matches('.week button')
    const output = translate(weekday ? '周' + source : source)
    if (source !== output) {
      if (!fields) originals.set(node, fields = new Map())
      fields.set(name, { source, output })
    } else fields?.delete(name)
    if (output === value) return
    if (name) node.setAttribute(name, output)
    else node.data = output
  }
  // Without an explicit value an option submits its text. Localize only
  // its visual label, preserving its original value and selection.
  const labels = new WeakMap()
  function optionLabel(option) {
    const old = option.getAttribute('label')
    if (old !== null && old !== labels.get(option)) return update(option, 'label')
    const source = option.text
    const output = translate(source)
    if (output !== source) {
      labels.set(option, output)
      if (old !== output) option.label = output
    } else if (old !== null) {
      labels.delete(option)
      option.removeAttribute('label')
    }
  }
  function render(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.parentElement?.matches('option:not([value])')) optionLabel(node.parentElement)
      else update(node)
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return
    if (node.hasAttribute('data-hn-language')) return mount(node)
    if (node.matches(excluded)) return
    for (const name of attributes) {
      if (name === 'label' && node.matches('option:not([value])')) optionLabel(node)
      else if (node.hasAttribute(name)) update(node, name)
    }
    if (node.matches('textarea,option:not([value])')) return
    for (let child = node.firstChild; child; child = child.nextSibling) render(child)
  }

  let active = language !== 'zh-CN'
  const observer = new MutationObserver(records => {
    if (trigger && !trigger.isConnected) closeMenu()
    for (const record of records) {
      const { target, type, attributeName } = record
      if (!target.isConnected) continue
      if (!active) {
        for (const node of record.addedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) continue
          if (node.hasAttribute('data-hn-language')) mount(node)
          node.querySelectorAll('[data-hn-language]').forEach(mount)
        }
        continue
      }
      const owner = target.nodeType === Node.TEXT_NODE ? target.parentElement : target
      if (!owner || owner.closest(excluded)) continue
      if (type === 'attributes') {
        if (attributeName === 'label' && owner.matches('option:not([value])')) optionLabel(owner)
        else update(owner, attributeName)
      } else if (!owner.matches('textarea')) {
        if (type === 'characterData') render(target)
        else for (const node of record.addedNodes) if (node.isConnected) render(node)
      }
    }
    observer.takeRecords()
  })
  function refresh() {
    const manifest = document.getElementById('project-modules')
    if (manifest && projectName === undefined) {
      try {
        const { name } = JSON.parse(manifest.textContent)
        projectName = typeof name === 'string' && !sampleSites.includes(name) ? name : ''
      } catch { /* The application reports an invalid project manifest. */ }
    }
    active ||= language !== 'zh-CN'
    if (active) render(document.documentElement)
    else document.querySelectorAll('[data-hn-language]').forEach(mount)
    observer.takeRecords()
    observer.observe(document.documentElement, {
      subtree: true, childList: true, ...(active && { characterData: true, attributeFilter: attributes }),
    })
  }
  function setLanguage(code) {
    if (!Object.hasOwn(languages, code)) return
    for (const store of storage) {
      try { store.setItem(key, code); break } catch { /* Continue without persisting if unavailable. */ }
    }
    closeMenu(true)
    if (language === code) return
    language = document.documentElement.lang = code
    refresh()
    window.dispatchEvent?.(new Event('hn-language-change'))
  }

  let menu, trigger
  function closeMenu(focus = false) {
    if (!menu) return
    trigger.setAttribute('aria-expanded', 'false')
    trigger.removeAttribute('aria-controls')
    menu.remove()
    if (focus) trigger.focus({ preventScroll: true })
    menu = trigger = null
  }
  function openMenu(button) {
    if (trigger === button) return closeMenu(true)
    closeMenu()
    trigger = button
    menu = document.createElement('div')
    menu.id = 'hn-language-menu'
    menu.setAttribute('role', 'menu')
    menu.setAttribute('aria-label', translate('切换语言'))
    for (const [code, name] of Object.entries(languages)) {
      const item = document.createElement('button')
      item.type = 'button'
      item.lang = code
      item.tabIndex = -1
      item.setAttribute('role', 'menuitemradio')
      item.setAttribute('aria-checked', String(code === language))
      item.textContent = name
      item.onclick = () => setLanguage(code)
      menu.append(item)
    }
    trigger.setAttribute('aria-expanded', 'true')
    trigger.setAttribute('aria-controls', menu.id)
    const host = document.fullscreenElement || document.body
    host.append(menu)
    if (menu.showPopover) {
      menu.setAttribute('popover', 'manual')
      menu.showPopover()
    }
    const rect = button.getBoundingClientRect()
    menu.style.left = Math.max(6, Math.min(rect.right, document.documentElement.clientWidth - 6) - menu.offsetWidth) + 'px'
    menu.style.top = Math.max(6, Math.min(rect.bottom + 6, innerHeight - menu.offsetHeight - 6)) + 'px'
    menu.querySelector('[aria-checked=true]').focus({ preventScroll: true })
  }
  function mount(slot) {
    let button = slot.querySelector('.hn-language-button')
    if (!button) {
      button = document.createElement('button')
      button.className = 'hn-language-button'
      button.type = 'button'
      button.setAttribute('aria-haspopup', 'menu')
      button.setAttribute('aria-expanded', 'false')
      button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><ellipse cx="12" cy="12" rx="4" ry="9.5"/><path d="M2.5 12h19"/></svg>'
      button.onclick = () => openMenu(button)
      button.onkeydown = event => {
        if (['ArrowUp', 'ArrowDown'].includes(event.key)) {
          event.preventDefault()
          openMenu(button)
        }
      }
      slot.append(button)
    }
    button.title = translate('切换语言')
    button.setAttribute('aria-label', button.title)
  }
  document.addEventListener('keydown', event => {
    if (!menu || !menu.contains(event.target)) return
    const items = Array.from(menu.children)
    const index = items.indexOf(event.target)
    const next = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: items.length - 1 }
    event.stopPropagation()
    if (event.key === 'Tab') return closeMenu(true)
    if (event.key === 'Escape') { event.preventDefault(); closeMenu(true) }
    else if (Object.hasOwn(next, event.key)) {
      event.preventDefault()
      items[(next[event.key] + items.length) % items.length].focus()
    }
  }, true)
  for (const type of ['pointerdown', 'focusin']) document.addEventListener(type, event => {
    if (menu && !menu.contains(event.target) && !trigger.contains(event.target)) closeMenu()
  }, true)
  for (const type of ['resize', 'hashchange', 'scroll', 'fullscreenchange']) window.addEventListener(type, event => {
    if (menu && event.target !== menu) closeMenu()
  }, true)

  window.HNI18n = Object.freeze({ t: translate, setLanguage, getLanguage: () => language })
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', refresh, { once: true })
  else refresh()
})()
