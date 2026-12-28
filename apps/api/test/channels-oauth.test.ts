import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema } from '@aris/db'
import { ChannelsError } from '../src/channels/client.ts'
import { oauthRedirectAllowed } from '../src/channels/oauth.ts'
import { oauthOriginsFromEnv } from '../src/env.ts'
import { setupChannels } from './channels-setup.ts'

let s: Awaited<ReturnType<typeof setupChannels>>
beforeAll(async () => { s = await setupChannels() })
afterAll(async () => { await s?.api.close() })
const page = async (path: string, cookie?: string, headers: Record<string, string> = {}) => {
  const r = await s.api.request(path, { headers: { ...(cookie ? { cookie } : {}), ...headers }, redirect: 'manual' })
  return { status: r.status, location: r.headers.get('location'), html: r.status === 302 ? '' : await r.text(), csp: r.headers.get('content-security-policy') }
}

test('start: chưa đăng nhập → trang báo lỗi; mở từ trang lạ → từ chối; Lan (chủ bot) → chuyển hướng tới URL của apps/channels', async () => {
  expect((await page(`/api/channels/oauth/meta/start?botId=${s.botId}`)).html).toContain('Bạn cần đăng nhập aris rồi bấm Nối lại.')
  expect((await page(`/api/channels/oauth/meta/start?botId=${s.botId}`, s.lanCookie, { 'sec-fetch-site': 'cross-site' })).html).toContain('Liên kết nối phải mở từ trong aris.')
  s.ch.next.oauthStart = () => ({ url: 'https://www.facebook.com/v21.0/dialog/oauth?state=x' })
  const r = await page(`/api/channels/oauth/meta/start?botId=${s.botId}`, s.lanCookie, { 'sec-fetch-site': 'same-origin' })
  expect(r).toMatchObject({ status: 302, location: 'https://www.facebook.com/v21.0/dialog/oauth?state=x' })
  expect(s.ch.calls.at(-1)).toEqual(['oauthStart', { provider: 'meta', userId: s.lanId, orgId: s.orgId, spaceId: s.spaceId, botId: s.botId }])
})

test('start: Minh không quản bot → lỗi quyền; nối lại chỉ người nối, đúng nhà cung cấp; provider lạ → 404', async () => {
  const minhCookie = s.minhCookie
  expect((await page(`/api/channels/oauth/meta/start?botId=${s.botId}`, minhCookie)).html).toContain('Chỉ chủ bot hoặc quản trị mới đặt bot này trả lời khách')
  const zo = await s.seedChannel('zo1', 'zalo_oa')
  await s.api.deps.systemDb.insert(schema.channelMember).values({ channelId: zo, userId: s.minhId, orgId: s.orgId, addedBy: s.lanId })
  expect((await page(`/api/channels/oauth/zalo/start?channelId=${zo}`, minhCookie)).html).toContain('Chỉ người nối kênh sửa được')
  expect((await page(`/api/channels/oauth/meta/start?channelId=${zo}`, s.lanCookie)).html).toContain('Kênh này không nối bằng đăng nhập này')
  await page(`/api/channels/oauth/zalo/start?channelId=${zo}`, s.lanCookie)
  expect(s.ch.calls.at(-1)).toEqual(['oauthStart', { provider: 'zalo', userId: s.lanId, orgId: s.orgId, spaceId: s.spaceId, channelId: zo }])
  expect((await page('/api/channels/oauth/google/start', s.lanCookie)).status).toBe(404)
})

test('callback: chuyển code + state (không lộ ra trang), trả kết quả cho cửa sổ cha đúng origin rồi đóng; CSP có nonce', async () => {
  s.ch.next.oauthCallback = () => ({ status: 'pages', oauthId: 'oa-1' })
  const r = await page('/api/channels/oauth/meta/callback?code=CODE-BI-MAT&state=STATE-BI-MAT', s.lanCookie)
  expect(s.ch.calls.at(-1)).toEqual(['oauthCallback', { provider: 'meta', userId: s.lanId, state: 'STATE-BI-MAT', code: 'CODE-BI-MAT' }])
  expect(r.html).toContain('"type":"aris-channel-oauth"'); expect(r.html).toContain('"oauthId":"oa-1"'); expect(r.html).toContain('"http://localhost:3100"')
  expect(r.html).not.toContain('CODE-BI-MAT'); expect(r.html).not.toContain('STATE-BI-MAT')
  expect(r.csp).toMatch(/script-src 'nonce-[A-Za-z0-9_-]+'/)
  // Huỷ đăng nhập: không có code, apps/channels trả cancelled.
  s.ch.next.oauthCallback = () => ({ status: 'cancelled' })
  expect((await page('/api/channels/oauth/meta/callback?error=access_denied&state=S', s.lanCookie)).html).toContain('"status":"cancelled"')
  expect(s.ch.calls.at(-1)).toEqual(['oauthCallback', { provider: 'meta', userId: s.lanId, state: 'S' }])
})

test('RPC: providers, oauthPages, oauthConnect đi kèm userId của người gọi; lỗi apps/channels hiện nguyên câu', async () => {
  expect(await s.lan.channels.providers()).toEqual({ meta: true, zalo: false })
  await s.lan.channels.oauthPages({ oauthId: 'oa-1' })
  expect(s.ch.calls.at(-1)).toEqual(['oauthPages', { oauthId: 'oa-1', userId: s.lanId }])
  await s.lan.channels.oauthConnect({ oauthId: 'oa-1', pages: ['1001'], instagram: ['17841400000000001'] })
  expect(s.ch.calls.at(-1)).toEqual(['oauthConnect', { oauthId: 'oa-1', userId: s.lanId, pages: ['1001'], instagram: ['17841400000000001'] }])
  s.ch.next.oauthPages = () => { throw new ChannelsError('BAD_STATE', 'Liên kết đăng nhập không hợp lệ hoặc đã hết hạn. Bấm Nối lại.') }
  await expect(s.lan.channels.oauthPages({ oauthId: 'x' })).rejects.toMatchObject({ message: 'Liên kết đăng nhập không hợp lệ hoặc đã hết hạn. Bấm Nối lại.' })
})

test('review M1: chỉ chuyển hướng tới trang đăng nhập của đúng nhà cung cấp (https; loopback http chỉ khi env trỏ máy giả)', async () => {
  for (const url of ['https://evil.example/dialog/oauth', 'http://www.facebook.com/v21.0/dialog/oauth', 'https://oauth.zaloapp.com/v4/oa/permission', 'javascript:alert(1)', 'https://u:p@www.facebook.com/x']) {
    s.ch.next.oauthStart = () => ({ url })
    const r = await page(`/api/channels/oauth/meta/start?botId=${s.botId}`, s.lanCookie)
    expect(r.status).toBe(200); expect(r.location).toBeNull(); expect(r.html).toContain('Có lỗi khi nối. Bấm Nối lại sau ít phút.')
  }
  s.ch.next.oauthStart = () => ({ url: 'https://www.facebook.com/v21.0/dialog/oauth?state=y' })
  expect((await page(`/api/channels/oauth/meta/start?botId=${s.botId}`, s.lanCookie)).status).toBe(302)
  const def = oauthOriginsFromEnv({})
  expect(oauthRedirectAllowed(def, 'zalo', 'https://oauth.zaloapp.com/v4/oa/permission?app_id=1')).toBe(true)
  expect(oauthRedirectAllowed(def, 'zalo', 'http://127.0.0.1:5555/v4/oa/permission')).toBe(false)
  const e2e = oauthOriginsFromEnv({ ARIS_ZALO_OAUTH_URL: 'http://127.0.0.1:5555/v4', ARIS_META_DIALOG_URL: 'http://evil.example/dialog' })
  expect(oauthRedirectAllowed(e2e, 'zalo', 'http://127.0.0.1:5555/v4/oa/permission')).toBe(true)
  expect(oauthRedirectAllowed(e2e, 'meta', 'http://evil.example/dialog')).toBe(false)
})

test('review M3: oauthConnect kiểm lại quyền đặt bot và quyền người nối lúc nối', async () => {
  const sys = s.api.deps.systemDb
  const row = (id: string, userId: string, o: { botId?: string; channelId?: string }) => ({ id, stateHash: `h-${id}`, provider: 'meta', userId, orgId: s.orgId, spaceId: s.spaceId, ...o, expiresAt: new Date(Date.now() + 600_000) })
  await sys.insert(schema.channelOAuth).values([row('oa-minh', s.minhId, { botId: s.botId }), row('oa-lan', s.lanId, { botId: s.botId })])
  const before = s.ch.calls.length
  await expect(s.minh.channels.oauthConnect({ oauthId: 'oa-minh', pages: ['1'], instagram: [] })).rejects.toMatchObject({ message: 'Chỉ chủ bot hoặc quản trị mới đặt bot này trả lời khách' })
  expect(s.ch.calls.length).toBe(before)
  await s.lan.channels.oauthConnect({ oauthId: 'oa-lan', pages: ['1'], instagram: [] })
  expect(s.ch.calls.at(-1)).toEqual(['oauthConnect', { oauthId: 'oa-lan', userId: s.lanId, pages: ['1'], instagram: [] }])
  // Bot bị lưu trữ sau khi bắt đầu: không nối nữa.
  await sys.insert(schema.channelOAuth).values(row('oa-lan2', s.lanId, { botId: s.botId }))
  await sys.update(schema.bot).set({ archivedAt: new Date() }).where(eq(schema.bot.id, s.botId))
  await expect(s.lan.channels.oauthConnect({ oauthId: 'oa-lan2', pages: ['1'], instagram: [] })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await sys.update(schema.bot).set({ archivedAt: null }).where(eq(schema.bot.id, s.botId))
  // Nối lại: lượt gắn kênh, người gọi không còn là người nối (kênh của Lan, lượt của Minh).
  const ms = await s.seedChannel('ms-oa', 'messenger')
  await sys.insert(schema.channelMember).values({ channelId: ms, userId: s.minhId, orgId: s.orgId, addedBy: s.lanId })
  await sys.insert(schema.channelOAuth).values(row('oa-minh2', s.minhId, { channelId: ms }))
  await expect(s.minh.channels.oauthConnect({ oauthId: 'oa-minh2', pages: ['1'], instagram: [] })).rejects.toMatchObject({ message: 'Chỉ người nối kênh sửa được' })
})

test('review cuối M7: start nhận mã lượt (bc), giữ trong cookie đường oauth; trang kết quả báo thêm qua BroadcastChannel đúng tên; mã sai dạng thì bỏ', async () => {
  const bc = 'AbCdEfGhIjKlMnOpQrSt_-12'
  s.ch.next.oauthStart = () => ({ url: 'https://www.facebook.com/v21.0/dialog/oauth?state=x' })
  const r = await s.api.request(`/api/channels/oauth/meta/start?botId=${s.botId}&bc=${bc}`, { headers: { cookie: s.lanCookie, 'sec-fetch-site': 'same-origin' }, redirect: 'manual' })
  expect(r.status).toBe(302)
  const set = r.headers.get('set-cookie') ?? ''
  expect(set).toContain(`aris_oauth_bc=${bc}`); expect(set).toMatch(/HttpOnly/i); expect(set).toMatch(/SameSite=Lax/i); expect(set).toContain('Path=/api/channels/oauth/')
  s.ch.next.oauthCallback = () => ({ status: 'pages', oauthId: 'oa-9' })
  const cb = await page('/api/channels/oauth/meta/callback?code=C&state=S', `${s.lanCookie}; aris_oauth_bc=${bc}`)
  expect(cb.html).toContain(`new BroadcastChannel("aris-channel-oauth:${bc}")`)
  expect(cb.html).toContain('window.opener.postMessage')
  // Lỗi ở start (chưa đăng nhập) cũng báo qua kênh của lượt.
  expect((await page(`/api/channels/oauth/meta/start?botId=${s.botId}&bc=${bc}`)).html).toContain(`aris-channel-oauth:${bc}`)
  // Mã sai dạng: không đặt cookie, không BroadcastChannel.
  const bad = await s.api.request(`/api/channels/oauth/meta/start?botId=${s.botId}&bc=%3Cx%3E`, { headers: { cookie: s.lanCookie }, redirect: 'manual' })
  expect(bad.headers.get('set-cookie') ?? '').not.toContain('aris_oauth_bc')
  expect((await page('/api/channels/oauth/meta/callback?code=C&state=S', `${s.lanCookie}; aris_oauth_bc=%3Cx%3E`)).html).not.toContain('BroadcastChannel')
})
