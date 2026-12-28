import { modelFetch, readJsonLimited } from '@aris/contracts/model-egress'
import type { Env } from '../env.ts'
import { pollDevice, refreshForm, startDevice } from './device-flow.ts'
import { PlanReloginNeeded, type PlanDriver, type PlanToken } from './types.ts'

/** Client công khai của Grok CLI, cách xAI công bố cho OpenCode (x.ai/news/grok-opencode). Tự xưng tên thật ở `referrer` và `User-Agent`. */
const CLIENT_ID = 'b1a00492-073a-47ea-816f-4c329264a828'
const SCOPE = 'openid profile email offline_access grok-cli:access api:access'
const DEFAULT_TTL_SECONDS = 3600
/** /models của xAI không nói context. Thấp hơn thật, chỉ làm nén ngữ cảnh sớm hơn. */
const CONTEXT_WINDOW = 256_000

const subOf = (jwt: unknown): string | null => {
  if (typeof jwt !== 'string') return null
  try {
    const sub = JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8')).sub
    return typeof sub === 'string' && sub ? sub : null
  } catch { return null }
}

function tokenOf(j: Record<string, unknown>, prev?: PlanToken): PlanToken {
  const refresh = typeof j.refresh_token === 'string' ? j.refresh_token : prev?.refresh
  if (!refresh) throw new Error('xAI không trả refresh token')
  const ttl = typeof j.expires_in === 'number' && j.expires_in > 0 ? j.expires_in : DEFAULT_TTL_SECONDS
  // Không đọc được tài khoản thì coi như một tài khoản: mỗi người chỉ có một thẻ SuperGrok, đăng nhập lại là cập nhật thẻ đó.
  const accountId = subOf(j.id_token) ?? subOf(j.access_token) ?? prev?.accountId ?? 'supergrok'
  return { access: String(j.access_token), refresh, expires: Date.now() + ttl * 1000, accountId }
}

export const supergrok: PlanDriver = {
  id: 'supergrok', name: 'SuperGrok', vendor: 'xAI',
  enabled: (env) => env.supergrokSignin,
  baseUrl: (env) => env.xaiBaseUrl,
  label: () => 'SuperGrok',
  start: (env) => startDevice(env, { url: `${env.xaiAuthUrl}/oauth2/device/code`, vendor: 'xAI', ttlSeconds: 900, form: { client_id: CLIENT_ID, scope: SCOPE, referrer: 'aris' } }),
  poll: async (env, device) => {
    const j = await pollDevice(env, { url: `${env.xaiAuthUrl}/oauth2/token`, clientId: CLIENT_ID, device, vendor: 'xAI' })
    return j && tokenOf(j)
  },
  refresh: async (env, token) => tokenOf(await refreshForm(env, { url: `${env.xaiAuthUrl}/oauth2/token`, vendor: 'xAI', form: { grant_type: 'refresh_token', client_id: CLIENT_ID, refresh_token: token.refresh } }), token),
  models: async (env, baseUrl, token) => {
    const res = await modelFetch(`${baseUrl.replace(/\/$/, '')}/models`, { headers: { ...supergrok.headers(token), accept: 'application/json' }, signal: AbortSignal.timeout(30_000) }, env.modelEgress)
    if (res.status === 401 || res.status === 403) throw new PlanReloginNeeded()
    if (!res.ok) throw new Error(`xAI trả ${res.status} khi lấy danh sách model`)
    const j = await readJsonLimited<{ data?: Array<{ id?: string }> }>(res as never)
    // Gói chỉ mở chat: bỏ model ảnh và video trong danh sách.
    return (j.data ?? []).filter((m) => m.id?.startsWith('grok-') && !/imag|video/.test(m.id)).map((m) => ({ id: m.id!, contextWindow: CONTEXT_WINDOW, image: false }))
  },
  headers: (token) => ({ authorization: `Bearer ${token.access}`, 'content-type': 'application/json', 'User-Agent': 'aris/1.0' }),
}
