import { modelFetch, readJsonLimited } from '@aris/contracts/model-egress'
import type { Env } from '../env.ts'
import { pollDevice, startDevice } from './device-flow.ts'
import { InvalidGrant, PlanReloginNeeded, type PlanDriver, type PlanToken } from './types.ts'

/**
 * Client của GitHub Copilot. Hai lớp token: OAuth của GitHub sống lâu (lưu ở `refresh`), đổi lấy token Copilot ngắn hạn (lưu ở `access`).
 * API nội bộ, chưa chạy thật. Không gửi `Copilot-Integration-Id: vscode-chat` hay Editor-Version giả VS Code: hãng đòi thì đường này đóng,
 * dùng CLI của GitHub thay. Vì vậy mặc định tắt (ARIS_COPILOT_SIGNIN=1 mới bật).
 */
const CLIENT_ID = 'Iv1.b507a08c87ecfe98'
const NOT_SUBSCRIBED = 'Tài khoản GitHub này chưa có gói Copilot.'
const CONTEXT_WINDOW = 128_000

const githubHeaders = (oauth: string) => ({ authorization: `token ${oauth}`, accept: 'application/json', 'User-Agent': 'aris/1.0' })

async function exchange(env: Env, oauth: string, accountId: string): Promise<PlanToken> {
  const res = await modelFetch(`${env.githubApiUrl}/copilot_internal/v2/token`, { headers: githubHeaders(oauth), signal: AbortSignal.timeout(30_000) }, env.modelEgress)
  if (res.status === 401) throw new InvalidGrant()
  if (res.status === 403 || res.status === 404) throw new Error(NOT_SUBSCRIBED)
  if (!res.ok) throw new Error(`GitHub trả ${res.status} khi đổi token Copilot`)
  const j = await readJsonLimited<{ token?: string; expires_at?: number }>(res as never)
  if (!j.token) throw new Error('GitHub không trả token Copilot')
  return { access: j.token, refresh: oauth, expires: (j.expires_at ?? Math.floor(Date.now() / 1000) + 1500) * 1000, accountId }
}

async function githubUserId(env: Env, oauth: string): Promise<string> {
  const res = await modelFetch(`${env.githubApiUrl}/user`, { headers: githubHeaders(oauth), signal: AbortSignal.timeout(30_000) }, env.modelEgress)
  if (!res.ok) throw new Error(`GitHub trả ${res.status} khi đọc tài khoản`)
  const j = await readJsonLimited<{ id?: number }>(res as never)
  if (!j.id) throw new Error('GitHub không trả tài khoản')
  return String(j.id)
}

export const copilot: PlanDriver = {
  id: 'copilot', name: 'GitHub Copilot', vendor: 'GitHub',
  enabled: (env) => env.copilotSignin,
  baseUrl: (env) => env.copilotBaseUrl,
  label: () => 'GitHub Copilot',
  start: (env) => startDevice(env, { url: `${env.githubUrl}/login/device/code`, vendor: 'GitHub', ttlSeconds: 900, form: { client_id: CLIENT_ID, scope: 'read:user' } }),
  poll: async (env, device) => {
    const j = await pollDevice(env, { url: `${env.githubUrl}/login/oauth/access_token`, clientId: CLIENT_ID, device, vendor: 'GitHub' })
    if (!j) return null
    const oauth = String(j.access_token)
    return exchange(env, oauth, await githubUserId(env, oauth))
  },
  refresh: (env, token) => exchange(env, token.refresh, token.accountId),
  models: async (env, baseUrl, token) => {
    const res = await modelFetch(`${baseUrl.replace(/\/$/, '')}/models`, { headers: { ...copilot.headers(token), accept: 'application/json' }, signal: AbortSignal.timeout(30_000) }, env.modelEgress)
    if (res.status === 401) throw new PlanReloginNeeded()
    if (!res.ok) throw new Error(`GitHub trả ${res.status} khi lấy danh sách model`)
    const j = await readJsonLimited<{ data?: Array<{ id?: string; model_picker_enabled?: boolean; capabilities?: { type?: string; limits?: { max_context_window_tokens?: number }; supports?: { tool_calls?: boolean } } }> }>(res as never)
    return (j.data ?? []).filter((m) => m.id && m.capabilities?.type === 'chat' && m.model_picker_enabled !== false && m.capabilities.supports?.tool_calls !== false)
      .map((m) => ({ id: m.id!, contextWindow: m.capabilities?.limits?.max_context_window_tokens ?? CONTEXT_WINDOW, image: false }))
  },
  headers: (token) => ({ authorization: `Bearer ${token.access}`, 'content-type': 'application/json', 'Editor-Version': 'aris/1.0', 'User-Agent': 'aris/1.0' }),
}
