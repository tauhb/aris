import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { openChannelCredential, schema, sealChannelCredential } from '@aris/db'
import { startFakeMail, type FakeMail } from '@aris/testkit'
import { makeAdapters, type Adapters } from '../src/adapters/index.ts'
import { EmailAdapter } from '../src/adapters/email.ts'
import { writeCursor } from '../src/email/store.ts'
import { PROVIDERS } from '../src/email/hosts.ts'
import { internalApp } from '../src/server.ts'
import type { Deps } from '../src/deps.ts'
import { type Harness, startHarness } from './harness.ts'

let h: Harness
let fm: FakeMail | null = null
const logs: string[] = []
const PASS = 'mat-khau-gia-rat-bi-mat'
const SECRET = 'noi-bo-email'
const created: string[] = []
const mk = (allowPrivate: boolean): Deps => ({ ...h.d, mailAllowPrivate: allowPrivate, adapters: makeAdapters({ master: h.master, telegramApiUrl: h.tg.url, publicUrl: 'http://127.0.0.1:1', ...(allowPrivate ? { mailAllowPrivate: true } : {}) }) as Adapters })
const post = async (d: Deps, path: string, body: unknown) => {
  const res = await internalApp(d, { internalSecret: SECRET }).request(path, { method: 'POST', headers: { 'x-aris-internal': SECRET, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { status: res.status, json: await res.json() as Record<string, unknown> }
}
const base = () => ({ orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1', provider: 'other', address: fm!.user.toUpperCase(), password: PASS,
  imap: { host: fm!.host, port: fm!.imapPort, secure: 'tls' }, smtp: { host: fm!.host, port: fm!.smtpPort, secure: 'tls' } })
const rowOf = async (id: string) => (await h.db.select().from(schema.channel).where(eq(schema.channel.id, id)))[0]!

beforeAll(async () => {
  h = await startHarness()
  for (const k of ['warn', 'info', 'error', 'log'] as const) vi.spyOn(console, k).mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(' ')) })
})
afterEach(async () => {
  await fm?.close(); fm = null
  for (const id of created.splice(0)) await h.db.delete(schema.channel).where(eq(schema.channel.id, id))
})
afterAll(async () => { await h.close() })

test('nối đúng: kênh email, địa chỉ chữ thường, mặc định, credential có sentFolder, không lộ mật khẩu', async () => {
  fm = await startFakeMail({ pass: PASS })
  const d = mk(true)
  const sync = vi.fn(async () => {}); d.syncLive = sync
  const r = await post(d, '/internal/email/connect', base())
  expect(r.status).toBe(200)
  const id = r.json.channelId as string
  created.push(id)
  expect(JSON.stringify(r.json)).not.toContain(PASS)
  const ch = await rowOf(id)
  expect(ch).toMatchObject({ kind: 'email', externalRef: fm.user, externalLabel: fm.user, status: 'connected', batchSec: 30, autoReplyStrangers: true, defaultBotId: 'b1', ownerId: 'lan' })
  const cred = openChannelCredential(h.master, ch)
  expect(cred).toMatchObject({ kind: 'email', address: fm.user, username: fm.user, password: PASS, provider: 'other', sentFolder: 'Sent' })
  expect(sync).toHaveBeenCalledWith('email')
  expect(logs.join('\n')).not.toContain(PASS)
})

test('nối trùng địa chỉ: DUPLICATE', async () => {
  fm = await startFakeMail({ pass: PASS })
  const d = mk(true)
  const a = await post(d, '/internal/email/connect', base()); created.push(a.json.channelId as string)
  const b = await post(d, '/internal/email/connect', { ...base(), address: fm.user })
  expect(b.status).toBe(400)
  expect(b.json).toMatchObject({ code: 'DUPLICATE', message: 'Hộp thư này đã nối ở công ty bạn.' })
})

test('nối trùng địa chỉ do công ty khác giữ: câu trung tính, không lộ công ty khác', async () => {
  fm = await startFakeMail({ pass: PASS })
  const d = mk(true)
  const a = await post(d, '/internal/email/connect', base()); created.push(a.json.channelId as string)
  const b = await post(d, '/internal/email/connect', { ...base(), orgId: 'o2' })
  expect(b.status).toBe(400)
  expect(b.json).toMatchObject({ code: 'DUPLICATE', message: 'Không nối được hộp thư này. Nếu đây là hộp của bạn, liên hệ hỗ trợ aris.' })
})

test('Google/Zoho: tên đăng nhập khác địa chỉ bị từ chối', async () => {
  fm = await startFakeMail({ pass: PASS })
  const d = mk(true)
  for (const provider of ['google', 'zoho'] as const) {
    const r = await post(d, '/internal/email/connect', { ...base(), provider, username: 'khac@x.vn' })
    expect(r.status).toBe(400)
    expect(r.json).toEqual({ code: 'BAD_REQUEST', message: 'Với Google/Zoho, tên đăng nhập phải là chính địa chỉ email.', field: null })
  }
})

test('mật khẩu sai: APP_REJECTED "IMAP: sai mật khẩu", field password, không tạo kênh', async () => {
  fm = await startFakeMail({ pass: PASS })
  const r = await post(mk(true), '/internal/email/connect', { ...base(), password: 'sai-mat-khau' })
  expect(r.status).toBe(400)
  expect(r.json).toEqual({ code: 'APP_REJECTED', message: 'IMAP: sai mật khẩu', field: 'password' })
  expect(await h.db.select().from(schema.channel).where(eq(schema.channel.externalRef, fm.user))).toHaveLength(0)
})

test('SMTP sai mật khẩu (IMAP đúng): "SMTP: sai mật khẩu", field smtp', async () => {
  fm = await startFakeMail({ pass: PASS })
  fm.setSmtpPass('mat-khau-smtp-khac')
  const r = await post(mk(true), '/internal/email/connect', base())
  expect(r.json).toEqual({ code: 'APP_REJECTED', message: 'SMTP: sai mật khẩu', field: 'smtp' })
})

test('SMTP không nối được: "SMTP: không kết nối được máy chủ", field smtp; IMAP không nối được: field imap', async () => {
  fm = await startFakeMail({ pass: PASS })
  const b = base()
  const r1 = await post(mk(true), '/internal/email/connect', { ...b, smtp: { ...b.smtp, port: 1 } })
  expect(r1.json).toEqual({ code: 'APP_REJECTED', message: 'SMTP: không kết nối được máy chủ', field: 'smtp' })
  const r2 = await post(mk(true), '/internal/email/connect', { ...b, imap: { ...b.imap, port: 1 } })
  expect(r2.json).toEqual({ code: 'APP_REJECTED', message: 'IMAP: không kết nối được máy chủ', field: 'imap' })
})

test('máy chủ chỉ OAuth: câu OAuth, field null', async () => {
  fm = await startFakeMail({ pass: PASS })
  fm.oauthOnly = true
  const r = await post(mk(true), '/internal/email/connect', base())
  expect(r.json).toEqual({ code: 'APP_REJECTED', message: 'Máy chủ yêu cầu đăng nhập bằng OAuth (chưa hỗ trợ)', field: null })
})

test('host riêng khi không allowPrivate: "Máy chủ thư không hợp lệ" đúng khối; không gọi mạng', async () => {
  fm = await startFakeMail({ pass: PASS })
  const b = base()
  const r1 = await post(mk(false), '/internal/email/connect', b)
  expect(r1.json).toEqual({ code: 'APP_REJECTED', message: 'Máy chủ thư không hợp lệ', field: 'imap' })
  const r2 = await post(mk(false), '/internal/email/connect', { ...b, imap: { host: 'imap.gmail.com', port: 993, secure: 'tls' } })
  expect(r2.json).toMatchObject({ code: 'APP_REJECTED', message: 'Máy chủ thư không hợp lệ', field: 'smtp' })
})

test('thân sai: thiếu imap/smtp khi provider other, địa chỉ sai, cổng sai → BAD_REQUEST', async () => {
  fm = await startFakeMail({ pass: PASS })
  const d = mk(true), b = base()
  const { imap: _i, ...noImap } = b
  expect((await post(d, '/internal/email/connect', noImap)).json.code).toBe('BAD_REQUEST')
  expect((await post(d, '/internal/email/connect', { ...b, address: 'khong-phai-dia-chi' })).json.code).toBe('BAD_REQUEST')
  expect((await post(d, '/internal/email/connect', { ...b, smtp: { ...b.smtp, port: 70000 } })).json.code).toBe('BAD_REQUEST')
  expect((await post(d, '/internal/email/connect', { ...b, provider: 'yahoo' })).json.code).toBe('BAD_REQUEST')
})

test('provider google: bỏ imap/smtp trong thân, dùng PROVIDERS.google (không nối mạng ra ngoài: kiểm bằng bộ nối giả)', async () => {
  const seen: Array<{ imap: unknown; smtp: unknown; provider: string }> = []
  const d = mk(true)
  d.adapters = { ...d.adapters, email: (cred) => { seen.push({ imap: cred.imap, smtp: cred.smtp, provider: cred.provider }); return { verify: async () => ({ externalRef: cred.address, name: cred.address, sentFolder: null }) } as unknown as EmailAdapter } }
  fm = await startFakeMail({ pass: PASS })
  const r = await post(d, '/internal/email/connect', { ...base(), provider: 'google', address: 'cskh@gmail.com' })
  expect(r.status).toBe(200); created.push(r.json.channelId as string)
  expect(seen).toEqual([{ imap: PROVIDERS.google.imap, smtp: PROVIDERS.google.smtp, provider: 'google' }])
  const cred = openChannelCredential(h.master, await rowOf(r.json.channelId as string))
  expect(cred).toMatchObject({ provider: 'google', imap: PROVIDERS.google.imap, smtp: PROVIDERS.google.smtp })
})

test('provider zoho: dùng host theo vùng', async () => {
  const seen: unknown[] = []
  const d = mk(true)
  d.adapters = { ...d.adapters, email: (cred) => { seen.push([cred.imap.host, cred.smtp.host, cred.zohoRegion]); return { verify: async () => ({ externalRef: cred.address, name: cred.address, sentFolder: 'Sent' }) } as unknown as EmailAdapter } }
  fm = await startFakeMail({ pass: PASS })
  const r = await post(d, '/internal/email/connect', { ...base(), provider: 'zoho', zohoRegion: 'eu', address: 'cskh@zoho.eu' })
  created.push(r.json.channelId as string)
  expect(seen).toEqual([['imap.zoho.eu', 'smtp.zoho.eu', 'eu']])
})

async function seed(): Promise<string> {
  const id = `emc${created.length}-${Math.random().toString(36).slice(2, 7)}`
  await h.db.insert(schema.channel).values({ id, orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'email', name: 'Hỗ trợ', defaultBotId: 'b1', autoReplyStrangers: true, status: 'disconnected', statusDetail: 'auth',
    credential: sealChannelCredential(h.master, id, { kind: 'email', address: fm!.user, username: fm!.user, password: 'mat-khau-cu', provider: 'other', imap: { host: fm!.host, port: fm!.imapPort, secure: 'tls' }, smtp: { host: fm!.host, port: fm!.smtpPort, secure: 'tls' }, sentFolder: 'Sent' }),
    externalRef: fm!.user })
  created.push(id)
  return id
}

test('nối lại: giữ con trỏ, đổi mật khẩu, status về connected', async () => {
  fm = await startFakeMail({ pass: PASS })
  const id = await seed()
  await writeCursor(h.db, id, 'inbox', { uidValidity: 7n, lastUid: 42n })
  const d = mk(true)
  const sync = vi.fn(async () => {}); const refresh = vi.fn(async () => {}); d.syncLive = sync; d.refreshLive = refresh
  const r = await post(d, '/internal/email/reconnect', { channelId: id, password: PASS })
  expect(r.status).toBe(200)
  const ch = await rowOf(id)
  expect(ch).toMatchObject({ status: 'connected', statusDetail: null })
  expect(openChannelCredential(h.master, ch)).toMatchObject({ password: PASS, address: fm.user })
  const [cur] = await h.db.select().from(schema.channelMailCursor).where(eq(schema.channelMailCursor.channelId, id))
  expect(cur).toMatchObject({ uidvalidity: 7, lastUid: 42 })
  expect(refresh).toHaveBeenCalledWith('email', id)
  expect(logs.join('\n')).not.toContain(PASS)
})

test('nối lại: mật khẩu sai thì giữ nguyên credential và trạng thái; hộp thư khác địa chỉ bị từ chối', async () => {
  fm = await startFakeMail({ pass: PASS })
  const id = await seed()
  const before = (await rowOf(id)).credential
  const r = await post(mk(true), '/internal/email/reconnect', { channelId: id, password: 'sai' })
  expect(r.json).toEqual({ code: 'APP_REJECTED', message: 'IMAP: sai mật khẩu', field: 'password' })
  expect(await rowOf(id)).toMatchObject({ credential: before, status: 'disconnected', statusDetail: 'auth' })
  const d = mk(true)
  d.adapters = { ...d.adapters, email: (cred) => ({ verify: async () => ({ externalRef: 'khac@x.vn', name: cred.address, sentFolder: null }) }) as unknown as EmailAdapter }
  const r2 = await post(d, '/internal/email/reconnect', { channelId: id, password: PASS })
  expect(r2.json.code).toBe('OTHER_BOT')
  const r3 = await post(mk(true), '/internal/email/reconnect', { channelId: 'khong-co', password: PASS })
  expect(r3.json.code).toBe('NOT_FOUND')
})

test('verify của bộ nối: trả externalRef, tên và thư mục Đã gửi', async () => {
  fm = await startFakeMail({ pass: PASS })
  const a = new EmailAdapter({ channelId: 'x', allowPrivate: true, cred: { kind: 'email', address: 'Hotro@AnPhat.vn', username: fm.user, password: fm.pass, provider: 'other', imap: { host: fm.host, port: fm.imapPort, secure: 'tls' }, smtp: { host: fm.host, port: fm.smtpPort, secure: 'tls' }, sentFolder: null } })
  expect(await a.verify()).toEqual({ externalRef: 'hotro@anphat.vn', name: 'hotro@anphat.vn', sentFolder: 'Sent' })
})
