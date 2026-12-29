(() => {
  const page = new URL(location.href)
  if (page.pathname.endsWith('/index.html')) {
    page.pathname = page.pathname.slice(0,-'index.html'.length)
    history.replaceState(history.state,'',page)
  }
  const base = 'hn.demo.'
  const store = sessionStorage
  const loginKey = base + 'start'
  const current = location.pathname.split('/')[1]
  const names = { distribution:'power', solar:'solar', storage:'storage' }
  const paths = ['enterprise','power','solar','storage','manage','control','status']
  const loggedIn = () => Number(store.getItem(loginKey)) > 0
  const clear = () => {
    for (const key of Object.keys(store)) if (key.startsWith(base)) store.removeItem(key)
  }
  const redirect = () => {
    if (!current || loggedIn()) return
    if (paths.includes(current)) store.setItem(base+'next',location.pathname+location.search+location.hash)
    location.replace('/')
  }
  redirect()
  const api = {
    loggedIn,
    get started() { return Number(store.getItem(loginKey)) },
    start() {
      const next = store.getItem(base+'next')
      clear()
      store.setItem(loginKey,String(Date.now()))
      if (next && paths.some(name=>next.startsWith('/'+name+'/'))) location.replace(next)
      else location.replace('/')
    },
    logout() { clear(); location.replace('/') },
    policy(id,value) {
      if (!loggedIn() || !paths.includes(id)) return null
      const key=base+'policy.'+id
      if (value) store.setItem(key,JSON.stringify(value))
      return JSON.parse(store.getItem(key)||'null')
    },
    site(profile) { return Object.hasOwn(names,profile) ? '/'+names[profile]+'/' : '/' },
  }
  window.HNExperience = Object.freeze(api)
  // Keep preferences independent per project, including on a shared sales tablet.
  if (['enterprise','power','solar','storage'].includes(current)) {
    const prefix = base + current + '.'
    const keys = () => Object.keys(store).filter(k=>k.startsWith(prefix))
    const scoped = {
      getItem: key => store.getItem(prefix+key),
      setItem: (key,v) => store.setItem(prefix+key,v),
      removeItem: key => store.removeItem(prefix+key),
      clear: () => keys().forEach(k=>store.removeItem(k)),
      key: i => keys()[i]?.slice(prefix.length) ?? null,
      get length() { return keys().length },
    }
    Object.defineProperty(window,'localStorage',{value:scoped})
    Object.defineProperty(window,'sessionStorage',{value:scoped})
    Object.defineProperty(window,'indexedDB',{value:undefined})
    document.addEventListener('click',e=>{
      const a = e.target.closest('a[href]')
      if (!a) return
      if (a.origin === location.origin && a.target === '_blank') a.target = '_self'
      if (a.origin !== location.origin && /^https?:/.test(a.protocol)) e.preventDefault()
    },true)
  }
  addEventListener('pageshow',e=>{ if(e.persisted) location.reload() })
  document.addEventListener('DOMContentLoaded',()=>{
    const slot = document.querySelector('[data-demo-nav]')
    if (!slot) return
    const a = document.createElement('a')
    a.href='/'
    a.textContent='体验中心'
    slot.append(a)
  })
})()
