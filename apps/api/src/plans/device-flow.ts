import { modelFetch, readJsonLimited } from '@aris/contracts/model-egress'
import type { Env } from '../env.ts'
import { InvalidGrant, trustedUrl, type PlanDevice, type PlanStart } from './types.ts'

interface FlowForm { url: string; form: Record<string, string>; vendor: string; signal?: AbortSignal }

type Json = Record<string, unknown>
async function postForm(env: Env, o: FlowForm): Promise<{ status: number; ok: boolean; body: Json }> {
  const res = await modelFetch(o.url, {
    method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'User-Agent': 'aris/1.0' },
    body: new URLSearchParams(o.form).toString(), signal: AbortSignal.timeout(30_000),
  }, env.modelEgress)
  const body = await readJsonLimited<Json>(res as never).catch(() => ({} as Json))
  return { status: res.status, ok: res.ok, body }
}

/** Bước đầu của RFC 8628. */
export async function startDevice(env: Env, o: { url: string; form: Record<string, string>; vendor: string; ttlSeconds: number }): Promise<PlanStart> {
  const { ok, status, body } = await postForm(env, o)
  if (!ok) throw new Error(`${o.vendor} trả ${status} khi lấy mã`)
  if (typeof body.device_code !== 'string' || typeof body.user_code !== 'string') throw new Error(`${o.vendor} không trả mã`)
  return {
    device: { deviceCode: body.device_code }, userCode: body.user_code,
    verificationUrl: trustedUrl(body.verification_uri ?? body.verification_url, o.vendor),
    expiresInSeconds: typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : o.ttlSeconds,
  }
}

/** Hỏi token: null là người dùng chưa xác nhận. GitHub trả 200 kèm `error`, xAI trả 400 kèm `error`; cả hai đều xét `error` trước. */
export async function pollDevice(env: Env, o: { url: string; clientId: string; device: PlanDevice; vendor: string }): Promise<Json | null> {
  const { ok, status, body } = await postForm(env, { url: o.url, vendor: o.vendor, form: { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', client_id: o.clientId, device_code: o.device.deviceCode! } })
  if (body.error === 'authorization_pending' || body.error === 'slow_down') return null
  if (body.error === 'access_denied' || body.error === 'authorization_denied') throw new Error('Bạn đã từ chối đăng nhập.')
  if (body.error === 'expired_token') throw new Error('Mã này đã hết hạn. Lấy mã mới để thử lại.')
  if (!ok || typeof body.access_token !== 'string') throw new Error(`${o.vendor} trả ${status} khi đổi token`)
  return body
}

export async function refreshForm(env: Env, o: { url: string; form: Record<string, string>; vendor: string }): Promise<Json> {
  const { ok, status, body } = await postForm(env, o)
  if (status === 400 || status === 401 || body.error === 'invalid_grant') throw new InvalidGrant()
  if (!ok || typeof body.access_token !== 'string') throw new Error(`${o.vendor} trả ${status} khi làm mới token`)
  return body
}
