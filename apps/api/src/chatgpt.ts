import { createHash } from 'node:crypto'
import { modelFetch, readJsonLimited } from '@aris/contracts/model-egress'
import type { Env } from './env.ts'
import { InvalidGrant, PlanReloginNeeded, type PlanDriver, type PlanModel, type PlanStart, type PlanToken } from './plans/types.ts'

/** Client công khai của Codex. Số đo thật ở docs/design/goi-chatgpt/ghi-chep-do.md. */
const CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann'
const CODEX_CLIENT_VERSION = '0.160.0'
const JWT_AUTH_CLAIM = 'https://api.openai.com/auth'
const DEVICE_CODE_TTL_SECONDS = 15 * 60

export interface PlanUsage { shortPercent: number; shortResetAt: number; weekPercent: number; weekResetAt: number }

function claimsOf(jwt: string): Record<string, any> | null {
  try { return JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8')) } catch { return null }
}
const accountIdOf = (access: string): string | null => {
  const id = claimsOf(access)?.[JWT_AUTH_CLAIM]?.chatgpt_account_id
  return typeof id === 'string' && id ? id : null
}
/** Băm id tài khoản để nhận ra đăng nhập lại cùng tài khoản. */
export const accountRefOf = (accountId: string) => createHash('sha256').update(accountId).digest('hex')

/** Tên thẻ theo gói trong token: ChatGPT Plus, ChatGPT Pro; không đọc được thì chỉ ChatGPT. */
export function planLabelOf(access: string): string {
  const plan = claimsOf(access)?.[JWT_AUTH_CLAIM]?.chatgpt_plan_type
  return typeof plan === 'string' && plan ? `ChatGPT ${plan[0].toUpperCase()}${plan.slice(1)}` : 'ChatGPT'
}

export function chatgptHeaders(token: PlanToken): Record<string, string> {
  return {
    authorization: `Bearer ${token.access}`, 'chatgpt-account-id': token.accountId, 'OpenAI-Beta': 'responses=experimental',
    accept: 'text/event-stream', 'content-type': 'application/json', originator: 'aris', 'User-Agent': 'aris/1.0',
  }
}

const textOf = (content: unknown): string => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.map((p) => (typeof p?.text === 'string' ? p.text : '')).filter(Boolean).join('\n') : '')

/** Runner gửi Responses thường; backend gói từ chối một số trường (đã đo 400) và cần lịch sử suy luận mã hoá để vòng tool chạy tiếp. */
export function chatgptRequest(body: Record<string, unknown>, model: string): Record<string, unknown> {
  const { temperature: _t, top_p: _p, metadata: _m, user: _u, service_tier: _s, safety_identifier: _i, max_output_tokens: _o, ...rest } = body
  const input = Array.isArray(rest.input) ? rest.input as Array<Record<string, unknown>> : []
  const first = input[0]
  const lifted = first && (first.role === 'system' || first.role === 'developer') ? textOf(first.content) : ''
  return {
    ...rest, model, store: false, stream: true, include: ['reasoning.encrypted_content'],
    input: lifted ? input.slice(1) : input,
    ...(lifted ? { instructions: lifted } : {}),
  }
}

export function planUsageOf(headers: Headers): PlanUsage | null {
  const num = (k: string) => Number(headers.get(k))
  const short = headers.get('x-codex-primary-used-percent'), week = headers.get('x-codex-secondary-used-percent')
  if (short === null || week === null) return null
  return { shortPercent: Number(short), shortResetAt: num('x-codex-primary-reset-at'), weekPercent: Number(week), weekResetAt: num('x-codex-secondary-reset-at') }
}

async function tokenRequest(env: Env, form: Record<string, string>): Promise<PlanToken> {
  const res = await modelFetch(`${env.chatgptAuthUrl}/oauth/token`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString(), signal: AbortSignal.timeout(30_000),
  }, env.modelEgress)
  const j = await readJsonLimited<{ access_token?: string; refresh_token?: string; expires_in?: number; error?: unknown }>(res as never).catch(() => ({} as { access_token?: string; refresh_token?: string; expires_in?: number; error?: unknown }))
  if (!res.ok) {
    const code = typeof j.error === 'string' ? j.error : (j.error as { code?: string } | undefined)?.code
    if (res.status === 400 || res.status === 401 || code === 'invalid_grant') throw new InvalidGrant()
    throw new Error(`OpenAI trả ${res.status} khi đổi token`)
  }
  if (!j.access_token) throw new Error('OpenAI không trả token')
  const accountId = accountIdOf(j.access_token)
  if (!accountId) throw new Error('Token không có tài khoản ChatGPT')
  return { access: j.access_token, refresh: j.refresh_token ?? form.refresh_token ?? '', expires: Date.now() + (j.expires_in ?? 3600) * 1000, accountId }
}

async function startDeviceCode(env: Env): Promise<PlanStart> {
  const res = await modelFetch(`${env.chatgptAuthUrl}/api/accounts/deviceauth/usercode`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_id: CLIENT_ID }), signal: AbortSignal.timeout(30_000),
  }, env.modelEgress)
  if (!res.ok) throw new Error(`OpenAI trả ${res.status} khi lấy mã`)
  const j = await readJsonLimited<{ device_auth_id?: string; user_code?: string }>(res as never)
  if (!j.device_auth_id || !j.user_code) throw new Error('OpenAI không trả mã')
  return { device: { deviceAuthId: j.device_auth_id, userCode: j.user_code }, userCode: j.user_code, verificationUrl: `${env.chatgptAuthUrl}/codex/device`, expiresInSeconds: DEVICE_CODE_TTL_SECONDS }
}

/** null: người dùng chưa xác nhận. */
async function pollDeviceCode(env: Env, device: Record<string, string>): Promise<PlanToken | null> {
  const res = await modelFetch(`${env.chatgptAuthUrl}/api/accounts/deviceauth/token`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ device_auth_id: device.deviceAuthId, user_code: device.userCode }), signal: AbortSignal.timeout(30_000),
  }, env.modelEgress)
  if (res.status === 403 || res.status === 404) return null
  const j = await readJsonLimited<{ authorization_code?: string; code_verifier?: string; error?: { code?: string } | string }>(res as never).catch(() => ({} as { authorization_code?: string; code_verifier?: string; error?: { code?: string } | string }))
  const code = typeof j.error === 'string' ? j.error : j.error?.code
  if (code === 'deviceauth_authorization_pending' || code === 'slow_down') return null
  if (!res.ok || !j.authorization_code || !j.code_verifier) throw new Error('OpenAI từ chối đăng nhập')
  return tokenRequest(env, { grant_type: 'authorization_code', client_id: CLIENT_ID, code: j.authorization_code, code_verifier: j.code_verifier, redirect_uri: `${env.chatgptAuthUrl}/deviceauth/callback` })
}

/** Model tài khoản được dùng; chỉ giữ model hãng cho hiện. */
async function chatgptModels(env: Env, baseUrl: string, token: PlanToken): Promise<PlanModel[]> {
  const res = await modelFetch(`${baseUrl.replace(/\/$/, '')}/models`, {
    headers: { ...chatgptHeaders(token), accept: 'application/json' }, signal: AbortSignal.timeout(30_000),
  }, env.modelEgress, `client_version=${CODEX_CLIENT_VERSION}`)
  if (res.status === 401 || res.status === 403) throw new PlanReloginNeeded()
  if (!res.ok) throw new Error(`OpenAI trả ${res.status} khi lấy danh sách model`)
  const j = await readJsonLimited<{ models?: Array<{ slug?: string; context_window?: number; visibility?: string; input_modalities?: string[] }> }>(res as never)
  return (j.models ?? []).filter((m) => m.slug && m.visibility === 'list').map((m) => ({ id: m.slug!, contextWindow: m.context_window ?? 272000, image: !!m.input_modalities?.includes('image') }))
}

export const chatgpt: PlanDriver = {
  id: 'chatgpt', name: 'ChatGPT', vendor: 'OpenAI',
  enabled: (env) => env.chatgptSignin,
  baseUrl: (env) => env.chatgptBaseUrl,
  label: (token) => planLabelOf(token.access),
  start: startDeviceCode,
  poll: pollDeviceCode,
  models: chatgptModels,
  refresh: (env, token) => tokenRequest(env, { grant_type: 'refresh_token', refresh_token: token.refresh, client_id: CLIENT_ID }),
  headers: chatgptHeaders,
}
