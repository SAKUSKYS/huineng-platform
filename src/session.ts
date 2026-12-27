import { shallowRef } from 'vue'

export type SessionUser = {
  id: string; username: string; name: string; administrator: boolean
  permissions: string[]; mustChangePassword: boolean; sso?: boolean
  departmentId?: string | null; positionId?: string | null; siteScope?: 'all' | string[]
}

export type Session = {
  mode: 'demo' | 'login' | 'authenticated'
  canSetup: boolean
  serviceTicketsDemo?: boolean
  user: SessionUser | null
  csrfToken?: string
}

// The original site administrator may still use the old seeded display name.
// Keep the saved profile, login name and audit identity intact.
export function accountDisplayName(user: Pick<SessionUser, 'name' | 'username' | 'administrator'>): string {
  return user.administrator && user.username === 'admin' && user.name === '演示账号' ? '站点管理员' : user.name
}

export const session = shallowRef<Session>()
export const sessionError = shallowRef('')
let refresh: Promise<void> | undefined
let mutating = false
let generation = 0

async function sessionRequest(path = '', input?: object): Promise<Session> {
  const headers = new Headers()
  if (input) {
    headers.set('Content-Type', 'application/json')
    if (session.value?.csrfToken) headers.set('X-CSRF-Token', session.value.csrfToken)
  }
  const response = await fetch('/api/session' + path, {
    method: input ? 'POST' : 'GET', headers,
    body: input && JSON.stringify(input), cache: 'no-store', signal: AbortSignal.timeout(7000),
  })
  const result = await response.json().catch(() => null)
  if (!response.ok || !result || !['demo', 'login', 'authenticated'].includes(result.mode)) {
    throw new Error(typeof result?.error === 'string' ? result.error : '无法连接账号服务，请重试。')
  }
  return result
}

export function refreshSession() {
  if (mutating) return
  if (refresh) return refresh
  const version = generation
  refresh = sessionRequest().then(value => {
    if (version !== generation) return
    session.value = value
    sessionError.value = ''
  }).catch(error => {
    if (!session.value) sessionError.value = error instanceof TypeError || error instanceof DOMException
      ? '无法连接账号服务，请重试。' : error.message
  }).finally(() => { refresh = undefined })
  return refresh
}

export async function updateSession(path: '/setup' | '/login' | '/logout' | '/password', input: object) {
  if (mutating) throw new Error('请等待账号操作完成。')
  mutating = true
  generation += 1
  try {
    session.value = await sessionRequest(path, input)
    return session.value
  } finally {
    mutating = false
  }
}

export async function apiFetch(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  const csrf = session.value?.csrfToken
  if (path.startsWith('/api/') && csrf && init.method && !['GET', 'HEAD'].includes(init.method.toUpperCase())) {
    headers.set('X-CSRF-Token', csrf)
  }
  const response = await fetch(path, { ...init, headers })
  if (path.startsWith('/api/') && (response.status === 401 || response.status === 403) && session.value?.mode === 'authenticated') {
    void refreshSession()
  }
  return response
}
