import type { ZaloOaConf } from '../env.ts'

/** Lỗi Zalo: chỉ mã số. code -1, status 0: lỗi mạng. */
export class ZaloError extends Error { constructor(public code: number, public status: number) { super(`zalo ${code}`); this.name = 'ZaloError' } }
/** Mã lỗi OAuth Zalo nghĩa là mã làm mới không dùng được nữa (sai/hết hạn/bị thu hồi) → kênh mất kết nối. Theo tài liệu lúc viết; kiểm thật Task 11. */
export const ZALO_REFRESH_DEAD: readonly number[] = [-14014]
export interface ZaloTokens { accessToken: string; refreshToken: string; accessExpiresAt: Date }

export function zaloPermissionUrl(c: ZaloOaConf, p: { redirectUri: string; state: string; challenge: string }): string {
  const u = new URL(`${c.oauthUrl}/oa/permission`)
  for (const [k, v] of Object.entries({ app_id: c.appId, redirect_uri: p.redirectUri, code_challenge: p.challenge, state: p.state })) u.searchParams.set(k, v)
  return u.toString()
}

/** POST <oauth>/oa/access_token, header secret_key, thân form. Mã truy cập ~25 giờ (expires_in giây), mã làm mới dùng một lần. */
async function tokenCall(c: ZaloOaConf, form: Record<string, string>, now: Date): Promise<ZaloTokens> {
  let r: Response
  try {
    r = await fetch(`${c.oauthUrl}/oa/access_token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', secret_key: c.appSecret },
      body: new URLSearchParams({ app_id: c.appId, ...form }).toString(), redirect: 'error', signal: AbortSignal.timeout(20_000) })
  } catch { throw new ZaloError(-1, 0) }
  const j = await r.json().catch(() => null) as { access_token?: unknown; refresh_token?: unknown; expires_in?: string | number; error?: unknown } | null
  if (!r.ok || typeof j?.access_token !== 'string' || !j.access_token || typeof j.refresh_token !== 'string' || !j.refresh_token) throw new ZaloError(typeof j?.error === 'number' ? j.error : -1, r.status || 200)
  const sec = Number(j.expires_in ?? 90_000)
  return { accessToken: j.access_token, refreshToken: j.refresh_token, accessExpiresAt: new Date(now.getTime() + (Number.isFinite(sec) && sec > 0 ? sec : 90_000) * 1000) }
}
export const zaloExchange = (c: ZaloOaConf, p: { code: string; verifier: string; now: Date }) => tokenCall(c, { code: p.code, grant_type: 'authorization_code', code_verifier: p.verifier }, p.now)
export const zaloRefresh = (c: ZaloOaConf, p: { refreshToken: string; now: Date }) => tokenCall(c, { refresh_token: p.refreshToken, grant_type: 'refresh_token' }, p.now)

export async function zaloOaInfo(c: { apiUrl: string }, accessToken: string): Promise<{ oaId: string; name: string }> {
  let r: Response
  try { r = await fetch(`${c.apiUrl}/v2.0/oa/getoa`, { headers: { access_token: accessToken }, redirect: 'error', signal: AbortSignal.timeout(20_000) }) } catch { throw new ZaloError(-1, 0) }
  const j = await r.json().catch(() => null) as { error?: unknown; data?: { oa_id?: string | number; name?: string } } | null
  if (!j || j.error || !j.data?.oa_id) throw new ZaloError(typeof j?.error === 'number' ? j.error : -1, r.status)
  return { oaId: String(j.data.oa_id), name: (typeof j.data.name === 'string' && j.data.name) || 'Zalo OA' }
}
