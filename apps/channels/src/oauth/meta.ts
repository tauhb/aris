import { createHmac } from 'node:crypto'
import type { MetaConf } from '../env.ts'

/** Lỗi Graph: chỉ mã số (không thông điệp gốc: có thể chứa dữ liệu). code -1, status 0: lỗi mạng. */
export class MetaError extends Error {
  constructor(public code: number, public subcode: number | null, public status: number) { super(`meta ${code}${subcode ? `/${subcode}` : ''}`); this.name = 'MetaError' }
}
export interface MetaPageInfo { id: string; name: string; token: string; tasks: string[]; ig: { id: string; username: string } | null }
export const META_SCOPES = ['pages_show_list', 'pages_messaging', 'pages_manage_metadata', 'instagram_basic', 'instagram_manage_messages', 'business_management']

export function metaDialogUrl(c: MetaConf, p: { redirectUri: string; state: string }): string {
  const u = new URL(c.dialogUrl)
  for (const [k, v] of Object.entries({ client_id: c.appId, redirect_uri: p.redirectUri, state: p.state, response_type: 'code', scope: META_SCOPES.join(',') })) u.searchParams.set(k, v)
  return u.toString()
}

/**
 * Gọi Graph. Token/secret đi trong query (cách Graph nhận); URL không bao giờ vào log hay lỗi. Không theo chuyển hướng, hạn 20 giây.
 * Có appSecret và access_token thì kèm appsecret_proof (HMAC-SHA256 của token bằng secret app): chạy được cả khi app bật "Require App Secret".
 */
export function metaGraph(c: { graphUrl: string; appId?: string; appSecret?: string }) {
  const call = async <T>(method: 'GET' | 'POST' | 'DELETE', path: string, query: Record<string, string>, body?: unknown): Promise<T> => {
    const u = new URL(`${c.graphUrl}${path}`)
    for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v)
    if (c.appSecret && query.access_token) u.searchParams.set('appsecret_proof', createHmac('sha256', c.appSecret).update(query.access_token).digest('hex'))
    let r: Response
    try {
      r = await fetch(u, { method, headers: body ? { 'content-type': 'application/json' } : {}, ...(body ? { body: JSON.stringify(body) } : {}), redirect: 'error', signal: AbortSignal.timeout(20_000) })
    } catch { throw new MetaError(-1, null, 0) }
    const j = await r.json().catch(() => null) as ({ error?: { code?: number; error_subcode?: number } } & Record<string, unknown>) | null
    if (!r.ok || !j || j.error) throw new MetaError(typeof j?.error?.code === 'number' ? j.error.code : -1, typeof j?.error?.error_subcode === 'number' ? j.error.error_subcode : null, r.status)
    return j as T
  }
  const app = () => ({ client_id: c.appId ?? '', client_secret: c.appSecret ?? '' })
  const token = (j: { access_token?: unknown }) => { if (typeof j.access_token !== 'string' || !j.access_token) throw new MetaError(-1, null, 200); return j.access_token }
  return {
    call,
    exchange: async (code: string, redirectUri: string) => token(await call<{ access_token?: unknown }>('GET', '/oauth/access_token', { ...app(), redirect_uri: redirectUri, code })),
    longLived: async (short: string) => token(await call<{ access_token?: unknown }>('GET', '/oauth/access_token', { ...app(), grant_type: 'fb_exchange_token', fb_exchange_token: short })),
    async pages(userToken: string): Promise<MetaPageInfo[]> {
      const j = await call<{ data?: Array<{ id: string | number; name?: string; access_token?: string; tasks?: string[]; instagram_business_account?: { id: string | number; username?: string } }> }>(
        'GET', '/me/accounts', { fields: 'id,name,access_token,tasks,instagram_business_account{id,username}', limit: '100', access_token: userToken })
      return (Array.isArray(j.data) ? j.data : []).filter((p) => typeof p.access_token === 'string' && p.access_token).map((p) => ({
        id: String(p.id), name: p.name ?? String(p.id), token: p.access_token!, tasks: Array.isArray(p.tasks) ? p.tasks : [],
        ig: p.instagram_business_account ? { id: String(p.instagram_business_account.id), username: p.instagram_business_account.username ?? '' } : null,
      }))
    },
    subscribe: (pageId: string, pageToken: string) => call('POST', `/${encodeURIComponent(pageId)}/subscribed_apps`, { subscribed_fields: 'messages,message_echoes', access_token: pageToken }),
    unsubscribe: (pageId: string, pageToken: string) => call('DELETE', `/${encodeURIComponent(pageId)}/subscribed_apps`, { access_token: pageToken }),
  }
}
