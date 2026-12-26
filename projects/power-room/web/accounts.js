const main = document.querySelector('main')
const dialog = document.querySelector('dialog')
const back = document.querySelector('#back')
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;',
})[c])
const pages = {
  overview: ['monitor.view', '运行总览'], display: ['monitor.view', '值守看板'],
  devices: ['devices.view', '柜体回路'], points: ['devices.view', '实时测点'],
  history: ['analysis.view', '历史趋势'], alarms: ['alarms.view', '告警记录'],
}
const target = new URLSearchParams(location.search).get('return')?.match(/^\/?#\/([a-z]+)$/)?.[1]
if (location.search || location.hash) history.replaceState(null, '', '/accounts.html')
let config, session, viewer, members = [], busy = false
const rights = new Map()

async function request(path, body, method = 'POST') {
  const options = { cache:'no-store', mode:'same-origin', redirect:'error', signal:AbortSignal.timeout(12000) }
  if (body) {
    options.method = method
    options.body = JSON.stringify(body)
    options.headers = { 'Content-Type':'application/json' }
    if (session.csrfToken) options.headers['X-CSRF-Token'] = session.csrfToken
  }
  const response = await fetch(path, options)
  const data = await response.json()
  if (!response.ok) throw Object.assign(Error(data.error || '请求未完成。'), { status:response.status })
  return data
}

function allowed(page) {
  return Object.hasOwn(pages, page) && config.modules.includes(page) &&
    (session.mode === 'demo' || (session.user && !session.user.mustChangePassword &&
      session.user.permissions.includes(pages[page][0]) && session.user.siteScope?.length !== 0))
}

const username = value => `<label>登录名<input name="username" autocomplete="username" required
  minlength="3" maxlength="40" value="${esc(value)}" placeholder="3 至 40 位字母、数字或 . _ -"></label>`
const person = value => `<label>姓名<input name="name" autocomplete="off" required maxlength="48" value="${esc(value)}"></label>`
const password = (name, label, current = false) => `<label>${label}
  <input name="${name}" type="password" autocomplete="${current ? 'current-password' : 'new-password'}"
    required maxlength="128" ${current ? '' : 'minlength="12" placeholder="12 至 128 个字符"'}></label>`
const newPassword = label => password('password', label) + password('confirmPassword', '确认密码')
const changePassword = () => password('currentPassword', '当前密码', true) + newPassword('新密码')
const errorBox = '<div role="alert"></div>'
const logout = '<button type="button" data-action="logout">退出登录</button>'
const form = (action, fields, submit, cancel = '') => `<form method="post" data-form="${action}">
  ${fields}${errorBox}<footer>${cancel}<button class="primary">${submit}</button></footer></form>`

function credentials() {
  let title, content
  if (session.mode === 'demo') {
    title = '设置本站管理员'
    content = session.canSetup
      ? `<p>首次启用后，所有人都需登录才能查看本站。管理员可创建子账号并分配查看权限。</p>` +
        form('setup', username() + person() + newPassword('管理员密码') +
          '<label class="check"><input type="checkbox" required>确认启用本站账号，结束免登录访问</label>', '启用管理员账号')
      : '<p>请在服务所在电脑上设置管理员。</p>'
  } else if (session.mode === 'login') {
    title = '登录本站'
    content = session.control?.localLogin === false ? '<p>请通过控制中心登录本站。</p>'
      : form('login', username() + password('password', '密码', true), '登录')
  } else {
    title = '修改初始密码'
    content = `<p>${esc(session.user.name)}，请先修改初始密码再进入本站。</p>` +
      form('password', changePassword(), '修改并继续', logout)
  }
  main.innerHTML = `<section class="credentials"><h1>${title}</h1>${content}</section>`
}

function labels(account) {
  const selected = [...rights].filter(([key]) => account.permissions.includes(key))
  return selected.map(([, label]) => label).join('、') || '暂无查看权限'
}

function directory() {
  const rows = members.map((m, i) => `<tr data-index="${i}">
    <td>${esc(m.name)}<small>${esc(m.username)}</small></td>
    <td>${labels(m)}</td>
    <td class="${!m.enabled ? 'muted' : m.mustChangePassword ? 'warn' : 'good'}">
      ${!m.enabled ? '已停用' : m.mustChangePassword ? '待改密' : '已启用'}</td>
    <td><button data-action="edit">编辑权限</button><button data-action="reset">重置密码</button>
      <button data-action="toggle">${m.enabled ? '停用' : '启用'}</button></td>
  </tr>`).join('')
  return `<section class="directory">
    <div class="bar"><h2>子账号 <small>${members.length}</small></h2>
      <button data-action="refresh">刷新</button><button class="primary" data-action="create">新增子账号</button></div>
    ${rows ? `<table><thead><tr><th>姓名 / 登录名</th><th>查看权限</th><th>状态</th><th>操作</th></tr></thead>
      <tbody>${rows}</tbody></table>` : '<p class="empty">暂无子账号。可为值守屏或值班人员分配只读权限。</p>'}
  </section>`
}

async function render(message = '', navigate = false) {
  dialog.close()
  members = []
  const user = session.user
  const home = [config.home, ...config.modules].find(allowed)
  back.hidden = !home
  if (home) back.href = '/#/' + home
  else back.removeAttribute('href')
  if (navigate && target && user && !user.mustChangePassword) {
    if (allowed(target)) return location.replace('/#/' + target)
    message = '当前账号无法打开所选页面。'
  }
  if (!user || user.mustChangePassword) return credentials()
  const admin = user.administrator
  main.innerHTML = `<section class="profile">
    <div><h1>${admin ? '本站账号管理' : '个人账号'}</h1>
      <p>${esc(user.name)} · ${esc(user.username)} · ${admin ? '本站管理员' : user.sso ? '统一登录' : '只读子账号'}</p></div>
    ${user.sso ? '' : '<button data-action="change">修改密码</button>'}${logout}
  </section><div role="status">${esc(message)}</div>${errorBox}`
  if (!admin) {
    main.insertAdjacentHTML('beforeend', `<section><h2>本站查看权限</h2><p>${labels(user)}</p>
      <div class="links">${config.modules.filter(allowed).map(page =>
        `<a href="/#/${page}">${pages[page][1]} →</a>`).join('')}</div></section>`)
    return
  }
  try {
    const [accounts, permissions] = await Promise.all([request('/api/accounts'), request('/api/permission-groups')])
    viewer = permissions.groups.find(g => g.builtin && g.id === 'viewer')
    if (!viewer) throw Error('本站缺少内置只读角色。')
    members = accounts.accounts.filter(a => !a.administrator)
    main.insertAdjacentHTML('beforeend', directory())
  } catch (error) {
    main.insertAdjacentHTML('beforeend', '<button data-action="refresh">重新读取子账号</button>')
    throw error
  }
}

function openEditor(action, index) {
  const member = members[index]
  const title = { create:'新增子账号', edit:'编辑权限', reset:'重置密码', change:'修改密码',
    toggle:member?.enabled ? '停用子账号' : '启用子账号' }[action]
  let fields
  if (action === 'change') fields = changePassword()
  else if (action === 'toggle') fields = member.enabled ? '<p>停用后，该账号的登录会话将立即失效。</p>' : '<p>确认恢复该账号的登录权限？</p>'
  else if (action === 'reset') fields = newPassword('临时密码') + '<small>原会话将失效，下次登录必须修改密码。</small>'
  else {
    fields = `<div class="pair">${username(member?.username)}${person(member?.name)}</div>
      ${!member ? newPassword('初始密码') + '<small>首次登录时必须修改密码。</small>' : ''}
      <fieldset><legend>查看权限</legend>
      <div class="presets"><button type="button" data-preset="all">全站只读</button>
      ${config.modules.includes('display') ? '<button type="button" data-preset="display">值守屏账号</button>' : ''}</div>
      ${[...rights].map(([key, label]) => `<label class="check"><input type="checkbox" name="rights" value="${key}"
        ${member?.permissions.includes(key) ? 'checked' : ''}>${label}</label>`).join('')}
      </fieldset>`
  }
  dialog.innerHTML = `<h2 id="editor-title">${title}</h2>
    ${member ? `<p>${esc(member.name)} · ${esc(member.username)}</p>` : ''}
    ${form(action, fields, action === 'toggle' ? title : '保存', '<button type="button" data-action="cancel">取消</button>')}`
  dialog.querySelector('form').dataset.index = index ?? ''
  dialog.showModal()
}

async function submit(node) {
  const action = node.dataset.form
  const member = members[node.dataset.index]
  const data = new FormData(node)
  const login = data.get('username')?.trim(), password = data.get('password')
  const name = data.get('name')?.trim()
  if (data.has('confirmPassword') && data.get('confirmPassword') !== password) throw Error('两次输入的密码不一致。')
  if (['login', 'setup', 'password', 'change'].includes(action)) {
    const input = action === 'login' ? { username:login, password }
      : action === 'setup' ? { username:login, name, password }
        : { currentPassword:data.get('currentPassword'), newPassword:password }
    session = await request('/api/session/' + (action === 'change' ? 'password' : action), input)
    return render(action === 'change' ? '密码已更新。' : '', action !== 'change')
  }
  if (action === 'reset') {
    await request('/api/accounts/reset-password', { id:member.id, password })
  } else if (action === 'toggle') {
    const { id, username, name, grants, denials, groupId, enabled } = member
    await request('/api/accounts', { id, username, name, grants, denials, groupId, enabled:!enabled }, 'PUT')
  } else {
    const selected = data.getAll('rights')
    if (!selected.length) throw Error('请至少选择一项查看权限。')
    if (selected.some(key => !rights.has(key) || !viewer.permissions.includes(key))) throw Error('所选权限不在本站只读角色中。')
    const denials = viewer.permissions.filter(key => !selected.includes(key))
    const values = { username:login, name, groupId:'viewer', grants:[], denials }
    if (action === 'create') await request('/api/accounts', { ...values, password, siteScope:['@current-station'] })
    else await request('/api/accounts', { ...values, id:member.id, enabled:member.enabled }, 'PUT')
  }
  await render(action === 'reset' ? '密码已重置，下次登录须修改密码。' : '子账号已更新。')
}

async function run(work) {
  if (busy) return
  busy = true
  document.body.setAttribute('aria-busy', 'true')
  document.querySelectorAll('[role="alert"]').forEach(el => { el.textContent = '' })
  try {
    await work()
  } catch (error) {
    if (session?.user && error.status === 401) {
      location.reload()
      return
    }
    const box = (dialog.open ? dialog : main).querySelector('[role="alert"]')
    if (box) box.textContent = error instanceof TypeError || error instanceof DOMException
      ? '无法连接本站，请检查连接并重试。' : error.message
    else main.innerHTML = '<p role="alert">无法读取本站账号。</p><button data-action="refresh">重试</button>'
  } finally {
    busy = false
    document.body.removeAttribute('aria-busy')
  }
}

async function init() {
  config = await request('/project-modules.json')
  document.querySelector('#station').textContent = config.name || '1号配电房'
  for (const [page, [permission, label]] of Object.entries(pages)) {
    if (!config.modules.includes(page)) continue
    rights.set(permission, [rights.get(permission), label].filter(Boolean).join(' / '))
  }
  session = await request('/api/session')
  await render('', true)
}

document.addEventListener('submit', event => {
  event.preventDefault()
  void run(() => submit(event.target))
})
document.addEventListener('click', event => {
  const button = event.target.closest('button')
  if (!button || busy) return
  if (button.dataset.preset) {
    for (const input of dialog.querySelectorAll('[name="rights"]')) {
      input.checked = button.dataset.preset === 'all' || input.value === 'monitor.view'
    }
    return
  }
  const action = button.dataset.action
  if (action === 'refresh') return location.reload()
  if (action === 'logout') return void run(async () => {
    session = await request('/api/session/logout', {})
    await render()
  })
  if (action === 'cancel') return dialog.close()
  if (action) openEditor(action, button.closest('tr')?.dataset.index)
})
dialog.addEventListener('cancel', e => { if (busy) e.preventDefault() })
dialog.addEventListener('close', () => { if (!dialog.open) dialog.replaceChildren() })
window.addEventListener('pageshow', event => { if (event.persisted) location.reload() })
// Another tab may have signed out or changed the active account.
async function checkSession() {
  if (busy || !session || document.hidden) return
  const previous = session
  try {
    const latest = await request('/api/session')
    if (!busy && session === previous && (latest.mode !== previous.mode ||
      latest.csrfToken !== previous.csrfToken || JSON.stringify(latest.user) !== JSON.stringify(previous.user))) {
      location.reload()
    }
  } catch {
    if (!busy && session === previous && previous.user) location.reload()
  }
}
document.addEventListener('visibilitychange', checkSession)
setInterval(checkSession, 30000)
void run(init)
