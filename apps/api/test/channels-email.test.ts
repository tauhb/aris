import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { channelSpaceKey, putFile, schema, seal, sealChannelCredential, sealChannelText } from '@aris/db'
import { ChannelsError } from '../src/channels/client.ts'
import { setupChannels } from './channels-setup.ts'

let s: Awaited<ReturnType<typeof setupChannels>>
const PASS = 'mat-khau-ung-dung-rat-bi-mat'
const sys = () => s.api.deps.systemDb
const BODY = { provider: 'other' as const, address: 'CSKH@AnPhat.vn', password: PASS, imap: { host: 'imap.anphat.vn', port: 993, secure: 'tls' as const }, smtp: { host: 'smtp.anphat.vn', port: 465, secure: 'tls' as const } }

beforeAll(async () => {
  s = await setupChannels()
  await sys().insert(schema.channel).values({ id: 'em1', orgId: s.orgId, spaceId: s.spaceId, ownerId: s.lanId, kind: 'email', name: 'Hỗ trợ An Phát', defaultBotId: s.botId, autoReplyStrangers: true, status: 'connected',
    externalRef: 'cskh@anphat.vn', signature: 'Thân mến', mailAliases: ['ban-hang@anphat.vn'],
    credential: sealChannelCredential(s.api.deps.env.masterKey, 'em1', { kind: 'email', address: 'cskh@anphat.vn', username: 'cskh@anphat.vn', password: PASS, provider: 'other', imap: { host: 'imap.anphat.vn', port: 993, secure: 'tls' }, smtp: { host: 'smtp.anphat.vn', port: 465, secure: 'tls' }, sentFolder: 'Sent' }) })
  await sys().insert(schema.channelMember).values({ channelId: 'em1', userId: s.minhId, orgId: s.orgId, addedBy: s.lanId })
})
afterAll(async () => { await s?.api.close() })

test('connectEmail: người không có quyền đặt bot bị FORBIDDEN, không gọi channels', async () => {
  const n = s.ch.calls.length
  await expect(s.minh.channels.connectEmail({ botId: s.botId, ...BODY })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(s.lan.channels.connectEmail({ botId: s.cliBotId, ...BODY })).rejects.toThrow('Bot chạy bằng CLI không trả lời khách được')
  expect(s.ch.calls.length).toBe(n)
})

test('connectEmail: chuyển ownerId từ phiên và space của bot; ghi audit không có mật khẩu', async () => {
  const r = await s.lan.channels.connectEmail({ botId: s.botId, name: 'CSKH', ...BODY })
  expect(r).toEqual({ channelId: 'e-new' })
  expect(s.ch.calls.at(-1)).toEqual(['connectEmail', { orgId: s.orgId, spaceId: s.spaceId, ownerId: s.lanId, botId: s.botId, name: 'CSKH', provider: 'other', address: 'cskh@anphat.vn', password: PASS, imap: BODY.imap, smtp: BODY.smtp }])
  const audit = await sys().select().from(schema.auditEvent).where(eq(schema.auditEvent.action, 'channels.connect'))
  expect(audit).toHaveLength(1)
  expect(audit[0]).toMatchObject({ orgId: s.orgId, actorUserId: s.lanId, targetKind: 'channel', targetId: 'e-new', detail: { kind: 'email', imapHost: 'imap.anphat.vn', smtpHost: 'smtp.anphat.vn' } })
})

test('connectEmail: thân sai bị chặn ở hợp đồng (provider other thiếu máy chủ, địa chỉ sai)', async () => {
  await expect(s.lan.channels.connectEmail({ botId: s.botId, provider: 'other', address: 'a@b.vn', password: PASS })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(s.lan.channels.connectEmail({ botId: s.botId, ...BODY, address: 'khong-phai' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('lỗi APP_REJECTED của channels đi nguyên câu và field, không lộ mật khẩu', async () => {
  s.ch.next.emailFail = () => new ChannelsError('APP_REJECTED', 'IMAP: sai mật khẩu', 'password')
  const e = await s.lan.channels.connectEmail({ botId: s.botId, ...BODY }).catch((x: unknown) => x) as { code: string; message: string; data?: { field?: string | null } }
  expect(e).toMatchObject({ code: 'BAD_REQUEST', message: 'IMAP: sai mật khẩu', data: { field: 'password' } })
  expect(JSON.stringify(e)).not.toContain(PASS)
  s.ch.next.emailFail = () => new ChannelsError('DUPLICATE', 'Không nối được hộp thư này. Nếu đây là hộp của bạn, liên hệ hỗ trợ aris.')
  await expect(s.lan.channels.connectEmail({ botId: s.botId, ...BODY })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Không nối được hộp thư này. Nếu đây là hộp của bạn, liên hệ hỗ trợ aris.' })
  delete s.ch.next.emailFail
})

test('reconnectEmail: chỉ người nối, chỉ kênh email; ghi audit; không lộ mật khẩu', async () => {
  await expect(s.minh.channels.reconnectEmail({ channelId: 'em1', password: PASS })).rejects.toThrow('Chỉ người nối kênh sửa được')
  await s.seedChannel('tg1')
  await expect(s.lan.channels.reconnectEmail({ channelId: 'tg1', password: PASS })).rejects.toThrow('không phải email')
  expect(await s.lan.channels.reconnectEmail({ channelId: 'em1', password: PASS })).toEqual({ ok: true })
  expect(s.ch.calls.at(-1)).toEqual(['reconnectEmail', { channelId: 'em1', password: PASS }])
  const audit = await sys().select().from(schema.auditEvent).where(eq(schema.auditEvent.action, 'channels.reconnect'))
  expect(audit).toHaveLength(1)
  expect(audit[0]).toMatchObject({ targetId: 'em1', detail: { kind: 'email', imapHost: 'imap.anphat.vn', smtpHost: 'smtp.anphat.vn' } })
})

test('mật khẩu không xuất hiện ở audit, danh sách kênh, chi tiết kênh', async () => {
  const dump = JSON.stringify([await sys().select().from(schema.auditEvent), await s.lan.channels.list(), await s.lan.channels.get({ channelId: 'em1' })])
  expect(dump).not.toContain(PASS)
})

test('update: chữ ký 501 ký tự, bí danh 11 mục hoặc sai địa chỉ → BAD_REQUEST', async () => {
  await expect(s.lan.channels.update({ channelId: 'em1', patch: { signature: 'x'.repeat(501) } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(s.lan.channels.update({ channelId: 'em1', patch: { mailAliases: Array.from({ length: 11 }, (_, i) => `a${i}@anphat.vn`) } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(s.lan.channels.update({ channelId: 'em1', patch: { mailAliases: ['khong-phai-dia-chi'] } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('update: lưu chữ ký (rỗng thành null) và bí danh chữ thường, bỏ trùng; kênh không phải email bị từ chối', async () => {
  const d = await s.lan.channels.update({ channelId: 'em1', patch: { signature: ' Trân trọng, CSKH ', mailAliases: ['Ban-Hang@AnPhat.vn', 'ban-hang@anphat.vn', 'hotro@anphat.vn'] } })
  expect(d.mail).toEqual({ address: 'cskh@anphat.vn', imapHost: 'imap.anphat.vn', sentFolder: 'Sent', signature: 'Trân trọng, CSKH', aliases: ['ban-hang@anphat.vn', 'hotro@anphat.vn'] })
  expect((await s.lan.channels.update({ channelId: 'em1', patch: { signature: '   ' } })).mail?.signature).toBeNull()
  await expect(s.lan.channels.update({ channelId: 'tg1', patch: { signature: 'x' } })).rejects.toThrow('Chỉ kênh email')
  await expect(s.minh.channels.update({ channelId: 'em1', patch: { signature: 'x' } })).rejects.toThrow('Chỉ người nối kênh sửa được')
})

test('danh sách kênh email có khối mail; kênh khác không có', async () => {
  const row = (await s.lan.channels.list()).mine.find((c) => c.id === 'em1')!
  expect(row.mail).toMatchObject({ address: 'cskh@anphat.vn', imapHost: 'imap.anphat.vn', sentFolder: 'Sent' })
  expect((await s.lan.channels.list()).mine.find((c) => c.id === 'tg1')!.mail).toBeUndefined()
})

test('tắt customer_care thì connectEmail, reconnectEmail, mailOriginal trả FEATURE_OFF', async () => {
  await s.quan.admin.features.set({ key: 'customer_care', enabled: false })
  const off = { code: 'FORBIDDEN', message: 'FEATURE_OFF' }
  await expect(s.lan.channels.connectEmail({ botId: s.botId, ...BODY })).rejects.toMatchObject(off)
  await expect(s.lan.channels.reconnectEmail({ channelId: 'em1', password: PASS })).rejects.toMatchObject(off)
  await expect(s.lan.channels.mailOriginal({ messageId: 'x' })).rejects.toMatchObject(off)
  await s.quan.admin.features.set({ key: 'customer_care', enabled: true })
})

async function seedMail() {
  const key = await channelSpaceKey(sys(), s.api.deps.env.masterKey, s.spaceId)
  await sys().insert(schema.channelContact).values({ id: 'k-hanh', orgId: s.orgId, channelId: 'em1', externalId: 'hanh@x.vn', displayName: 'Chị Hạnh', state: 'allowed' })
  await sys().insert(schema.channelThread).values({ id: 'th-hanh', orgId: s.orgId, channelId: 'em1', kind: 'direct', externalId: 'hanh@x.vn', contactId: 'k-hanh', botId: s.botId, state: 'bot', lastMessageAt: new Date() })
  const mail = async (o: { id: string; folder: 'inbox' | 'sent'; at: Date; subject: string | null; full: string | null; short: string; replyTo?: string; to?: string[]; cc?: string[]; ccOnly?: boolean }) => {
    const rfc = `<${o.id}@x.vn>`
    await sys().insert(schema.channelMessage).values({ id: o.id, orgId: s.orgId, channelId: 'em1', threadId: 'th-hanh', direction: o.folder === 'inbox' ? 'in' : 'out', sender: o.folder === 'inbox' ? 'contact' : 'staff', contactId: o.folder === 'inbox' ? 'k-hanh' : null,
      externalId: rfc, text: sealChannelText(key, o.id, o.short), createdAt: o.at })
    await sys().insert(schema.channelMail).values({ messageId: o.id, orgId: s.orgId, channelId: 'em1', threadId: 'th-hanh', rfcId: rfc, subject: o.subject ? seal(key, o.subject, `channel_mail:${o.id}`) : null,
      fullText: o.full ? seal(key, o.full, `channel_mail:${o.id}`) : null, replyTo: o.replyTo ?? null, fromAddr: o.folder === 'inbox' ? 'hanh@x.vn' : 'cskh@anphat.vn', toAddrs: o.to ?? ['cskh@anphat.vn'], ccAddrs: o.cc ?? [], ccOnly: o.ccOnly ?? false, folder: o.folder,
      sentAt: new Date('2026-11-11T03:00:00Z'), createdAt: o.at })
  }
  await mail({ id: 'm-in1', folder: 'inbox', at: new Date(Date.now() - 3000), subject: 'Hỏi giá sản phẩm', full: 'Chào shop,\nCho mình hỏi giá.\n> trích dẫn cũ', short: 'Cho mình hỏi giá.', cc: ['sep@x.vn'], ccOnly: true })
  await mail({ id: 'm-out1', folder: 'sent', at: new Date(Date.now() - 2000), subject: 'Re: Hỏi giá sản phẩm', full: 'Dạ giá 100k.', short: 'Dạ giá 100k.', to: ['hanh@x.vn'] })
  await mail({ id: 'm-in2', folder: 'inbox', at: new Date(Date.now() - 1000), subject: 'RE: Hỏi giá sản phẩm', full: 'Cảm ơn shop', short: 'Cảm ơn shop', replyTo: 'hanh.cty@x.vn' })
  // Tệp đính kèm của thư m-in1: tin tệp cùng hội thoại, externalId = mã thư + ':f0'.
  const f = await sys().transaction((tx) => putFile(tx, s.api.deps.env.masterKey, { botId: s.botId, folder: 'guest-uploads', name: 'bao-gia.pdf', mime: 'application/pdf', data: Buffer.from('%PDF-1.4 gia'), createdBy: null }))
  await sys().insert(schema.channelMessage).values({ id: 'm-f0', orgId: s.orgId, channelId: 'em1', threadId: 'th-hanh', direction: 'in', sender: 'contact', contactId: 'k-hanh', externalId: '<m-in1@x.vn>:f0', fileId: f.id, createdAt: new Date(Date.now() - 2900) })
}

test('mailOriginal: người trực thấy đủ trường, text là toàn văn; người không trực NOT_FOUND', async () => {
  await seedMail()
  expect(await s.minh.channels.mailOriginal({ messageId: 'm-in1' })).toEqual({
    from: 'hanh@x.vn', to: ['cskh@anphat.vn'], cc: ['sep@x.vn'], at: '2026-11-11T03:00:00.000Z', subject: 'Hỏi giá sản phẩm', text: 'Chào shop,\nCho mình hỏi giá.\n> trích dẫn cũ',
    files: [{ id: expect.any(String), name: 'bao-gia.pdf' }],
  })
  await expect(s.thao.channels.mailOriginal({ messageId: 'm-in1' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(s.minh.channels.mailOriginal({ messageId: 'khong-co' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  // Thư không có tệp: files rỗng.
  expect((await s.minh.channels.mailOriginal({ messageId: 'm-out1' })).files).toEqual([])
})

test('thread: mỗi tin email có subject và mailFolder; mailTo là địa chỉ trả lời của thư khách mới nhất với Re: một lần', async () => {
  const t = await s.minh.channels.thread({ threadId: 'th-hanh' })
  const byId = new Map(t.messages.map((m) => [m.id, m]))
  expect(byId.get('m-in1')).toMatchObject({ subject: 'Hỏi giá sản phẩm', mailFolder: 'inbox', text: 'Cho mình hỏi giá.', ccOnly: true })
  expect(byId.get('m-in2')?.ccOnly).toBe(false)
  expect(byId.get('m-out1')).toMatchObject({ subject: 'Re: Hỏi giá sản phẩm', mailFolder: 'sent' })
  expect(byId.get('m-f0')).toMatchObject({ subject: null, mailFolder: null, ccOnly: null })
  expect(t.mailTo).toEqual({ address: 'hanh.cty@x.vn', subject: 'Re: Hỏi giá sản phẩm' })
})

test('thread của kênh khác: mailTo null, subject và mailFolder null', async () => {
  const key = await channelSpaceKey(sys(), s.api.deps.env.masterKey, s.spaceId)
  await sys().insert(schema.channelContact).values({ id: 'k-tg', orgId: s.orgId, channelId: 'tg1', externalId: 'k', displayName: 'Khách', state: 'allowed' })
  await sys().insert(schema.channelThread).values({ id: 'th-tg', orgId: s.orgId, channelId: 'tg1', kind: 'direct', externalId: 'k', contactId: 'k-tg', botId: s.botId, state: 'bot', lastMessageAt: new Date() })
  const mid = randomUUID()
  await sys().insert(schema.channelMessage).values({ id: mid, orgId: s.orgId, channelId: 'tg1', threadId: 'th-tg', direction: 'in', sender: 'contact', contactId: 'k-tg', text: sealChannelText(key, mid, 'chào') })
  await sys().insert(schema.channelMember).values({ channelId: 'tg1', userId: s.minhId, orgId: s.orgId, addedBy: s.lanId })
  const t = await s.minh.channels.thread({ threadId: 'th-tg' })
  expect(t.mailTo).toBeNull()
  expect(t.messages[0]).toMatchObject({ subject: null, mailFolder: null, ccOnly: null })
})
