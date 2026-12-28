import { and, eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { channelSpaceKey, schema, sealChannelCredential, setFeature } from '@aris/db'
import { startFakeMail, type FakeMail } from '@aris/testkit'
import { mailHold, type MailHold } from '@aris/contracts/automation-paused'
import { emailDriver } from '../src/adapters/email.ts'
import { openMailText, readCursor } from '../src/email/store.ts'
import type { LiveHub } from '../src/live/hub.ts'
import { type Harness, startHarness } from './harness.ts'

let h: Harness
let fm: FakeMail | null = null
let hub: LiveHub | null = null
let chId = ''
let n = 0
const logs: string[] = []
let tries: Record<string, number> = {}
let tryAt: number[] = []
const PASS = 'mat-khau-gia'
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until<T>(f: () => Promise<T | null | false | undefined>, ms = 6000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await f()
    if (v) return v
    if (Date.now() > end) throw new Error('hết giờ chờ')
    await wait(50)
  }
}
const mail = (o: { from?: string; to?: string; cc?: string; subject?: string; id: string; body?: string; extra?: string; raw?: string }) =>
  `From: ${o.from ?? 'Hạnh <hanh@x.vn>'}\r\nTo: ${o.to ?? 'hotro@anphat.vn'}\r\n${o.cc ? `Cc: ${o.cc}\r\n` : ''}Subject: ${o.subject ?? 'Hoi gia san pham'}\r\nMessage-ID: <${o.id}@x.vn>\r\nDate: Wed, 11 Nov 2026 03:00:00 +0000\r\n${o.extra ?? ''}Content-Type: text/plain; charset=utf-8\r\n\r\n${o.body ?? 'Cho minh hoi gia'}\r\n`
const pdfMail = (id: string) =>
  `From: Hạnh <hanh@x.vn>\r\nTo: hotro@anphat.vn\r\nSubject: Hop dong\r\nMessage-ID: <${id}@x.vn>\r\nDate: Wed, 11 Nov 2026 03:00:00 +0000\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="bb"\r\n\r\n--bb\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nGui anh file\r\n--bb\r\nContent-Type: application/pdf; name="hd.pdf"\r\nContent-Disposition: attachment; filename="hd.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from('%PDF-1.4 gia').toString('base64')}\r\n--bb--\r\n`

async function setup(o: { preload?: Array<[string, string]>; noIdle?: boolean; aliases?: string[]; poison?: string; failTimes?: number; hold?: MailHold } = {}) {
  fm = await startFakeMail()
  if (o.noIdle) fm.noIdle = true
  for (const [f, raw] of o.preload ?? []) fm.deliver(f, raw)
  chId = `em${++n}`
  await h.db.insert(schema.channel).values({ id: chId, orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'email', name: 'Hỗ trợ An Phát', defaultBotId: 'b1', autoReplyStrangers: true, mailAliases: o.aliases ?? [],
    credential: sealChannelCredential(h.master, chId, { kind: 'email', address: fm.user, username: fm.user, password: PASS, provider: 'other', imap: { host: fm.host, port: fm.imapPort, secure: 'tls' }, smtp: { host: fm.host, port: fm.smtpPort, secure: 'tls' }, sentFolder: null }),
    externalRef: fm.user, status: 'connected' })
  const base = emailDriver({ allowPrivate: true, systemFrom: 'aris <no-reply@localhost>', otherAddrs: async () => [], db: h.db, pollMs: 150, sentPollMs: 300, hold: o.hold })
  // Tiêm lỗi vào sink: thư mang Message-ID `poison` luôn ném.
  const driver = o.poison ? { ...base, open: (c: Parameters<typeof base.open>[0], cr: Parameters<typeof base.open>[1], hs: Parameters<typeof base.open>[2]) =>
    base.open(c, cr, { ...hs, sink: async (ev) => { if (ev.type === 'message' && ev.message.externalId === o.poison && (o.failTimes === undefined || (tries[ev.message.externalId] = (tries[ev.message.externalId] ?? 0) + 1) <= o.failTimes)) { tryAt.push(Date.now()); throw new Error('hỏng giả') }; return hs.sink(ev) } }) } : base
  hub = h.liveHub(driver)
  await hub.sync()
  await until(async () => (await readCursor(h.db, chId, 'inbox')) && (await row()).status === 'connected')
}
const setCare = async (on: boolean) => { await h.db.transaction((tx) => setFeature(tx, { orgId: 'o1', key: 'customer_care', enabled: on, userId: 'lan' })); h.d.features.invalidate('o1') }
const row = async () => (await h.db.select().from(schema.channel).where(eq(schema.channel.id, chId)))[0]!
const thread = async (addr: string) => (await h.db.select().from(schema.channelThread).where(and(eq(schema.channelThread.channelId, chId), eq(schema.channelThread.externalId, addr))))[0]
const threads = async () => h.db.select().from(schema.channelThread).where(eq(schema.channelThread.channelId, chId))
const msgs = async (threadId: string) => h.db.select().from(schema.channelMessage).where(eq(schema.channelMessage.threadId, threadId)).orderBy(schema.channelMessage.createdAt)
const handoffs = async (threadId: string) => h.db.select().from(schema.channelHandoff).where(eq(schema.channelHandoff.threadId, threadId))

beforeAll(async () => {
  h = await startHarness()
  for (const k of ['warn', 'info', 'error', 'log'] as const) vi.spyOn(console, k).mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(' ')) })
})
afterEach(async () => {
  await hub?.stop(); hub = null
  await fm?.close(); fm = null
  if (chId) await h.db.delete(schema.channel).where(eq(schema.channel.id, chId))
  await setCare(true).catch(() => {})
})
afterAll(async () => {
  // Log chỉ có mã kênh, thư mục, UID, mã lỗi: không mật khẩu, tiêu đề, nội dung hay địa chỉ đầy đủ.
  const all = logs.join('\n')
  expect(all).not.toContain(PASS); expect(all).not.toContain('Hoi gia san pham'); expect(all).not.toContain('Cho minh hoi gia')
  expect(all).not.toMatch(/hanh@x\.vn|hotro@anphat\.vn/)
  vi.restoreAllMocks()
  await h.close()
})

test('kênh mới nối: con trỏ ở cuối thư mục, thư có sẵn không tạo hội thoại', async () => {
  await setup({ preload: [['INBOX', mail({ id: 'cu1' })], ['INBOX', mail({ id: 'cu2' })]] })
  expect(await readCursor(h.db, chId, 'inbox')).toMatchObject({ lastUid: 2n })
  expect(await readCursor(h.db, chId, 'sent')).toMatchObject({ lastUid: 0n })
  await wait(400)
  expect(await threads()).toHaveLength(0)
})

test('thư khách vào: hội thoại, tin phần mới, channel_mail niêm, tệp guest-uploads, không đặt \\Seen', async () => {
  await setup()
  fm!.deliver('INBOX', pdfMail('p1'))
  const th = await until(() => thread('hanh@x.vn'))
  const [m] = await until(async () => { const r = await msgs(th.id); return r.length ? r : null })
  expect(m).toMatchObject({ direction: 'in', sender: 'contact' })
  const key = await channelSpaceKey(h.db, h.master, 's1')
  const { openChannelText } = await import('@aris/db')
  expect(openChannelText(key, m!.id, m!.text!)).toBe('Gui anh file')
  const [cm] = await h.db.select().from(schema.channelMail).where(eq(schema.channelMail.messageId, m!.id))
  expect(cm).toMatchObject({ folder: 'inbox', rfcId: '<p1@x.vn>', ccOnly: false })
  expect(openMailText(key, m!.id, cm!.subject!)).toBe('Hop dong')
  expect(openMailText(key, m!.id, cm!.fullText!)).toContain('Gui anh file')
  const fid = (await until(async () => (await msgs(th.id)).find((x) => x.fileId)?.fileId))
  const [f] = await h.db.select().from(schema.file).where(eq(schema.file.id, fid))
  expect(f).toMatchObject({ folder: 'guest-uploads', name: 'hd.pdf' })
  for (const x of fm!.folder('INBOX').messages) expect([...x.flags]).not.toContain('\\Seen')
})

test('thư có Date lệch 6 giờ: tin xếp theo giờ nhận (sau tin bot vừa gửi), Date chỉ ở sent_at', async () => {
  await setup()
  fm!.deliver('INBOX', mail({ id: 'm0', body: 'Cau mot' }))
  const th = await until(() => thread('hanh@x.vn'))
  const first = await until(async () => (await msgs(th.id))[0])
  const botAt = new Date(Date.now() - 1000)
  await h.db.insert(schema.channelMessage).values({ id: `bot-${th.id}`, orgId: 'o1', channelId: chId, threadId: th.id, direction: 'out', sender: 'bot', text: null, createdAt: botAt })
  const old = new Date(Date.now() - 6 * 3600_000)
  fm!.deliver('INBOX', mail({ id: 'm6h', body: 'Cau hai' }).replace(/Date: .*\r\n/, `Date: ${old.toUTCString()}\r\n`))
  const second = await until(async () => (await msgs(th.id)).find((x) => x.externalId === '<m6h@x.vn>'))
  expect(second.createdAt.getTime()).toBeGreaterThan(botAt.getTime())
  expect(Math.abs(second.createdAt.getTime() - Date.now())).toBeLessThan(30_000)
  expect(first.createdAt.getTime()).toBeGreaterThan(Date.now() - 30_000)
  const [cm] = await h.db.select().from(schema.channelMail).where(eq(schema.channelMail.messageId, second.id))
  expect(Math.abs(cm!.sentAt!.getTime() - old.getTime())).toBeLessThan(1000)
  expect(Math.abs((await thread('hanh@x.vn'))!.lastMessageAt!.getTime() - h.now().getTime())).toBeLessThan(30_000)
})

test('cùng Message-ID hai lần: một tin', async () => {
  await setup()
  fm!.deliver('INBOX', mail({ id: 'd1' })); fm!.deliver('INBOX', mail({ id: 'd1' }))
  const th = await until(() => thread('hanh@x.vn'))
  await until(async () => (await readCursor(h.db, chId, 'inbox'))?.lastUid === 2n)
  expect(await msgs(th.id)).toHaveLength(1)
})

test('thư tự động, danh sách thư, từ chính hộp: bỏ, con trỏ vẫn tiến', async () => {
  await setup()
  fm!.deliver('INBOX', mail({ id: 'a1', extra: 'Auto-Submitted: auto-replied\r\n' }))
  fm!.deliver('INBOX', mail({ id: 'a2', extra: 'List-Id: <tin.x.vn>\r\n' }))
  fm!.deliver('INBOX', mail({ id: 'a3', from: 'hotro@anphat.vn' }))
  await until(async () => (await readCursor(h.db, chId, 'inbox'))?.lastUid === 3n)
  expect(await threads()).toHaveLength(0)
})

test('chỉ CC → needs_human/cc_only, không lượt bot; bí danh → thường; noreply → no_reply', async () => {
  await setup({ aliases: ['sales@anphat.vn'] })
  fm!.deliver('INBOX', mail({ id: 'c1', to: 'khac@y.vn', cc: 'hotro@anphat.vn' }))
  const th = await until(() => thread('hanh@x.vn'))
  await until(async () => (await handoffs(th.id)).length || null)
  expect((await handoffs(th.id))[0]).toMatchObject({ reason: 'cc_only' })
  expect(await thread('hanh@x.vn')).toMatchObject({ state: 'needs_human', turnDueAt: null })
  const [cm] = await h.db.select().from(schema.channelMail).where(eq(schema.channelMail.rfcId, '<c1@x.vn>'))
  expect(cm!.ccOnly).toBe(true)

  fm!.deliver('INBOX', mail({ id: 'b1', from: 'Lan <lan@y.vn>', to: 'sales@anphat.vn' }))
  const t2 = await until(() => thread('lan@y.vn'))
  expect(await handoffs(t2.id)).toHaveLength(0)
  expect((await thread('lan@y.vn'))!.turnDueAt).not.toBeNull()

  fm!.deliver('INBOX', mail({ id: 'n1', from: 'noreply@shop.vn' }))
  const t3 = await until(() => thread('noreply@shop.vn'))
  await until(async () => (await handoffs(t3.id)).length || null)
  expect((await handoffs(t3.id))[0]).toMatchObject({ reason: 'no_reply' })
})

test('Đã gửi: thư tới khách có hội thoại → tin staff, tiếp quản, đóng dấu đã trả lời; Message-ID outbox, @aris.channel, địa chỉ lạ → bỏ', async () => {
  await setup()
  fm!.deliver('INBOX', mail({ id: 'k1' }))
  const th = await until(() => thread('hanh@x.vn'))
  await openHandoffRow(th.id)
  fm!.deliver('Sent', mail({ id: 'tay1', from: 'hotro@anphat.vn', to: 'hanh@x.vn', subject: 'Re: Hoi gia', body: 'Gia 100k nhe' }))
  const own = await until(async () => (await msgs(th.id)).find((x) => x.sender === 'staff'))
  expect(own).toMatchObject({ direction: 'out', staffId: null })
  const t = await thread('hanh@x.vn')
  expect(t).toMatchObject({ state: 'human' })
  expect(Math.abs(t!.humanUntil!.getTime() - (h.now().getTime() + 10 * 60_000))).toBeLessThan(5000)
  expect((await handoffs(th.id))[0]!.answeredAt).not.toBeNull()
  const [cm] = await h.db.select().from(schema.channelMail).where(eq(schema.channelMail.messageId, own!.id))
  expect(cm).toMatchObject({ folder: 'sent' })

  // Thư outbox đã biết (cùng Message-ID) và mã @aris.channel: đều bỏ.
  const obId = await outboxMsg(th.id)
  await h.db.insert(schema.channelMail).values({ messageId: obId, orgId: 'o1', channelId: chId, threadId: th.id, rfcId: '<ch-1@x.vn>', fromAddr: 'hotro@anphat.vn', folder: 'outbox' })
  fm!.deliver('Sent', mail({ id: 'ch-1', from: 'hotro@anphat.vn', to: 'hanh@x.vn' }))
  fm!.deliver('Sent', mail({ id: 'ch-moi', from: 'hotro@anphat.vn', to: 'hanh@x.vn' }).replace('<ch-moi@x.vn>', '<ch-moi@aris.channel>'))
  fm!.deliver('Sent', mail({ id: 'la1', from: 'hotro@anphat.vn', to: 'la@z.vn' }))
  fm!.deliver('Sent', mail({ id: 'tay2', from: 'hotro@anphat.vn', to: 'hanh@x.vn', body: 'Them mot y' }))
  await until(async () => (await msgs(th.id)).filter((x) => x.sender === 'staff').length === 2)
  await until(async () => (await readCursor(h.db, chId, 'sent'))?.lastUid === 5n)
  expect((await msgs(th.id)).filter((x) => x.sender === 'staff')).toHaveLength(2)
  expect(await thread('la@z.vn')).toBeUndefined()
})
async function openHandoffRow(threadId: string) {
  await h.db.insert(schema.channelHandoff).values({ id: `ho-${threadId}`, orgId: 'o1', channelId: chId, threadId, reason: 'asked', source: 'bot', briefState: 'none', createdAt: h.now() })
  await h.db.update(schema.channelThread).set({ state: 'needs_human', turnDueAt: null }).where(eq(schema.channelThread.id, threadId))
}
async function outboxMsg(threadId: string) {
  const id = `ob-${threadId}`
  await h.db.insert(schema.channelMessage).values({ id, orgId: 'o1', channelId: chId, threadId, direction: 'out', sender: 'bot', text: null })
  return id
}

test('Message-ID @aris.channel bị bỏ dù knownRfc chưa biết (dòng outbox chưa cam kết)', async () => {
  await setup()
  fm!.deliver('INBOX', mail({ id: 'k9' }))
  const th = await until(() => thread('hanh@x.vn'))
  fm!.deliver('Sent', mail({ id: 'x', from: 'hotro@anphat.vn', to: 'hanh@x.vn' }).replace('<x@x.vn>', '<ch-abc@aris.channel>'))
  await until(async () => (await readCursor(h.db, chId, 'sent'))?.lastUid === 1n)
  expect((await msgs(th.id)).filter((x) => x.sender === 'staff')).toHaveLength(0)
})

test('nối lại sau kick() đọc bù; resetUidValidity đặt lại con trỏ, không đọc lại thư cũ', async () => {
  await setup()
  fm!.deliver('INBOX', mail({ id: 'r1' }))
  await until(() => thread('hanh@x.vn'))
  fm!.kick()
  fm!.deliver('INBOX', mail({ id: 'r2', from: 'Lan <lan@y.vn>' }))
  await until(async () => h.scheduled.some((x) => !x.cancelled) || null)
  await h.runNext()
  await until(() => thread('lan@y.vn'))
  const before = await h.db.select().from(schema.channelMessage).where(eq(schema.channelMessage.channelId, chId))
  fm!.resetUidValidity('INBOX')
  await until(async () => h.scheduled.some((x) => !x.cancelled) || null)
  await h.runNext()
  await until(async () => (await readCursor(h.db, chId, 'inbox'))?.uidValidity === BigInt(fm!.folder('INBOX').uidValidity))
  expect(await readCursor(h.db, chId, 'inbox')).toMatchObject({ lastUid: 2n })
  await wait(400)
  expect(await h.db.select().from(schema.channelMessage).where(eq(schema.channelMessage.channelId, chId))).toHaveLength(before.length)
})

test('đổi mật khẩu rồi kick(): disconnected/auth, không nối lại', async () => {
  await setup()
  fm!.setPass('moi'); fm!.kick()
  // kick → mất mạng → hẹn nối lại → nối lại gặp sai mật khẩu → auth, không hẹn nữa.
  await until(async () => h.scheduled.some((x) => !x.cancelled) || null)
  await h.runNext()
  await until(async () => (await row()).statusDetail === 'auth' || null)
  expect(await row()).toMatchObject({ status: 'disconnected', statusDetail: 'auth' })
  expect(h.scheduled.filter((s) => !s.cancelled)).toEqual([])
})

test('không IDLE: thư mới vẫn vào trong pollMs', async () => {
  await setup({ noIdle: true })
  fm!.deliver('INBOX', mail({ id: 'ni1' }))
  await until(() => thread('hanh@x.vn'), 4000)
})

test('tắt Chăm sóc khách: phiên IMAP đóng; bật lại: đọc bù', async () => {
  await setup()
  await setCare(false)
  await hub!.sync()
  expect(hub!.held()).toEqual([])
  fm!.deliver('INBOX', mail({ id: 'f1' }))
  await wait(400)
  expect(await threads()).toHaveLength(0)
  await setCare(true)
  await hub!.sync()
  await until(() => thread('hanh@x.vn'))
})

test('NUL trong tên người gửi, tiêu đề, nội dung: bỏ NUL, thư vào bình thường', async () => {
  await setup()
  const b64 = (t: string) => Buffer.from(t).toString('base64')
  fm!.deliver('INBOX', `From: =?utf-8?B?${b64('Ha\u0000nh')}?= <nul@x.vn>\r\nTo: hotro@anphat.vn\r\nSubject: =?utf-8?B?${b64('Gia\u0000')}?=\r\nMessage-ID: <nul1@x.vn>\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nxin=00chao\r\n`)
  const th = await until(() => thread('nul@x.vn'))
  const [m] = await until(async () => { const r = await msgs(th.id); return r.length ? r : null })
  const key = await channelSpaceKey(h.db, h.master, 's1')
  const { openChannelText } = await import('@aris/db')
  expect(openChannelText(key, m!.id, m!.text!)).toBe('xinchao')
  const [c] = await h.db.select().from(schema.channelContact).where(eq(schema.channelContact.externalId, 'nul@x.vn'))
  expect(c!.displayName).toBe('Hanh')
})

test('thư mà sink luôn ném: thử 3 lần rồi bỏ, thư tốt phía sau vẫn tới', async () => {
  await setup({ poison: '<poison@x.vn>' })
  fm!.deliver('INBOX', mail({ id: 'poison', from: 'Xau <xau@x.vn>' }))
  fm!.deliver('INBOX', mail({ id: 'tot', from: 'Tot <tot@x.vn>' }))
  await until(() => thread('tot@x.vn'), 8000)
  await until(async () => (await readCursor(h.db, chId, 'inbox'))?.lastUid === 2n)
  expect(await thread('xau@x.vn')).toBeUndefined()
  expect(logs.some((l) => l.includes('bỏ qua thư sau 3 lần ghi lỗi'))).toBe(true)
})

test('tệp 12 MB vượt trần lưu: ghi tên kèm ghi chú, không lưu tệp', async () => {
  await setup()
  const body = Buffer.alloc(12 * 1024 * 1024, 7).toString('base64').replace(/(.{76})/g, '$1\r\n')
  fm!.deliver('INBOX', `From: Lon <lon@x.vn>\r\nTo: hotro@anphat.vn\r\nSubject: Tep lon\r\nMessage-ID: <lon1@x.vn>\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="bb"\r\n\r\n--bb\r\nContent-Type: text/plain\r\n\r\nGui file\r\n--bb\r\nContent-Type: application/pdf; name="lon.pdf"\r\nContent-Disposition: attachment; filename="lon.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\n${body}\r\n--bb--\r\n`)
  const th = await until(() => thread('lon@x.vn'), 15000)
  const [m] = await until(async () => { const r = await msgs(th.id); return r.length ? r : null })
  const key = await channelSpaceKey(h.db, h.master, 's1')
  const { openChannelText } = await import('@aris/db')
  expect(openChannelText(key, m!.id, m!.text!)).toContain('lon.pdf (tệp quá lớn, chưa tải)')
  await wait(500)
  expect((await msgs(th.id)).filter((x) => x.fileId)).toHaveLength(0)
}, 30000)

test('Đã gửi: khách nằm ở Cc cũng được nhận ra', async () => {
  await setup()
  fm!.deliver('INBOX', mail({ id: 'cc1' }))
  const th = await until(() => thread('hanh@x.vn'))
  fm!.deliver('Sent', mail({ id: 'cc-tay', from: 'hotro@anphat.vn', to: 'khac@z.vn', cc: 'hanh@x.vn' }))
  await until(async () => (await msgs(th.id)).find((x) => x.sender === 'staff'))
})

test('hơn 50 thư đang đọc bù, sink hỏng hai lần rồi được: thư không bị bỏ, các lần thử không dồn một nhịp', async () => {
  tries = {}; tryAt = []
  await setup({ poison: '<p25@x.vn>', failTimes: 2 })
  for (let i = 1; i <= 55; i++) fm!.deliver('INBOX', mail({ id: `p${i}`, from: `K${i} <k${i}@x.vn>` }))
  await until(() => thread('k25@x.vn'), 15000)
  await until(async () => (await readCursor(h.db, chId, 'inbox'))?.lastUid === 55n, 15000)
  expect(tryAt).toHaveLength(2)
  expect(tryAt[1]! - tryAt[0]!).toBeGreaterThan(100)
  expect(await thread('k55@x.vn')).toBeDefined()
})

test('sau khôi phục: thư đến trước lúc bật lại mà chưa đọc vào hộp thư chờ người xem, bot không trả lời; thư đến sau thì như thường', async () => {
  await setup({ hold: mailHold({ ARIS_MAIL_HOLD_BEFORE: new Date(Date.now() - 60_000).toISOString() })! })
  fm!.deliver('INBOX', mail({ id: 'r1', from: 'Cũ <cu@y.vn>' }), { internalDate: new Date(Date.now() - 3_600_000) })
  const old = await until(() => thread('cu@y.vn'))
  await until(async () => (await handoffs(old.id)).length || null)
  expect((await handoffs(old.id))[0]).toMatchObject({ reason: 'stale' })
  expect(await thread('cu@y.vn')).toMatchObject({ state: 'needs_human', turnDueAt: null })

  fm!.deliver('INBOX', mail({ id: 'r2', from: 'Mới <moi@y.vn>' }))
  const fresh = await until(() => thread('moi@y.vn'))
  await until(async () => (await thread('moi@y.vn'))!.turnDueAt)
  expect(await handoffs(fresh.id)).toHaveLength(0)
})

test('sau khôi phục: thư cũ chỉ CC hay no-reply cũng không kích hoạt workflow nghe kênh', async () => {
  const heard: string[] = []
  const before = h.d.workflowListen
  h.d.workflowListen = { preloadFor: async () => {}, onInbound: async (_tx: unknown, e: { from: { externalId: string } }) => { heard.push(e.from.externalId) } } as never
  try {
    await setup({ hold: mailHold({ ARIS_MAIL_HOLD_BEFORE: new Date(Date.now() - 60_000).toISOString() })! })
    const past = { internalDate: new Date(Date.now() - 3_600_000) }
    fm!.deliver('INBOX', mail({ id: 'c1', from: 'Cc <cc@y.vn>', to: 'khac@z.vn', cc: 'hotro@anphat.vn' }), past)
    fm!.deliver('INBOX', mail({ id: 'c2', from: 'San <no-reply@san.vn>' }), past)
    fm!.deliver('INBOX', mail({ id: 'c3', from: 'Mới <moi@y.vn>' }))
    await until(async () => heard.includes('moi@y.vn'))
    expect(heard).toEqual(['moi@y.vn'])
  } finally {
    h.d.workflowListen = before
  }
})

test('sau khôi phục: thư Đã gửi đọc bù không đóng việc chờ người của thư bị giữ', async () => {
  await setup({ hold: mailHold({ ARIS_MAIL_HOLD_BEFORE: new Date(Date.now() - 60_000).toISOString() })! })
  const past = (min: number) => ({ internalDate: new Date(Date.now() - min * 60_000) })
  fm!.deliver('INBOX', mail({ id: 's1' }), past(30))
  const th = await until(() => thread('hanh@x.vn'))
  await until(async () => (await thread('hanh@x.vn'))!.state === 'needs_human')
  fm!.deliver('Sent', mail({ id: 's2', from: 'hotro@anphat.vn', to: 'hanh@x.vn', body: 'Thu cu cua nhan vien' }), past(40))
  await until(async () => (await msgs(th.id)).some((m) => m.sender === 'staff'))
  expect(await thread('hanh@x.vn')).toMatchObject({ state: 'needs_human' })
  expect((await handoffs(th.id))[0]).toMatchObject({ reason: 'stale', answeredAt: null, closedAt: null })
  // Người trực trả lời sau lúc bật lại: tính như thường.
  fm!.deliver('Sent', mail({ id: 's3', from: 'hotro@anphat.vn', to: 'hanh@x.vn', body: 'Tra loi moi' }))
  await until(async () => (await thread('hanh@x.vn'))!.state === 'human')
  expect((await handoffs(th.id))[0]!.answeredAt).toBeTruthy()
})
