import { and, eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { channelSpaceKey, openChannelText, insertChannelMessage, enqueueChannelOutbox, putFile, schema, sealChannelCredential } from '@aris/db'
import { startFakeMail, type FakeMail } from '@aris/testkit'
import { simpleParser } from 'mailparser'
import { makeAdapters } from '../src/adapters/index.ts'
import { EmailAdapter } from '../src/adapters/email.ts'
import { openMailText, saveMail } from '../src/email/store.ts'
import { ingest } from '../src/ingest.ts'
import { RETRY_MS } from '../src/outbox.ts'
import { type Harness, startHarness } from './harness.ts'

let h: Harness
let fm: FakeMail
let seq = 0
beforeAll(async () => {
  h = await startHarness()
  h.d.adapters = makeAdapters({ master: h.master, telegramApiUrl: h.tg.url, publicUrl: 'http://127.0.0.1:1', mailAllowPrivate: true })
})
afterAll(async () => { await h.close() })
beforeEach(async () => { fm = await startFakeMail() })
// Dọn dòng còn chờ thử lại để không bị gửi nhầm sang máy chủ giả của test sau.
afterEach(async () => { await fm.close(); await h.db.update(schema.channelOutbox).set({ state: 'failed' }).where(eq(schema.channelOutbox.state, 'queued')) })

/** Kênh email mới nối vào máy chủ thư giả. */
async function mkChannel(o: { provider?: 'google' | 'other'; signature?: string | null; sentFolder?: string | null } = {}) {
  const id = `e${++seq}`
  const cred = { kind: 'email' as const, address: fm.user, username: fm.user, password: fm.pass, provider: o.provider ?? 'other', imap: { host: fm.host, port: fm.imapPort, secure: 'tls' as const },
    smtp: { host: fm.host, port: fm.smtpPort, secure: 'tls' as const }, sentFolder: o.sentFolder === undefined ? 'Sent' : o.sentFolder }
  await h.db.insert(schema.channel).values({ id, orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'email', name: 'Hỗ trợ An Phát', defaultBotId: 'b1', autoReplyStrangers: true,
    credential: sealChannelCredential(h.master, id, cred), externalRef: `${id}.${fm.user}`, signature: o.signature ?? null })
  return id
}

/** Khách nhắn một thư: ghi tin vào, dòng channel_mail inbox (tiêu đề niêm). Chưa chạy bot. */
async function customerMail(chId: string, o: { from?: string; replyTo?: string | null; subject?: string | null; withMail?: boolean } = {}) {
  const from = o.from ?? `khach${++seq}@x.vn`
  await ingest(h.d, chId, { type: 'message', message: { thread: { kind: 'direct', externalId: from, title: 'Chị Hạnh' }, from: { externalId: from, name: 'Chị Hạnh' },
    externalId: `<k${seq}@x>`, text: 'Cho chị xin báo giá', mentionsBot: true, at: h.now() } })
  const [th] = await h.db.select().from(schema.channelThread).where(and(eq(schema.channelThread.channelId, chId), eq(schema.channelThread.externalId, from)))
  const [m] = await h.db.select().from(schema.channelMessage).where(and(eq(schema.channelMessage.threadId, th!.id), eq(schema.channelMessage.direction, 'in')))
  if (o.withMail !== false) {
    await h.db.transaction((tx) => saveMail(tx, h.d, { messageId: m!.id, orgId: 'o1', channelId: chId, threadId: th!.id, folder: 'inbox', rfcId: '<k1@x>', inReplyTo: null, refs: [],
      subject: o.subject === undefined ? 'Báo giá' : o.subject, fullText: 'Cho chị xin báo giá', replyTo: o.replyTo ?? null, fromAddr: from, toAddrs: [fm.user], ccAddrs: [], ccOnly: false, sentAt: new Date('2026-12-06T02:53:00Z') }))
  }
  return th!
}
/** Bot trả lời qua TurnWorker rồi gửi hết hàng đợi. */
async function botReplies() {
  h.advance(60_000)
  await h.turnWorker.tick()
  h.advance(60_000)
  while (await h.outbox.tick()) { /* gửi hết */ }
}
const outboxOf = async (threadId: string) => {
  const [r] = await h.db.select().from(schema.channelOutbox).innerJoin(schema.channelMessage, eq(schema.channelMessage.id, schema.channelOutbox.messageId))
    .where(eq(schema.channelMessage.threadId, threadId)).orderBy(schema.channelOutbox.createdAt)
  return r!
}
const parsed = async (i = 0) => simpleParser(fm.sent()[i]!.raw)
const hdr = (p: Awaited<ReturnType<typeof parsed>>, k: string) => p.headers.get(k)
const staffReply = async (th: { id: string }, chId: string, extra: { fileId?: string } = {}) => {
  const id = await h.db.transaction(async (tx) => {
    const id = await insertChannelMessage(tx, h.master, { ch: { id: chId, orgId: 'o1', spaceId: 's1' }, threadId: th.id, direction: 'out', sender: 'staff', staffId: 'lan',
      text: extra.fileId ? null : 'Em gửi chị báo giá ạ.', fileId: extra.fileId ?? null, at: h.now() })
    await enqueueChannelOutbox(tx, { id: chId, orgId: 'o1' }, id!, h.now())
    return id!
  })
  h.advance(1000)
  while (await h.outbox.tick()) { /* gửi hết */ }
  return id
}

describe('gửi thư trả lời', () => {
  it('bot trả lời đúng luồng: Re:, In-Reply-To, References, Message-ID, Auto-Submitted, chữ ký là tên kênh', async () => {
    const ch = await mkChannel()
    const th = await customerMail(ch)
    await botReplies()
    expect(fm.sent()).toHaveLength(1)
    const p = await parsed()
    expect(p.subject).toBe('Re: Báo giá')
    expect(p.inReplyTo).toBe('<k1@x>'); expect([p.references].flat()).toEqual(['<k1@x>'])
    const [out] = await h.db.select().from(schema.channelMessage).where(and(eq(schema.channelMessage.threadId, th.id), eq(schema.channelMessage.direction, 'out')))
    expect(p.messageId).toBe(`<ch-${out!.id}@aris.channel>`)
    expect(hdr(p, 'auto-submitted')).toBe('auto-replied'); expect(hdr(p, 'x-aris-channel')).toBe('1')
    expect(p.text).toContain('Dạ, Tín chào chị.'); expect(p.text).toContain('-- \nHỗ trợ An Phát'); expect(p.text).toContain('> Cho chị xin báo giá')
    expect(fm.sent()[0]!.to).toEqual([th.externalId])
    const [mail] = await h.db.select().from(schema.channelMail).where(and(eq(schema.channelMail.threadId, th.id), eq(schema.channelMail.folder, 'outbox')))
    expect(mail!.rfcId).toBe(p.messageId); expect(mail!.inReplyTo).toBe('<k1@x>')
    expect((await outboxOf(th.id)).channel_outbox.state).toBe('sent')
  })
  it('Reply-To khác From: bot chỉ trả về From (chống giả mạo)', async () => {
    const th = await customerMail(await mkChannel(), { replyTo: 'KETOAN@x.vn' })
    await botReplies()
    expect(fm.sent()[0]!.to).toEqual([th.externalId])
  })
  it('Reply-To trùng From (khác hoa thường): bot vẫn trả về From', async () => {
    const th = await customerMail(await mkChannel(), { from: 'abc@x.vn', replyTo: 'ABC@x.vn' })
    await botReplies()
    expect(fm.sent()[0]!.to).toEqual([th.externalId])
  })
  it('người trực gửi: vẫn theo Reply-To', async () => {
    const ch = await mkChannel()
    const th = await customerMail(ch, { replyTo: 'ketoan@x.vn' })
    await staffReply(th, ch)
    expect(fm.sent()[0]!.to).toEqual(['ketoan@x.vn'])
  })
  it('người trực gửi: không có Auto-Submitted', async () => {
    const ch = await mkChannel()
    const th = await customerMail(ch)
    await staffReply(th, ch)
    const p = await parsed()
    expect(hdr(p, 'auto-submitted')).toBeUndefined(); expect(hdr(p, 'x-aris-channel')).toBeUndefined()
    expect(p.text).toContain('Em gửi chị báo giá ạ.')
  })
  it('tin tệp: đính kèm, cùng In-Reply-To', async () => {
    const ch = await mkChannel()
    const th = await customerMail(ch)
    const f = await h.db.transaction((tx) => putFile(tx, h.master, { botId: 'b1', name: 'bao-gia.pdf', mime: 'application/pdf', data: Buffer.from('%PDF-1.7 báo giá'), createdBy: 'lan' }))
    await staffReply(th, ch, { fileId: f.id })
    const p = await parsed()
    expect(p.inReplyTo).toBe('<k1@x>'); expect(p.attachments.map((a) => a.filename)).toEqual(['bao-gia.pdf'])
    expect(p.attachments[0]!.content.toString()).toBe('%PDF-1.7 báo giá')
    expect(p.text!.startsWith('\n\n-- \n')).toBe(true) // tệp không kèm chữ: thân thư rỗng, không có câu tự thêm
  })
  it('tệp 21 MB: từ chối bad_request (kho tệp tối đa 10 MB nên đây là lớp chặn dự phòng), không gửi', async () => {
    const a = new EmailAdapter({ channelId: 'x', allowPrivate: true, cred: { kind: 'email', address: fm.user, username: fm.user, password: fm.pass, provider: 'other', imap: { host: fm.host, port: fm.imapPort, secure: 'tls' }, smtp: { host: fm.host, port: fm.smtpPort, secure: 'tls' }, sentFolder: null } })
    const mail = { to: 'k@x.vn', subject: 'A', prev: { rfcId: '<k1@x>', refs: [], at: new Date(), fromName: 'K', fromAddr: 'k@x.vn', newPart: 'a' }, byBot: false, messageId: '<ch-1@aris.channel>', signature: 's', tz: 'Asia/Ho_Chi_Minh', boxName: 'b' }
    await expect(a.send({ kind: 'direct', externalId: 'k@x.vn' }, { file: { name: 'lon.bin', mime: 'application/octet-stream', data: Buffer.alloc(21 * 1024 * 1024, 1) } }, { mail }))
      .rejects.toMatchObject({ kind: 'permanent', code: 'bad_request' })
    expect(fm.sent()).toHaveLength(0)
  })
  it('lỗi SMTP: 451 thử lại sau; 550 failed smtp:550; 535 failed và kênh mất kết nối (auth)', async () => {
    const ch = await mkChannel()
    const th = await customerMail(ch)
    fm.failNext(451)
    await botReplies()
    let o = (await outboxOf(th.id)).channel_outbox
    expect([o.state, o.attempts, o.nextAt.getTime() - h.now().getTime() <= RETRY_MS[0]!]).toEqual(['queued', 1, true])
    fm.failNext(550)
    h.advance(RETRY_MS[0]! + 1); while (await h.outbox.tick()) { /* thử lại */ }
    o = (await outboxOf(th.id)).channel_outbox
    expect([o.state, o.lastError]).toEqual(['failed', 'smtp:550'])
    const ch2 = await mkChannel()
    const th2 = await customerMail(ch2)
    fm.failNext(535)
    await botReplies()
    o = (await outboxOf(th2.id)).channel_outbox
    expect([o.state, o.lastError]).toEqual(['failed', 'smtp:535'])
    const [c] = await h.db.select().from(schema.channel).where(eq(schema.channel.id, ch2))
    expect([c!.status, c!.statusDetail]).toEqual(['disconnected', 'auth'])
  })
  it('mật khẩu đổi (đăng nhập SMTP thật sự lỗi): failed, kênh mất kết nối', async () => {
    const ch = await mkChannel()
    const th = await customerMail(ch)
    fm.setPass('doi-mat-khau')
    await botReplies()
    const [c] = await h.db.select().from(schema.channel).where(eq(schema.channel.id, ch))
    expect((await outboxOf(th.id)).channel_outbox.state).toBe('failed'); expect(c!.status).toBe('disconnected')
  })
  it('provider other: có bản trong Sent (\\Seen); google tự lưu: đúng một bản', async () => {
    const th = await customerMail(await mkChannel({ provider: 'other' }))
    await botReplies()
    expect(fm.folder('Sent').messages).toHaveLength(1)
    expect([...fm.folder('Sent').messages[0]!.flags]).toContain('\\Seen')
    expect((await simpleParser(fm.folder('Sent').messages[0]!.raw)).subject).toBe('Re: Báo giá')
    expect(th.id).toBeTruthy()
    await fm.close(); fm = await startFakeMail(); fm.autoSent = true
    await customerMail(await mkChannel({ provider: 'google' }))
    await botReplies()
    expect(fm.folder('Sent').messages).toHaveLength(1)
  })
  it('APPEND lỗi (không có thư mục Đã gửi) không làm thư đã gửi thành lỗi', async () => {
    const th = await customerMail(await mkChannel({ sentFolder: 'khong-co' }))
    await botReplies()
    expect(fm.sent()).toHaveLength(1); expect((await outboxOf(th.id)).channel_outbox.state).toBe('sent')
  })
  it('hết lượt thử: last_error giữ mã SMTP (smtp:451), không còn upstream trần', async () => {
    const th = await customerMail(await mkChannel())
    fm.failNext(451, 20)
    await botReplies()
    for (const ms of RETRY_MS) { h.advance(ms + 1); while (await h.outbox.tick()) { /* thử lại */ } }
    const o = (await outboxOf(th.id)).channel_outbox
    expect([o.state, o.lastError]).toEqual(['failed', 'smtp:451'])
  })
  it('tiêu đề và toàn văn channel_mail niêm với AAD channel_mail:<id>, không mở được bằng AAD của tin', async () => {
    const th = await customerMail(await mkChannel())
    const [row] = await h.db.select().from(schema.channelMail).where(eq(schema.channelMail.threadId, th.id))
    const key = await channelSpaceKey(h.db, h.master, 's1')
    expect(openMailText(key, row!.messageId, row!.subject!)).toBe('Báo giá')
    expect(openMailText(key, row!.messageId, row!.fullText!)).toBe('Cho chị xin báo giá')
    expect(() => openChannelText(key, row!.messageId, row!.subject!)).toThrow()
    expect(() => openChannelText(key, row!.messageId, row!.fullText!)).toThrow()
  })
  it('hội thoại chưa có thư khách: failed bad_request, không gửi', async () => {
    const th = await customerMail(await mkChannel(), { withMail: false })
    await botReplies()
    const o = (await outboxOf(th.id)).channel_outbox
    expect([o.state, o.lastError]).toEqual(['failed', 'bad_request']); expect(fm.sent()).toHaveLength(0)
  })
  it('kết nối SMTP tới host riêng khi không allowPrivate: bị từ chối, không gửi', async () => {
    const ch = await mkChannel()
    const th = await customerMail(ch)
    const saved = h.d.adapters
    h.d.adapters = makeAdapters({ master: h.master, telegramApiUrl: h.tg.url, publicUrl: 'http://127.0.0.1:1' })
    try { await botReplies() } finally { h.d.adapters = saved }
    expect(fm.sent()).toHaveLength(0); expect((await outboxOf(th.id)).channel_outbox.state).not.toBe('sent')
  })
})
