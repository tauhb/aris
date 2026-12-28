import { createHash } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { newWrappedSpaceKey, openChannelCredential, schema, sealChannelCredential } from '@aris/db'
import { startFakeMeta, startFakeZaloOa, type FakeMeta, type FakeZaloOa } from '@aris/testkit'
import { oauthCallback, oauthConnect, oauthPages, oauthStart } from '../src/oauth/flow.ts'
import { ZaloOaKeeper } from '../src/zalo-oa/keeper.ts'
import { lockZaloOa, ZaloOaTokens } from '../src/zalo-oa/tokens.ts'
import { internalApp } from '../src/server.ts'
import { loadChannel } from '../src/store.ts'
import { startHarness, type Harness } from './harness.ts'

let h: Harness, meta: FakeMeta, zo: FakeZaloOa
beforeAll(async () => {
  h = await startHarness(); meta = await startFakeMeta(); zo = await startFakeZaloOa()
  h.d.meta = { appId: meta.appId, appSecret: meta.appSecret, verifyToken: meta.verifyToken, graphUrl: meta.url, dialogUrl: meta.dialogUrl }
  h.d.zaloOa = { appId: zo.appId, appSecret: zo.appSecret, oauthUrl: zo.oauthUrl, apiUrl: zo.apiUrl }
  // Công ty khác (o2) để thử "đã nối ở nơi khác".
  await h.db.insert(schema.user).values({ id: 'tam', name: 'Tâm', email: 'tam@khac.vn' })
  await h.db.insert(schema.organization).values({ id: 'o2', name: 'Khác', slug: 'khac' })
  await h.db.insert(schema.space).values({ id: 'x1', orgId: 'o2', name: 'Bán', ownerId: 'tam' })
  await h.db.insert(schema.spaceKey).values({ spaceId: 'x1', orgId: 'o2', wrappedKey: newWrappedSpaceKey(h.master, 'x1') })
  await h.db.insert(schema.bot).values({ id: 'bx', orgId: 'o2', spaceId: 'x1', ownerId: 'tam', name: 'Khác' })
  // Lúc nối kiểm lại người nối còn ở công ty/space (M5): Lan chủ o1, Minh quản trị o1, Tâm chủ o2.
  await h.db.insert(schema.member).values([{ id: 'm-lan', organizationId: 'o1', userId: 'lan', role: 'owner' }, { id: 'm-minh', organizationId: 'o1', userId: 'minh', role: 'admin' },
    { id: 'm-tam', organizationId: 'o2', userId: 'tam', role: 'owner' }])
})
afterAll(async () => { await meta.close(); await zo.close(); await h.close() })

/** Đi trang đăng nhập giả như trình duyệt: trả tham số trên địa chỉ trả về. */
const login = async (url: string) => new URL((await fetch(url, { redirect: 'manual' })).headers.get('location')!).searchParams
const lan = { userId: 'lan', orgId: 'o1', spaceId: 's1' }
const metaLogin = async (o: { botId?: string; channelId?: string; who?: typeof lan } = { botId: 'b1' }) => {
  const { url } = await oauthStart(h.d, { provider: 'meta', ...(o.who ?? lan), ...(o.channelId ? { channelId: o.channelId } : { botId: o.botId ?? 'b1' }) })
  const q = await login(url)
  return { url, state: q.get('state')!, code: q.get('code') ?? undefined }
}

test('Meta start: chuyển tới đăng nhập đúng app, quyền, redirect; DB chỉ có băm state, sống 10 phút', async () => {
  const { url } = await oauthStart(h.d, { provider: 'meta', ...lan, botId: 'b1' })
  const u = new URL(url)
  expect(u.origin + u.pathname).toBe(meta.dialogUrl)
  expect(u.searchParams.get('client_id')).toBe(meta.appId)
  expect(u.searchParams.get('redirect_uri')).toBe('http://localhost:5190/api/channels/oauth/meta/callback')
  expect(u.searchParams.get('scope')).toBe('pages_show_list,pages_messaging,pages_manage_metadata,instagram_basic,instagram_manage_messages,business_management')
  const state = u.searchParams.get('state')!
  const [row] = await h.db.select().from(schema.channelOAuth).where(eq(schema.channelOAuth.userId, 'lan'))
  expect(row!.stateHash).toBe(createHash('sha256').update(state).digest('hex'))
  expect(JSON.stringify(row)).not.toContain(state)
  expect(row!.expiresAt.getTime() - h.now().getTime()).toBe(600_000)
})

test('state: sai người, dùng lại, hết hạn → BAD_STATE; huỷ đăng nhập → cancelled', async () => {
  const a = await metaLogin()
  await expect(oauthCallback(h.d, { provider: 'meta', userId: 'minh', state: a.state, code: a.code })).rejects.toMatchObject({ code: 'BAD_STATE' })
  await expect(oauthCallback(h.d, { provider: 'zalo', userId: 'lan', state: a.state, code: a.code })).rejects.toMatchObject({ code: 'BAD_STATE' })
  expect(await oauthCallback(h.d, { provider: 'meta', userId: 'lan', state: a.state, code: a.code })).toMatchObject({ status: 'pages' })
  await expect(oauthCallback(h.d, { provider: 'meta', userId: 'lan', state: a.state, code: a.code })).rejects.toMatchObject({ code: 'BAD_STATE' })
  const b = await metaLogin()
  h.advance(600_001)
  await expect(oauthCallback(h.d, { provider: 'meta', userId: 'lan', state: b.state, code: b.code })).rejects.toMatchObject({ code: 'BAD_STATE' })
  meta.deny(true)
  const c = await metaLogin()
  expect(c.code).toBeUndefined()
  expect(await oauthCallback(h.d, { provider: 'meta', userId: 'lan', state: c.state })).toEqual({ status: 'cancelled' })
})

test('Meta: danh sách Page + Instagram (không lộ token); Page đã nối ở công ty mình hiện connected; pages mã hoá trong DB', async () => {
  await h.db.insert(schema.channel).values({ id: 'kbd', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'messenger', name: 'Kho Bình Dương', defaultBotId: 'b1', autoReplyStrangers: true,
    credential: sealChannelCredential(h.master, 'kbd', { kind: 'messenger', pageId: '1003', pageToken: 'page-token-1003' }), externalRef: '1003' })
  const a = await metaLogin()
  const r = await oauthCallback(h.d, { provider: 'meta', userId: 'lan', state: a.state, code: a.code })
  if (r.status !== 'pages') throw new Error('cần pages')
  const pages = await oauthPages(h.d, { oauthId: r.oauthId, userId: 'lan' })
  expect(pages).toEqual([
    { pageId: '1001', name: 'An Phát Shop', connected: false, instagram: { id: '17841400000000001', username: 'anphat.shop', connected: false } },
    { pageId: '1002', name: 'An Phát Outlet', connected: false, instagram: null },
    { pageId: '1003', name: 'Kho Bình Dương', connected: true, instagram: null },
  ])
  expect(JSON.stringify(pages)).not.toContain('page-token')
  const [row] = await h.db.select().from(schema.channelOAuth).where(eq(schema.channelOAuth.id, r.oauthId))
  expect(row!.pages).not.toContain('page-token')
  await expect(oauthPages(h.d, { oauthId: r.oauthId, userId: 'minh' })).rejects.toMatchObject({ code: 'BAD_STATE' })
})

test('nối Page + Instagram: hai kênh guest, subscribed_apps một lần, token Page mã hoá; lượt bị xoá sau khi nối', async () => {
  const a = await metaLogin()
  const r = await oauthCallback(h.d, { provider: 'meta', userId: 'lan', state: a.state, code: a.code }) as { oauthId: string }
  const out = await oauthConnect(h.d, { oauthId: r.oauthId, userId: 'lan', pages: ['1001'], instagram: ['17841400000000001'] })
  expect(out.failed).toEqual([]); expect(out.channelIds).toHaveLength(2)
  const [m, ig] = await Promise.all(out.channelIds.map((id) => loadChannel(h.db, id)))
  expect(m).toMatchObject({ kind: 'messenger', externalRef: '1001', name: 'An Phát Shop', audience: 'guest', defaultBotId: 'b1', ownerId: 'lan', spaceId: 's1', autoReplyStrangers: true })
  expect(ig).toMatchObject({ kind: 'instagram', externalRef: '17841400000000001', name: '@anphat.shop' })
  expect(openChannelCredential(h.master, ig!)).toEqual({ kind: 'instagram', pageId: '1001', igUserId: '17841400000000001', pageToken: 'page-token-1001' })
  expect(m!.credential).not.toContain('page-token')
  expect([...meta.subscribed]).toEqual(['1001'])
  expect(await h.db.select().from(schema.channelOAuth).where(eq(schema.channelOAuth.id, r.oauthId))).toEqual([])
})

test('chống nối trùng: công ty khác nối cùng Page → "Page này đã nối với aris ở nơi khác."; không Page nào → NO_PAGES; app chưa duyệt → câu riêng', async () => {
  const tam = { userId: 'tam', orgId: 'o2', spaceId: 'x1' }
  const a = await metaLogin({ botId: 'bx', who: tam })
  const r = await oauthCallback(h.d, { provider: 'meta', userId: 'tam', state: a.state, code: a.code }) as { oauthId: string }
  expect(await oauthConnect(h.d, { oauthId: r.oauthId, userId: 'tam', pages: ['1001'], instagram: [] }))
    .toEqual({ channelIds: [], failed: [{ ref: '1001', message: 'Page này đã nối với aris ở nơi khác.' }] })
  const b = await metaLogin()
  const r2 = await oauthCallback(h.d, { provider: 'meta', userId: 'lan', state: b.state, code: b.code }) as { oauthId: string }
  meta.failNext({ code: 200 })
  expect((await oauthConnect(h.d, { oauthId: r2.oauthId, userId: 'lan', pages: ['1002'], instagram: [] })).failed)
    .toEqual([{ ref: '1002', message: 'App aris chưa được Meta duyệt cho Page này' }])
  const saved = meta.pages.splice(0)
  const c = await metaLogin()
  await expect(oauthCallback(h.d, { provider: 'meta', userId: 'lan', state: c.state, code: c.code })).rejects.toMatchObject({ code: 'NO_PAGES', message: 'Tài khoản này không quản trị Page nào' })
  meta.pages.push(...saved)
})

test('Meta nối lại: lấy token Page mới cho đúng kênh, status về connected; Page không còn quản trị → OTHER_PAGE', async () => {
  const id = (await h.db.select({ id: schema.channel.id }).from(schema.channel).where(eq(schema.channel.externalRef, '1001')))[0]!.id
  await h.db.update(schema.channel).set({ status: 'disconnected', statusDetail: 'auth' }).where(eq(schema.channel.id, id))
  meta.pages[0]!.token = 'page-token-1001-moi'
  const a = await metaLogin({ channelId: id })
  expect(await oauthCallback(h.d, { provider: 'meta', userId: 'lan', state: a.state, code: a.code })).toEqual({ status: 'connected', channelId: id, name: 'An Phát Shop' })
  const ch = (await loadChannel(h.db, id))!
  expect(ch).toMatchObject({ status: 'connected', statusDetail: null })
  expect(openChannelCredential(h.master, ch)).toMatchObject({ pageToken: 'page-token-1001-moi' })
  // Instagram gắn cùng Page (cùng công ty) cũng nhận token mới (M7).
  const ig = (await h.db.select().from(schema.channel).where(eq(schema.channel.externalRef, '17841400000000001')))[0]!
  expect(openChannelCredential(h.master, ig)).toEqual({ kind: 'instagram', pageId: '1001', igUserId: '17841400000000001', pageToken: 'page-token-1001-moi' })
  // Kênh anh em do người khác nối: không đụng (m4), người đó tự Nối lại.
  await h.db.update(schema.channel).set({ ownerId: 'minh' }).where(eq(schema.channel.id, ig.id))
  meta.pages[0]!.token = 'page-token-1001-v3'
  const a2 = await metaLogin({ channelId: id })
  expect(await oauthCallback(h.d, { provider: 'meta', userId: 'lan', state: a2.state, code: a2.code })).toMatchObject({ status: 'connected' })
  expect(openChannelCredential(h.master, (await loadChannel(h.db, id))!)).toMatchObject({ pageToken: 'page-token-1001-v3' })
  expect(openChannelCredential(h.master, (await loadChannel(h.db, ig.id))!)).toMatchObject({ pageToken: 'page-token-1001-moi' })
  await h.db.update(schema.channel).set({ ownerId: 'lan' }).where(eq(schema.channel.id, ig.id))
  const kbd = await metaLogin({ channelId: 'kbd' })
  const saved = meta.pages.splice(2, 1)
  await expect(oauthCallback(h.d, { provider: 'meta', userId: 'lan', state: kbd.state, code: kbd.code })).rejects.toMatchObject({ code: 'OTHER_PAGE' })
  meta.pages.push(...saved)
})

test('Zalo: PKCE S256 (máy giả kiểm), verifier mã hoá; tạo kênh zalo_oa tên OA, hạn mã làm mới +90 ngày; nối lại OA khác → OTHER_BOT', async () => {
  const { url } = await oauthStart(h.d, { provider: 'zalo', ...lan, botId: 'b1' })
  const [row] = await h.db.select().from(schema.channelOAuth).where(eq(schema.channelOAuth.provider, 'zalo'))
  expect(row!.codeVerifier).toBeTruthy()
  expect(new URL(url).searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/)
  const q = await login(url)
  const r = await oauthCallback(h.d, { provider: 'zalo', userId: 'lan', state: q.get('state')!, code: q.get('code')! })
  if (r.status !== 'connected') throw new Error('cần connected')
  expect(r.name).toBe('An Phát CSKH')
  const ch = (await loadChannel(h.db, r.channelId))!
  expect(ch).toMatchObject({ kind: 'zalo_oa', externalRef: zo.oa.id, audience: 'guest', refreshExpiresAt: new Date(h.now().getTime() + 90 * 86_400_000) })
  expect(openChannelCredential(h.master, ch)).toEqual({ kind: 'zalo_oa', oaId: zo.oa.id, accessToken: zo.access, refreshToken: zo.refresh, accessExpiresAt: new Date(h.now().getTime() + 90_000_000).toISOString() })
  expect(zo.calls.exchange).toBe(1)
  // Cùng OA, cùng người, cùng công ty bấm "Nối Zalo OA" lần hai: nối lại kênh đó (cặp mã mới), không báo trùng (M1).
  await h.db.update(schema.channel).set({ status: 'disconnected', statusDetail: 'auth', refreshNoticedAt: h.now() }).where(eq(schema.channel.id, r.channelId))
  const caught: string[] = []
  h.d.catchUpZaloOa = (id) => { caught.push(id) }
  const q2 = await login((await oauthStart(h.d, { provider: 'zalo', ...lan, botId: 'b1' })).url)
  expect(await oauthCallback(h.d, { provider: 'zalo', userId: 'lan', state: q2.get('state')!, code: q2.get('code')! })).toEqual({ status: 'connected', channelId: r.channelId, name: 'An Phát CSKH' })
  const ch2 = (await loadChannel(h.db, r.channelId))!
  expect(ch2).toMatchObject({ status: 'connected', statusDetail: null, refreshNoticedAt: null })
  expect(openChannelCredential(h.master, ch2)).toMatchObject({ accessToken: zo.access, refreshToken: zo.refresh })
  expect(caught).toEqual([r.channelId])
  expect(await h.db.select().from(schema.channel).where(eq(schema.channel.kind, 'zalo_oa'))).toHaveLength(1)
  // Người khác cùng công ty: trùng như cũ.
  const q2b = await login((await oauthStart(h.d, { provider: 'zalo', userId: 'minh', orgId: 'o1', spaceId: 's1', botId: 'b1' })).url)
  await expect(oauthCallback(h.d, { provider: 'zalo', userId: 'minh', state: q2b.get('state')!, code: q2b.get('code')! })).rejects.toMatchObject({ code: 'DUPLICATE', message: 'Kênh này đã được nối ở aris' })
  // Công ty khác: "ở nơi khác".
  const q2c = await login((await oauthStart(h.d, { provider: 'zalo', userId: 'tam', orgId: 'o2', spaceId: 'x1', botId: 'bx' })).url)
  await expect(oauthCallback(h.d, { provider: 'zalo', userId: 'tam', state: q2c.get('state')!, code: q2c.get('code')! })).rejects.toMatchObject({ code: 'DUPLICATE', message: 'OA này đã nối với aris ở nơi khác.' })
  expect(openChannelCredential(h.master, (await loadChannel(h.db, r.channelId))!)).toEqual(openChannelCredential(h.master, ch2))
  // Nối lại bằng OA khác.
  zo.oa.id = '4300000099'
  const q3 = await login((await oauthStart(h.d, { provider: 'zalo', ...lan, channelId: r.channelId })).url)
  await expect(oauthCallback(h.d, { provider: 'zalo', userId: 'lan', state: q3.get('state')!, code: q3.get('code')! })).rejects.toMatchObject({ code: 'OTHER_BOT' })
  zo.oa.id = '4300000001'
})

test('nối dùng một lần: bấm "Nối" lần hai cùng lượt → BAD_STATE; sai người không đốt lượt; chưa cấu hình → NOT_CONFIGURED', async () => {
  const a = await metaLogin()
  const r = await oauthCallback(h.d, { provider: 'meta', userId: 'lan', state: a.state, code: a.code }) as { oauthId: string }
  await expect(oauthConnect(h.d, { oauthId: r.oauthId, userId: 'minh', pages: ['1002'], instagram: [] })).rejects.toMatchObject({ code: 'BAD_STATE' })
  const [x, y] = await Promise.allSettled([1, 2].map(() => oauthConnect(h.d, { oauthId: r.oauthId, userId: 'lan', pages: ['1002'], instagram: [] })))
  expect([x!.status, y!.status].sort()).toEqual(['fulfilled', 'rejected'])
  const saved = h.d.meta
  delete h.d.meta
  await expect(oauthStart(h.d, { provider: 'meta', ...lan, botId: 'b1' })).rejects.toMatchObject({ code: 'NOT_CONFIGURED' })
  h.d.meta = saved
})

test('route nội bộ /internal/oauth/*: cần khoá nội bộ; lỗi { code, message }; phản hồi không lộ secret app', async () => {
  const app = internalApp(h.d, { internalSecret: 's'.repeat(32) })
  const post = async (path: string, body: unknown, key = 's'.repeat(32)) => {
    const r = await app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': key }, body: JSON.stringify(body) })
    return { status: r.status, text: await r.text() }
  }
  expect((await post('/internal/oauth/providers', {}, 'sai')).status).toBe(403)
  const prov = await post('/internal/oauth/providers', {})
  expect(JSON.parse(prov.text)).toEqual({ meta: true, zalo: true })
  const start = await post('/internal/oauth/start', { provider: 'meta', userId: 'lan', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  expect(start.status).toBe(200)
  expect(start.text).not.toContain(meta.appSecret)
  expect(JSON.parse((await post('/internal/oauth/start', { provider: 'x', userId: 'lan', orgId: 'o1', spaceId: 's1', botId: 'b1' })).text)).toMatchObject({ code: 'BAD_REQUEST' })
  const bad = await post('/internal/oauth/callback', { provider: 'meta', userId: 'lan', state: 'khong-co', code: 'c' })
  expect([bad.status, JSON.parse(bad.text)]).toEqual([400, { code: 'BAD_STATE', message: 'Liên kết đăng nhập không hợp lệ hoặc đã hết hạn. Bấm Nối lại.' }])
  expect(JSON.parse((await post('/internal/oauth/callback', { provider: 'meta', userId: 'lan', state: 'x'.repeat(257) })).text)).toMatchObject({ code: 'BAD_REQUEST' })
  expect(JSON.parse((await post('/internal/oauth/connect', { oauthId: 'x', userId: 'lan', pages: [1], instagram: [] })).text)).toMatchObject({ code: 'BAD_REQUEST' })
})

test('nối lại Zalo OA giữ khoá làm mới mã của kênh: lượt làm mới đang giữ khoá thì chờ tới khi nhả mới ghi (M2)', async () => {
  const [ch] = await h.db.select().from(schema.channel).where(eq(schema.channel.kind, 'zalo_oa'))
  const q = await login((await oauthStart(h.d, { provider: 'zalo', ...lan, channelId: ch!.id })).url)
  let settled = false, during = true
  await h.db.transaction(async (tx) => {
    await lockZaloOa(tx, ch!.id)
    const p = oauthCallback(h.d, { provider: 'zalo', userId: 'lan', state: q.get('state')!, code: q.get('code')! }).finally(() => { settled = true })
    await new Promise((r) => setTimeout(r, 400))
    during = settled
    void p.catch(() => {})
  })
  expect(during).toBe(false)
  await new Promise((r) => setTimeout(r, 200))
  expect(settled).toBe(true)
  expect(openChannelCredential(h.master, (await loadChannel(h.db, ch!.id))!)).toMatchObject({ accessToken: zo.access })
  // Lượt làm mới sau đó (mã cũ đã thay) không gọi Zalo.
  const r0 = zo.calls.refresh
  await new ZaloOaTokens(h.d).refresh(ch!.id, { stale: 'ma-cu' })
  expect(zo.calls.refresh).toBe(r0)
})

test('lúc nối kiểm lại người nối và bot (M5): rời công ty → từ chối, không đổi mã; bot lưu trữ → từ chối; nối Page khi đã rời công ty → từ chối', async () => {
  const ex = zo.calls.exchange, nCh = (await h.db.select().from(schema.channel)).length
  await h.db.update(schema.bot).set({ archivedAt: h.now() }).where(eq(schema.bot.id, 'b1'))
  const q = await login((await oauthStart(h.d, { provider: 'zalo', ...lan, botId: 'b1' })).url)
  await expect(oauthCallback(h.d, { provider: 'zalo', userId: 'lan', state: q.get('state')!, code: q.get('code')! })).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'Bot không còn dùng được' })
  await h.db.update(schema.bot).set({ archivedAt: null }).where(eq(schema.bot.id, 'b1'))
  const a = await metaLogin()
  const r = await oauthCallback(h.d, { provider: 'meta', userId: 'lan', state: a.state, code: a.code }) as { oauthId: string }
  await h.db.delete(schema.member).where(eq(schema.member.id, 'm-lan'))
  await expect(oauthConnect(h.d, { oauthId: r.oauthId, userId: 'lan', pages: ['1001'], instagram: ['17841400000000001'] })).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'Bạn không còn ở công ty này' })
  const [zch] = await h.db.select().from(schema.channel).where(eq(schema.channel.kind, 'zalo_oa'))
  const q2 = await login((await oauthStart(h.d, { provider: 'zalo', ...lan, channelId: zch!.id })).url)
  await expect(oauthCallback(h.d, { provider: 'zalo', userId: 'lan', state: q2.get('state')!, code: q2.get('code')! })).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'Bạn không còn ở công ty này' })
  await h.db.insert(schema.member).values({ id: 'm-lan', organizationId: 'o1', userId: 'lan', role: 'owner' })
  expect(zo.calls.exchange).toBe(ex)
  expect(await h.db.select().from(schema.channel)).toHaveLength(nCh)
})

test('bộ chạy nền xoá lượt đăng nhập đã hết hạn, giữ lượt còn hạn (M3), kể cả khi chỉ cấu hình Meta', async () => {
  h.advance(600_001)
  const row = (id: string, ms: number) => ({ id, stateHash: id.padEnd(64, '0'), provider: 'meta', userId: 'lan', orgId: 'o1', spaceId: 's1', botId: 'b1', expiresAt: new Date(h.now().getTime() + ms) })
  await h.db.insert(schema.channelOAuth).values([row('het-han', -1), row('con-han', 60_000)])
  const saved = h.d.zaloOa
  delete h.d.zaloOa
  await new ZaloOaKeeper(h.d, new ZaloOaTokens(h.d)).tick()
  h.d.zaloOa = saved
  expect(await h.db.select({ id: schema.channelOAuth.id }).from(schema.channelOAuth)).toEqual([{ id: 'con-han' }])
})
