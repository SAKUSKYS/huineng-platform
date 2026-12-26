import { defineComponent, h, onScopeDispose, ref, shallowRef, type Component } from 'vue'
import './async-page.css'

const stylesheets = () => Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'))
// Chromium can expose an empty CSSStyleSheet even when the request returned 404.
const failedStyles = new WeakSet<HTMLLinkElement>()

// Vite remembers a CSS preload even if its request failed. Reuse its exact URL,
// CSP nonce, attributes and cascade position, and wait for CSS before mounting.
function restoreStyle(link: HTMLLinkElement) {
  return new Promise<HTMLLinkElement>((resolve, reject) => {
    const next = link.cloneNode(false) as HTMLLinkElement
    next.onload = () => resolve(next)
    next.onerror = () => {
      failedStyles.add(next)
      reject(new Error('无法加载样式 ' + link.href))
    }
    if (link.isConnected) link.replaceWith(next)
    else document.head.append(next)
  })
}

async function withDeadline<T>(task: Promise<T>) {
  let timer: number | undefined
  try {
    return await Promise.race([task, new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new Error('页面资源加载超时')), 10000)
    })])
  } finally {
    window.clearTimeout(timer)
  }
}

export function defineAsyncPage<T extends Component>(importPage: () => Promise<{ default: T }>): T {
  let ready: T | undefined
  let pending: Promise<T> | undefined
  const styles = new Map<string, HTMLLinkElement>()

  async function loadOnce() {
    const before = new Set(stylesheets())
    // The production preload helper inserts its link elements synchronously
    // when importPage runs. Keep the list even if several styles fail at once.
    const module = importPage()
    for (const link of stylesheets()) {
      if (before.has(link)) continue
      styles.set(link.href, link)
      link.addEventListener('error', () => failedStyles.add(link), { once: true })
    }
    const page = await module
    if (!page?.default) throw new Error('页面模块缺少默认导出')
    await Promise.all(Array.from(styles, async ([url, original]) => {
      const link = original.isConnected ? original : stylesheets().find(item => item.href === url) ?? original
      if (!link.isConnected || failedStyles.has(link) || !link.sheet) styles.set(url, await restoreStyle(link))
    }))
    return page.default
  }

  async function load() {
    try {
      return await withDeadline(loadOnce())
    } catch {
      await new Promise(resolve => window.setTimeout(resolve, 300))
      return withDeadline(loadOnce())
    }
  }

  return defineComponent({
    name: 'AsyncPage',
    inheritAttrs: false,
    setup(_, { attrs, slots }) {
      const page = shallowRef<Component | undefined>(ready)
      const status = ref<'waiting' | 'loading' | 'failed'>('waiting')
      let disposed = false
      let delay: number | undefined
      onScopeDispose(() => {
        disposed = true
        window.clearTimeout(delay)
      })
      function open() {
        status.value = 'waiting'
        delay = window.setTimeout(() => { status.value = 'loading' }, 160)
        pending ??= load().then(component => (ready = component)).finally(() => { pending = undefined })
        pending.then(component => {
          if (!disposed) page.value = component
        }, error => {
          if (disposed) return
          console.error('页面资源加载失败', error)
          status.value = 'failed'
        }).finally(() => window.clearTimeout(delay))
      }
      if (!ready) open()
      return () => {
        if (page.value) return h(page.value, attrs, slots)
        if (status.value === 'waiting') return null
        if (status.value === 'loading') {
          return h('div', { class: 'async-page-status', role: 'status', 'aria-busy': 'true' }, '正在加载页面…')
        }
        return h('div', { class: 'async-page-status', role: 'alert' }, [
          h('strong', '页面资源加载失败'),
          h('span', '请检查连接后重试。如果站点已更新，请保存其他页面的修改后重新加载。'),
          h('div', [
            h('button', { type: 'button', class: 'button', onClick: open }, '重试'),
            h('button', { type: 'button', class: 'button outline', onClick: () => window.location.reload() }, '重新加载站点'),
          ]),
        ])
      }
    },
  }) as unknown as T
}
