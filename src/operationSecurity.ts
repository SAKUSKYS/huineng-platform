import { apiFetch } from './session'

export type VerificationMethod = 'password' | 'sms'
export type Verification =
  | { method: 'password'; password: string }
  | { method: 'sms'; challengeId: string; code: string }
export type SecuritySummary = {
  passwordSet: boolean
  phone: string
  smsReady: boolean
  method: VerificationMethod
}
type MessageTemplate = { body: string; subject?: string; signature?: string; templateId?: string }
type Templates = Record<'controlSms' | 'alarmSms' | 'recoverySms' | 'alarmEmail' | 'recoveryEmail', MessageTemplate>
export type TemplateCandidate = {
  revision: number
  templates: Templates
  confirmation: string
  controlChanged: boolean
}
export type SecurityProfile = SecuritySummary & {
  canManage: boolean
  canConfigure: boolean
  loginRequired: boolean
  templateRevision: number
  templateSource: boolean
  templates: Templates
  candidate?: TemplateCandidate
  challengeId?: string
  expiresIn?: number
}

type Operation = { pointId: string; expected: number; target: number; reason: string; requestId: string }
type CurrentProof = { currentChallengeId: string; currentCode: string } | { currentChallengeId?: never; currentCode?: never }
export type SecurityAction =
  | { action: 'password'; currentPassword: string; newPassword: string }
  | { action: 'currentSend' }
  | ({ action: 'bindSend'; phone: string; password: string } & CurrentProof)
  | { action: 'bind'; challengeId: string; code: string }
  | ({ action: 'method'; method: VerificationMethod; password: string } & CurrentProof)
  | { action: 'syncPreview' }
  | { action: 'sync'; confirmation: string; confirmControl: boolean }
  | ({ action: 'controlSend' } & Operation)

export async function securityRequest(input?: SecurityAction): Promise<SecurityProfile> {
  const response = await apiFetch('/api/operation-security', {
    method: input ? 'POST' : 'GET', redirect: 'error', cache: 'no-store',
    headers: input ? { 'Content-Type': 'application/json', 'X-Role': 'operator' } : { 'X-Role': 'operator' },
    signal: AbortSignal.timeout(12000), body: input && JSON.stringify(input),
  })
  const profile = await response.json().catch(() => null)
  if (!response.ok) throw new Error(typeof profile?.error === 'string' ? profile.error : '操作验证服务暂不可用。')
  if (!profile || !['password', 'sms'].includes(profile.method) || typeof profile.passwordSet !== 'boolean'
    || !profile.templates || typeof profile.canConfigure !== 'boolean' || typeof profile.canManage !== 'boolean')
    throw new Error('验证设置不完整，请重新读取。')
  if (input && ['bindSend', 'currentSend', 'controlSend'].includes(input.action) && (!profile.challengeId || !(profile.expiresIn > 0)))
    throw new Error('未收到有效的短信发送回执。')
  if (input?.action === 'syncPreview') {
    const candidate = profile.candidate
    if (!candidate || !Number.isSafeInteger(candidate.revision) || candidate.revision < profile.templateRevision ||
        typeof candidate.controlChanged !== 'boolean' || !/^[a-f0-9]{64}$/.test(candidate.confirmation) ||
        !Object.keys(profile.templates).every(key => typeof candidate.templates?.[key]?.body === 'string'))
      throw new Error('服务平台模板预览不完整，请重新核对。')
  }
  return profile
}

export function securityMessage(error: unknown) {
  return error instanceof Error && !(error instanceof TypeError || error instanceof DOMException)
    ? error.message : '暂时无法连接验证服务，请稍后重试。'
}
