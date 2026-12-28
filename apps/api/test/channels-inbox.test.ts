import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { channelSpaceKey, openChannelText, putFile, schema, sealChannelText, withTenant } from '@aris/db'
import { setupChannels } from './channels-setup.ts'

let s: Awaited<ReturnType<typeof setupChannels>>
let api: typeof s.api, ch: typeof s.ch, minh: typeof s.minh, thao: typeof s.thao
let orgId = '', spaceId = '', botId = '', cliBotId = '', minhId = ''
beforeAll(async () => {
  s = await setupChannels()
  ;({ api, ch, minh, thao, orgId, spaceId, botId, cliBotId, minhId } = s)
  await s.seedChannel('c1')
  await api.deps.systemDb.insert(schema.channelMember).values({ channelId: 'c1', userId: minhId, orgId, addedBy: s.lanId })
})
afterAll(async () => { await s?.api.close() })

const sys = () => api.deps.systemDb
async function seedThread(id: string, o: { name: string; kind?: 'direct' | 'group'; state?: string; contactState?: string; texts: Array<['contact' | 'bot', string]> }) {
  const key = await channelSpaceKey(sys(), api.deps.env.masterKey, spaceId)
  const contactId = `k-${id}`
  await sys().insert(schema.channelContact).values({ id: contactId, orgId, channelId: 'c1', externalId: id, displayName: o.name, state: o.contactState ?? 'allowed' })
  await sys().insert(schema.channelThread).values({ id, orgId, channelId: 'c1', kind: o.kind ?? 'direct', externalId: id, title: o.kind === 'group' ? o.name : null, contactId: o.kind === 'group' ? null : contactId,
    botId: o.state === 'pending_group' ? null : botId, state: o.state ?? 'bot', lastMessageAt: new Date() })
  for (const [sender, text] of o.texts) {
    const mid = randomUUID()
    await sys().insert(schema.channelMessage).values({ id: mid, orgId, channelId: 'c1', threadId: id, direction: sender === 'contact' ? 'in' : 'out', sender, contactId: sender === 'contact' ? contactId : null, text: sealChannelText(key, mid, text) })
  }
}

test('lọc hộp thư: Cần người, Ai đang nhắn tới, Nhóm chờ duyệt, Của tôi; chữ tin giải mã cho người trực', async () => {
  await seedThread('t-hanh', { name: 'Chị Hạnh', state: 'needs_human', texts: [['contact', 'Cho chị gặp nhân viên']] })
  await seedThread('t-anh', { name: 'Ngọc Ánh', contactState: 'new', texts: [['contact', 'Shop ơi']] })
  await seedThread('t-nhom', { name: 'Đại lý miền Nam', kind: 'group', state: 'pending_group', texts: [] })
  const all = await minh.channels.inbox({ filter: 'all' })
  expect(all.counts).toMatchObject({ all: 3, needs: 1, strangers: 1, groups: 1, mine: 0 })
  expect((await minh.channels.inbox({ filter: 'needs' })).items.map((t) => [t.title, t.lastText])).toEqual([['Chị Hạnh', 'Cho chị gặp nhân viên']])
  expect((await minh.channels.inbox({ filter: 'strangers' })).items[0]).toMatchObject({ title: 'Ngọc Ánh', stranger: true })
  await minh.channels.assign({ threadId: 't-hanh', userId: minhId })
  expect((await minh.channels.inbox({ filter: 'mine' })).items.map((t) => t.id)).toEqual(['t-hanh'])
  expect((await thao.channels.inbox({ filter: 'all' })).items).toEqual([])
})

test('chữ xem trước bỏ ghi chú hệ thống: tin cuối là ghi chú nguồn thì lấy tin bot trước đó', async () => {
  await seedThread('t-nguon', { name: 'Anh Nguồn', texts: [['contact', 'Đổi trả thế nào?'], ['bot', 'Đổi được trong 7 ngày [1].']] })
  const key = await channelSpaceKey(sys(), api.deps.env.masterKey, spaceId)
  const mid = randomUUID()
  await sys().insert(schema.channelMessage).values({ id: mid, orgId, channelId: 'c1', threadId: 't-nguon', direction: 'out', sender: 'system', text: sealChannelText(key, mid, 'Nguồn bot dùng: [1] Chính sách'), createdAt: new Date(Date.now() + 1000) })
  const it = (await minh.channels.inbox({ filter: 'all' })).items.find((t) => t.id === 't-nguon')
  expect(it?.lastText).toBe('Đổi được trong 7 ngày [1].')
})

test('người trực trả lời thay bot: tin của người trực vào hàng đợi, hội thoại tiếp quản 10 phút, nhắc hàng đợi', async () => {
  await minh.channels.send({ threadId: 't-hanh', text: 'Dạ em Minh đây, chị cần gì ạ?' })
  const [th] = await sys().select().from(schema.channelThread).where(eq(schema.channelThread.id, 't-hanh'))
  expect(th!.state).toBe('human')
  expect(th!.humanUntil!.getTime() - Date.now()).toBeGreaterThan(590_000)
  const d = await minh.channels.thread({ threadId: 't-hanh' })
  expect(d.messages.at(-1)).toMatchObject({ sender: 'staff', senderName: 'Minh', text: 'Dạ em Minh đây, chị cần gì ạ?', pending: true })
  expect(ch.calls.at(-1)).toEqual(['kick', null])
  await minh.channels.release({ threadId: 't-hanh' })
  expect((await sys().select().from(schema.channelThread).where(eq(schema.channelThread.id, 't-hanh')))[0]!.state).toBe('bot')
})

test('cho bot trả lời người lạ, chặn, duyệt và từ chối nhóm, cho tiếp hôm nay', async () => {
  await expect(minh.channels.allowStranger({ threadId: 't-anh', botId })).rejects.toThrow('Chỉ chủ bot hoặc quản trị mới đặt bot này trả lời khách')
  await expect(s.lan.channels.allowStranger({ threadId: 't-anh', botId: cliBotId })).rejects.toThrow('Bot chạy bằng CLI không trả lời khách được')
  await s.lan.channels.allowStranger({ threadId: 't-anh', botId })
  const [a] = await sys().select().from(schema.channelThread).where(eq(schema.channelThread.id, 't-anh'))
  expect(a!.botId).toBe(botId); expect(a!.turnDueAt).not.toBeNull()
  await minh.channels.block({ threadId: 't-anh' })
  expect((await sys().select().from(schema.channelContact).where(eq(schema.channelContact.id, 'k-t-anh')))[0]!.state).toBe('blocked')
  await expect(minh.channels.approveGroup({ threadId: 't-nhom', botId })).rejects.toThrow('Chỉ chủ bot hoặc quản trị')
  await s.lan.channels.approveGroup({ threadId: 't-nhom', botId })
  expect((await sys().select().from(schema.channelThread).where(eq(schema.channelThread.id, 't-nhom')))[0]!.state).toBe('bot')
  await seedThread('t-nhom2', { name: 'Nhóm lạ', kind: 'group', state: 'pending_group', texts: [] })
  await minh.channels.rejectGroup({ threadId: 't-nhom2' })
  expect(ch.calls.at(-1)).toEqual(['leave', { threadId: 't-nhom2' }])
  await sys().update(schema.channelThread).set({ state: 'limited', turnDueAt: null }).where(eq(schema.channelThread.id, 't-hanh'))
  await minh.channels.overrideToday({ threadId: 't-hanh' })
  const [h] = await sys().select().from(schema.channelThread).where(eq(schema.channelThread.id, 't-hanh'))
  expect(h!.state).toBe('bot'); expect(h!.limitOverrideDay).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  // Không hẹn lượt thừa: tin lúc chạm giới hạn đã đánh đọc.
  expect(h!.turnDueAt).toBeNull()
})

test('nháp chờ duyệt: sửa rồi gửi vào hàng đợi; bỏ thì xoá; tin lỗi Gửi lại về queued', async () => {
  const key = await channelSpaceKey(sys(), api.deps.env.masterKey, spaceId)
  const d1 = randomUUID(), d2 = randomUUID(), f1 = randomUUID()
  // Một lệnh chèn nhiều dòng: created_at mặc định now() trùng nhau nên thứ tự không chắc; đặt mốc riêng.
  await sys().insert(schema.channelMessage).values([
    { id: d1, orgId, channelId: 'c1', threadId: 't-hanh', direction: 'out', sender: 'bot', text: sealChannelText(key, d1, 'Nháp 1'), draft: true, createdAt: new Date(Date.now() + 1) },
    { id: d2, orgId, channelId: 'c1', threadId: 't-hanh', direction: 'out', sender: 'bot', text: sealChannelText(key, d2, 'Nháp 2'), draft: true, createdAt: new Date(Date.now() + 2) },
    { id: f1, orgId, channelId: 'c1', threadId: 't-hanh', direction: 'out', sender: 'bot', text: sealChannelText(key, f1, 'Tin lỗi'), createdAt: new Date(Date.now() + 3) },
  ])
  await sys().insert(schema.channelOutbox).values({ orgId, channelId: 'c1', messageId: f1, state: 'failed', attempts: 6, lastError: 'blocked' })
  const t = await minh.channels.thread({ threadId: 't-hanh' })
  expect(t.needsHuman).toBe(true)
  expect(t.messages.filter((m) => m.draft).map((m) => m.text)).toEqual(['Nháp 1', 'Nháp 2'])
  expect(t.messages.find((m) => m.id === f1)).toMatchObject({ failed: true })
  await minh.channels.draftSend({ messageId: d1, text: 'Nháp 1 đã sửa' })
  const [m1] = await sys().select().from(schema.channelMessage).where(eq(schema.channelMessage.id, d1))
  expect(m1!.draft).toBe(false); expect(openChannelText(key, d1, m1!.text!)).toBe('Nháp 1 đã sửa')
  expect(await sys().select().from(schema.channelOutbox).where(eq(schema.channelOutbox.messageId, d1))).toHaveLength(1)
  await minh.channels.draftDiscard({ messageId: d2 })
  expect(await sys().select().from(schema.channelMessage).where(eq(schema.channelMessage.id, d2))).toHaveLength(0)
  await minh.channels.retry({ messageId: f1 })
  expect((await sys().select().from(schema.channelOutbox).where(eq(schema.channelOutbox.messageId, f1)))[0]).toMatchObject({ state: 'queued', attempts: 0 })
})

test('đếm chưa đọc và cảnh báo: chỉ tên kênh và loại việc', async () => {
  const s = await minh.channels.summary()
  expect(s.show).toBe(true)
  expect(s.unread).toBeGreaterThan(0)
  expect(JSON.stringify(s)).not.toMatch(/Cho chị|Shop ơi|Nháp/)
  await minh.channels.markRead({ threadId: 't-hanh' })
  expect((await minh.channels.inbox({ filter: 'all' })).items.find((t) => t.id === 't-hanh')!.unread).toBe(false)
})

test('7A: summary có số hội thoại Cần người, bằng số đếm của tab Cần người', async () => {
  const s = await minh.channels.summary()
  expect(s.needs).toBe((await minh.channels.inbox({ filter: 'all' })).counts.needs)
})

test('nhóm chờ duyệt: không tiếp quản, không đổi bot, không gửi; allowStranger chỉ cho khách mới; trả bot chỉ khi đang tiếp quản', async () => {
  await seedThread('t-nhom3', { name: 'Nhóm chờ', kind: 'group', state: 'pending_group', texts: [] })
  await expect(minh.channels.takeover({ threadId: 't-nhom3' })).rejects.toThrow('Duyệt nhóm này trước đã')
  await expect(s.lan.channels.setBot({ threadId: 't-nhom3', botId })).rejects.toThrow('Duyệt nhóm này trước đã')
  await expect(minh.channels.send({ threadId: 't-nhom3', text: 'xin chào' })).rejects.toThrow('Duyệt nhóm trước khi trả lời')
  await expect(s.lan.channels.allowStranger({ threadId: 't-nhom3', botId })).rejects.toThrow('Chỉ áp cho khách mới nhắn tới')
  await minh.channels.release({ threadId: 't-nhom3' })
  expect((await sys().select().from(schema.channelThread).where(eq(schema.channelThread.id, 't-nhom3')))[0]!.state).toBe('pending_group')
  await seedThread('t-quen', { name: 'Khách quen', texts: [['contact', 'hi']] })
  await expect(s.lan.channels.allowStranger({ threadId: 't-quen', botId })).rejects.toThrow('Chỉ áp cho khách mới nhắn tới')
  await sys().update(schema.channelThread).set({ state: 'limited' }).where(eq(schema.channelThread.id, 't-quen'))
  await minh.channels.release({ threadId: 't-quen' })
  expect((await sys().select().from(schema.channelThread).where(eq(schema.channelThread.id, 't-quen')))[0]!.state).toBe('limited')
})

test('chặn trong nhóm: thành viên phải có tin trong nhóm; bỏ chặn chỉ người nối kênh', async () => {
  const key = await channelSpaceKey(sys(), api.deps.env.masterKey, spaceId)
  await seedThread('t-nhom4', { name: 'Nhóm bán sỉ', kind: 'group', texts: [] })
  await sys().insert(schema.channelContact).values([{ id: 'k-a', orgId, channelId: 'c1', externalId: 'ea', displayName: 'A' }, { id: 'k-b', orgId, channelId: 'c1', externalId: 'eb', displayName: 'B' }])
  const mid = randomUUID()
  await sys().insert(schema.channelMessage).values({ id: mid, orgId, channelId: 'c1', threadId: 't-nhom4', direction: 'in', sender: 'contact', contactId: 'k-a', text: sealChannelText(key, mid, 'chào cả nhóm') })
  await expect(minh.channels.block({ threadId: 't-nhom4', contactId: 'k-b' })).rejects.toThrow('Thành viên này chưa nhắn trong nhóm')
  await minh.channels.block({ threadId: 't-nhom4', contactId: 'k-a' })
  expect((await sys().select().from(schema.channelContact).where(eq(schema.channelContact.id, 'k-a')))[0]!.state).toBe('blocked')
  await expect(minh.channels.unblock({ contactId: 'k-a' })).rejects.toThrow('Chỉ người nối kênh sửa được')
  await s.lan.channels.unblock({ contactId: 'k-a' })
  expect((await sys().select().from(schema.channelContact).where(eq(schema.channelContact.id, 'k-a')))[0]!.state).toBe('allowed')
})

test('nháp gửi hai lần: lần hai NOT_FOUND; defaultBotId rỗng bị từ chối', async () => {
  const key = await channelSpaceKey(sys(), api.deps.env.masterKey, spaceId)
  const d = randomUUID()
  await sys().insert(schema.channelMessage).values({ id: d, orgId, channelId: 'c1', threadId: 't-hanh', direction: 'out', sender: 'bot', text: sealChannelText(key, d, 'Nháp x'), draft: true })
  await minh.channels.draftSend({ messageId: d })
  await expect(minh.channels.draftSend({ messageId: d })).rejects.toThrow('Không có nháp này')
  expect(await sys().select().from(schema.channelOutbox).where(eq(schema.channelOutbox.messageId, d))).toHaveLength(1)
  await expect(s.lan.channels.update({ channelId: 'c1', patch: { defaultBotId: '' } })).rejects.toThrow('Bot không ở space của kênh')
})

test('tệp Cho khách: chỉ loại cho phép (đuôi và mime), không xoá được khi còn trong hàng đợi', async () => {
  const up = (name: string, type: string) => { const fd = new FormData(); fd.set('botId', botId); fd.set('folder', 'guest-docs'); fd.set('file', new File(['x'], name, { type })); return api.request('/api/files', { method: 'POST', headers: { cookie: s.lanCookie, origin: 'http://localhost:3100' }, body: fd }) }
  expect((await up('virus.exe', 'application/octet-stream')).status).toBe(415)
  expect((await up('anh.png', 'text/html')).status).toBe(415)
  const ok = await up('bang-gia.pdf', 'application/pdf')
  expect(ok.status).toBe(201)
  const f = await ok.json()
  await seedThread('t-file', { name: 'Khách xin báo giá', texts: [['contact', 'báo giá']] })
  await minh.channels.send({ threadId: 't-file', fileId: f.id })
  const del = () => api.request(`/api/files/${f.id}`, { method: 'DELETE', headers: { cookie: s.lanCookie, origin: 'http://localhost:3100' } })
  expect((await del()).status).toBe(409)
  await sys().update(schema.channelOutbox).set({ state: 'sent' }).where(eq(schema.channelOutbox.state, 'queued'))
  expect((await del()).status).toBe(200)
  // Trong thùng rác: tin đã gửi không còn chữ lẫn tệp thì hiện [Tệp đã xoá], và không gửi lại được.
  const th = await minh.channels.thread({ threadId: 't-file' })
  expect(th.messages.at(-1)).toMatchObject({ file: null, text: '[Tệp đã xoá]' })
  await expect(minh.channels.send({ threadId: 't-file', fileId: f.id })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  // Dọn hẳn: tin không còn trỏ tới tệp nào, vẫn hiện [Tệp đã xoá] chứ không thành bong bóng trống.
  await sys().delete(schema.file).where(eq(schema.file.id, f.id))
  expect((await minh.channels.thread({ threadId: 't-file' })).messages.at(-1)).toMatchObject({ file: null, text: '[Tệp đã xoá]' })
})

test('phân trang hộp thư theo con trỏ; số đếm không phụ thuộc trang; cùng mili giây không sót', async () => {
  const base = Date.now() + 3_600_000
  const rows = Array.from({ length: 55 }, (_, i) => ({ id: `p-${String(i).padStart(2, '0')}`, orgId, channelId: 'c1', kind: 'direct', externalId: `p${i}`, botId, state: 'bot',
    // ba hội thoại cuối trang một có cùng mili giây
    lastMessageAt: new Date(i >= 4 && i <= 6 ? base - 4000 : base - i * 1000) }))
  const before = (await minh.channels.inbox({ filter: 'all' })).counts.all
  await sys().insert(schema.channelThread).values(rows)
  const p1 = await minh.channels.inbox({ filter: 'all' })
  expect(p1.counts.all).toBe(before + 55)
  expect(p1.items.length).toBeGreaterThanOrEqual(50); expect(p1.next).not.toBeNull()
  const p2 = await minh.channels.inbox({ filter: 'all', before: p1.next! })
  expect(p2.counts).toEqual(p1.counts)
  const ids = [...p1.items, ...p2.items].map((t) => t.id)
  expect(new Set(ids).size).toBe(ids.length)
  expect(ids.filter((i) => i.startsWith('p-'))).toHaveLength(55)
})

test('kênh Slack chế độ Thành viên: hội thoại không vào hộp thư, không vào thông báo, không tính chưa đọc', async () => {
  const before = await minh.channels.inbox({ filter: 'all' }), sumBefore = await minh.channels.summary()
  await s.seedChannel('sl-m', 'slack', { audience: 'member' })
  await sys().insert(schema.channelMember).values({ channelId: 'sl-m', userId: minhId, orgId, addedBy: s.lanId })
  await sys().insert(schema.channelThread).values({ id: 'm-th', orgId, channelId: 'sl-m', kind: 'direct', externalId: 'U-thao', botId, state: 'needs_human', lastMessageAt: new Date() })
  const after = await minh.channels.inbox({ filter: 'all' })
  expect(after.counts).toEqual(before.counts)
  expect(after.items.some((t) => t.channelId === 'sl-m')).toBe(false)
  expect((await minh.channels.inbox({ filter: 'all', channelId: 'sl-m' })).items).toEqual([])
  const sum = await minh.channels.summary()
  expect(sum.unread).toBe(sumBefore.unread)
  expect(sum.alerts.some((a) => a.threadId === 'm-th')).toBe(false)
  await expect(minh.channels.thread({ threadId: 'm-th' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('hội thoại nguồn Thành viên không hiện trong hộp thư kể cả khi kênh đổi về Khách', async () => {
  const before = (await minh.channels.inbox({ filter: 'all' })).counts
  await s.seedChannel('sl-m2', 'slack', { audience: 'member' })
  await sys().insert(schema.channelMember).values({ channelId: 'sl-m2', userId: minhId, orgId, addedBy: s.lanId })
  await sys().insert(schema.channelThread).values({ id: 'm-th2', orgId, channelId: 'sl-m2', kind: 'direct', externalId: 'U-thao', botId, state: 'needs_human', lastMessageAt: new Date() })
  const [th] = await sys().insert(schema.thread).values({ orgId, spaceId, botId, userId: s.thaoId }).returning()
  const [run] = await sys().insert(schema.run).values({ orgId, spaceId, threadId: th!.id, botId, userId: s.thaoId }).returning()
  await sys().insert(schema.channelMemberRun).values({ runId: run!.id, orgId, channelId: 'sl-m2', channelThreadId: 'm-th2', userId: s.thaoId, externalUserId: 'U-thao', arisThreadId: th!.id, botId, afterSeq: 0 })
  await sys().update(schema.channel).set({ audience: 'guest' }).where(eq(schema.channel.id, 'sl-m2'))
  const after = await minh.channels.inbox({ filter: 'all' })
  expect(after.counts).toEqual(before)
  expect(after.items.some((t) => t.id === 'm-th2')).toBe(false)
  expect((await minh.channels.summary()).alerts.some((a) => a.threadId === 'm-th2')).toBe(false)
  await expect(minh.channels.thread({ threadId: 'm-th2' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

async function seedWindowThread(chId: string, id: string, o: { lastInboundAt: Date; freeSent?: number }) {
  await sys().insert(schema.channelMember).values({ channelId: chId, userId: minhId, orgId, addedBy: s.lanId }).onConflictDoNothing()
  await sys().insert(schema.channelContact).values({ id: `k-${id}`, orgId, channelId: chId, externalId: id, displayName: 'Chị Hạnh', state: 'allowed', lastInboundAt: o.lastInboundAt, freeSent: o.freeSent ?? 0 })
  await sys().insert(schema.channelThread).values({ id, orgId, channelId: chId, kind: 'direct', externalId: id, contactId: `k-${id}`, botId, state: 'needs_human', lastMessageAt: new Date() })
}

test('6E2: Messenger quá 24 giờ: dòng thời hạn "human", người trực gửi được', async () => {
  const ms = await s.seedChannel('ms-w', 'messenger')
  await seedWindowThread(ms, 't-ms', { lastInboundAt: new Date(Date.now() - 30 * 3_600_000) })
  const t = await minh.channels.thread({ threadId: 't-ms' })
  expect(t.replyWindow.state).toBe('human')
  expect(t.replyWindow.until!.getTime()).toBeGreaterThan(Date.now() + 5 * 86_400_000)
  // Cờ xác nhận tính phí ngoài trạng thái paid không bao giờ thành paid_ok.
  await minh.channels.send({ threadId: 't-ms', text: 'Dạ em Minh đây', paid: true })
  const [m] = await sys().select().from(schema.channelMessage).where(eq(schema.channelMessage.threadId, 't-ms'))
  expect(m).toMatchObject({ sender: 'staff', paidOk: false })
})

test('6E2: Zalo OA hết 8 tin miễn phí: gửi không xác nhận → "Tin này Zalo tính phí"; có paid → paid_ok; quá 7 ngày → "Đã hết hạn trả lời"', async () => {
  const zo = await s.seedChannel('zo-w', 'zalo_oa')
  await seedWindowThread(zo, 't-zo', { lastInboundAt: new Date(Date.now() - 3_600_000), freeSent: 8 })
  expect((await minh.channels.thread({ threadId: 't-zo' })).replyWindow.state).toBe('paid')
  await expect(minh.channels.send({ threadId: 't-zo', text: 'Dạ' })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: 'Tin này Zalo tính phí' })
  expect(await sys().select().from(schema.channelMessage).where(eq(schema.channelMessage.threadId, 't-zo'))).toEqual([])
  await minh.channels.send({ threadId: 't-zo', text: 'Dạ', paid: true })
  expect((await sys().select().from(schema.channelMessage).where(eq(schema.channelMessage.threadId, 't-zo')))[0]).toMatchObject({ paidOk: true })
  await seedWindowThread(zo, 't-zo-cu', { lastInboundAt: new Date(Date.now() - 8 * 86_400_000) })
  expect((await minh.channels.thread({ threadId: 't-zo-cu' })).replyWindow).toEqual({ state: 'closed', until: null })
  await expect(minh.channels.send({ threadId: 't-zo-cu', text: 'muộn', paid: true })).rejects.toMatchObject({ message: 'Đã hết hạn trả lời' })
})

test('6E2: Telegram không có thời hạn; tin gửi lỗi "blocked" có câu "Khách không nhận tin nữa"; ảnh đại diện khách trả id tệp', async () => {
  const t = await minh.channels.thread({ threadId: 't-hanh' })
  expect(t.replyWindow).toEqual({ state: 'none', until: null })
  const mid = randomUUID()
  await sys().insert(schema.channelMessage).values({ id: mid, orgId, channelId: 'c1', threadId: 't-hanh', direction: 'out', sender: 'bot' })
  await sys().insert(schema.channelOutbox).values({ orgId, channelId: 'c1', messageId: mid, state: 'failed', lastError: 'blocked' })
  expect((await minh.channels.thread({ threadId: 't-hanh' })).messages.find((m) => m.id === mid)).toMatchObject({ failed: true, failText: 'Khách không nhận tin nữa' })
})

test('6E2: duyệt nháp bot theo thời hạn: Zalo OA đang tính phí → từ chối, nháp còn nguyên; hết hạn → "Đã hết hạn trả lời"', async () => {
  const zo = await s.seedChannel('zo-d', 'zalo_oa')
  await seedWindowThread(zo, 't-zo-d', { lastInboundAt: new Date(Date.now() - 3_600_000), freeSent: 8 })
  await seedWindowThread(zo, 't-zo-d-cu', { lastInboundAt: new Date(Date.now() - 8 * 86_400_000) })
  const d1 = randomUUID(), d2 = randomUUID()
  await sys().insert(schema.channelMessage).values([
    { id: d1, orgId, channelId: zo, threadId: 't-zo-d', direction: 'out', sender: 'bot', draft: true },
    { id: d2, orgId, channelId: zo, threadId: 't-zo-d-cu', direction: 'out', sender: 'bot', draft: true },
  ])
  await expect(minh.channels.draftSend({ messageId: d1 })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: 'Tin này Zalo tính phí' })
  await expect(minh.channels.draftSend({ messageId: d2 })).rejects.toMatchObject({ message: 'Đã hết hạn trả lời' })
  const rows = await sys().select().from(schema.channelMessage).where(eq(schema.channelMessage.id, d1))
  expect(rows[0]).toMatchObject({ draft: true, paidOk: false })
  expect(await sys().select().from(schema.channelOutbox).where(eq(schema.channelOutbox.messageId, d1))).toEqual([])
})

test('6E2: tệp khách gửi (guest-uploads): người trực kênh xem được, người cùng space không trực kênh thì không', async () => {
  const f = await withTenant(api.deps.appDb, { userId: s.lanId, orgId }, (tx) => putFile(tx, api.deps.env.masterKey, { botId, name: 'anh-khach.jpg', mime: 'image/jpeg', data: Buffer.from('jpg'), createdBy: null, folder: 'guest-uploads' }))
  const mid = randomUUID()
  await sys().insert(schema.channelMessage).values({ id: mid, orgId, channelId: 'c1', threadId: 't-hanh', direction: 'in', sender: 'contact', contactId: 'k-t-hanh', fileId: f.id })
  const get = (cookie: string) => api.request(`/api/files/${f.id}`, { headers: { cookie } })
  expect((await get(s.minhCookie)).status).toBe(200)
  expect((await get(s.lanCookie)).status).toBe(200)
  expect((await get(s.thaoCookie)).status).toBe(404)
  // Ảnh đại diện khách cũng theo kênh.
  const a = await withTenant(api.deps.appDb, { userId: s.lanId, orgId }, (tx) => putFile(tx, api.deps.env.masterKey, { botId, name: 'avatar.jpg', mime: 'image/jpeg', data: Buffer.from('a'), createdBy: null, folder: 'guest-uploads' }))
  await sys().update(schema.channelContact).set({ avatarFileId: a.id }).where(eq(schema.channelContact.id, 'k-t-hanh'))
  expect((await api.request(`/api/files/${a.id}`, { headers: { cookie: s.minhCookie } })).status).toBe(200)
  expect((await api.request(`/api/files/${a.id}`, { headers: { cookie: s.thaoCookie } })).status).toBe(404)
  expect((await minh.channels.thread({ threadId: 't-hanh' })).contact).toMatchObject({ avatarFileId: a.id })
})

test('6E2 review: duyệt nháp bot ở hạn "human" (Messenger quá 24 giờ) bị từ chối, nháp còn nguyên, không vào hàng đợi', async () => {
  const ms = await s.seedChannel('ms-d', 'messenger')
  await seedWindowThread(ms, 't-ms-d', { lastInboundAt: new Date(Date.now() - 30 * 3_600_000) })
  const d = randomUUID()
  await sys().insert(schema.channelMessage).values({ id: d, orgId, channelId: ms, threadId: 't-ms-d', direction: 'out', sender: 'bot', draft: true })
  await expect(minh.channels.draftSend({ messageId: d })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Quá 24 giờ: chỉ người trực tự gõ trả lời được.' })
  expect((await sys().select().from(schema.channelMessage).where(eq(schema.channelMessage.id, d)))[0]).toMatchObject({ draft: true })
  expect(await sys().select().from(schema.channelOutbox).where(eq(schema.channelOutbox.messageId, d))).toEqual([])
  // Còn trong 24 giờ: nháp gửi được.
  await seedWindowThread(ms, 't-ms-d2', { lastInboundAt: new Date(Date.now() - 3_600_000) })
  const d2 = randomUUID()
  await sys().insert(schema.channelMessage).values({ id: d2, orgId, channelId: ms, threadId: 't-ms-d2', direction: 'out', sender: 'bot', draft: true })
  await minh.channels.draftSend({ messageId: d2 })
  expect(await sys().select().from(schema.channelOutbox).where(eq(schema.channelOutbox.messageId, d2))).toHaveLength(1)
})

test('6E2 review cuối I1: Zalo OA còn hạn miễn phí nhưng tin vượt 8 tin → hỏi xác nhận; 1 phần vẫn đi; nháp vượt bị từ chối', async () => {
  const zo = await s.seedChannel('zo-o', 'zalo_oa')
  await seedWindowThread(zo, 't-zo-o', { lastInboundAt: new Date(Date.now() - 3_600_000), freeSent: 7 })
  expect((await minh.channels.thread({ threadId: 't-zo-o' })).replyWindow.state).toBe('free')
  const long = `${'Báo giá '.repeat(300)}`.trim() // ~2400 ký tự: Zalo cắt thành 2 tin
  await expect(minh.channels.send({ threadId: 't-zo-o', text: long })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: 'Tin này Zalo tính phí' })
  expect(await sys().select().from(schema.channelMessage).where(eq(schema.channelMessage.threadId, 't-zo-o'))).toEqual([])
  await minh.channels.send({ threadId: 't-zo-o', text: long, paid: true })
  expect((await sys().select().from(schema.channelMessage).where(eq(schema.channelMessage.threadId, 't-zo-o')))[0]).toMatchObject({ paidOk: true })
  // 1 phần vẫn trong 8 tin: đi không hỏi, không paid_ok.
  await seedWindowThread(zo, 't-zo-o1', { lastInboundAt: new Date(Date.now() - 3_600_000), freeSent: 7 })
  await minh.channels.send({ threadId: 't-zo-o1', text: 'Dạ' })
  expect((await sys().select().from(schema.channelMessage).where(eq(schema.channelMessage.threadId, 't-zo-o1')))[0]).toMatchObject({ paidOk: false })
  // Nháp bot vượt: từ chối bằng câu riêng, nháp còn nguyên, không vào hàng đợi.
  await seedWindowThread(zo, 't-zo-od', { lastInboundAt: new Date(Date.now() - 3_600_000), freeSent: 7 })
  const key = await channelSpaceKey(sys(), api.deps.env.masterKey, spaceId)
  const d = randomUUID()
  await sys().insert(schema.channelMessage).values({ id: d, orgId, channelId: zo, threadId: 't-zo-od', direction: 'out', sender: 'bot', draft: true, text: sealChannelText(key, d, long) })
  await expect(minh.channels.draftSend({ messageId: d })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Nháp dài hơn số tin miễn phí còn lại: tự gõ trả lời.' })
  expect((await sys().select().from(schema.channelMessage).where(eq(schema.channelMessage.id, d)))[0]).toMatchObject({ draft: true })
  expect(await sys().select().from(schema.channelOutbox).where(eq(schema.channelOutbox.messageId, d))).toEqual([])
  // Sửa nháp ngắn lại thì gửi được.
  await minh.channels.draftSend({ messageId: d, text: 'Dạ em gửi báo giá ạ' })
  expect(await sys().select().from(schema.channelOutbox).where(eq(schema.channelOutbox.messageId, d))).toHaveLength(1)
})

test('6E2 review cuối M3: tin gõ thẳng từ Facebook/Instagram/Zalo OA (không có hàng đợi) hiện "Gõ từ …"; tin aris gửi giữ tên người trực', async () => {
  for (const [kind, label] of [['messenger', 'Gõ từ Facebook'], ['instagram', 'Gõ từ Instagram'], ['zalo_oa', 'Gõ từ Zalo OA']] as const) {
    const c = await s.seedChannel(`echo-${kind}`, kind)
    await seedWindowThread(c, `t-echo-${kind}`, { lastInboundAt: new Date(Date.now() - 3_600_000) })
    const e = randomUUID()
    await sys().insert(schema.channelMessage).values({ id: e, orgId, channelId: c, threadId: `t-echo-${kind}`, direction: 'out', sender: 'staff', staffId: s.lanId })
    await minh.channels.send({ threadId: `t-echo-${kind}`, text: 'Dạ em Minh' })
    const msgs = (await minh.channels.thread({ threadId: `t-echo-${kind}` })).messages
    expect(msgs.find((m) => m.id === e)).toMatchObject({ senderName: label })
    expect(msgs.find((m) => m.id !== e && m.sender === 'staff')).toMatchObject({ senderName: 'Minh' })
  }
})

test('NC4: gửi tin trả lời và Tiếp quản đặt humanUntil theo yield_min của kênh; nhịp gõ đặt rồi gửi tin xoá staff_typing_until', async () => {
  await sys().update(schema.channel).set({ yieldMin: 3 }).where(eq(schema.channel.id, 'c1'))
  const key = await channelSpaceKey(sys(), api.deps.env.masterKey, spaceId)
  for (const id of ['t-yield-a', 't-yield-b']) {
    const mid = randomUUID()
    await sys().insert(schema.channelContact).values({ id: `k-${id}`, orgId, channelId: 'c1', externalId: id, displayName: 'Chị Yến', state: 'allowed' })
    await sys().insert(schema.channelThread).values({ id, orgId, channelId: 'c1', kind: 'direct', externalId: id, contactId: `k-${id}`, botId, state: 'bot', lastMessageAt: new Date() })
    await sys().insert(schema.channelMessage).values({ id: mid, orgId, channelId: 'c1', threadId: id, direction: 'in', sender: 'contact', contactId: `k-${id}`, text: sealChannelText(key, mid, 'alo') })
  }
  const heldFor = async (id: string) => { const [t] = await sys().select().from(schema.channelThread).where(eq(schema.channelThread.id, id)); return t! }
  // Nhịp gõ: đặt staff_typing_until ~15 giây; typing=false thì xoá.
  const t0 = Date.now()
  await minh.channels.typing({ threadId: 't-yield-a', typing: true })
  const typing = (await heldFor('t-yield-a')).staffTypingUntil!
  expect(typing.getTime() - t0).toBeGreaterThan(14_000)
  expect(typing.getTime() - t0).toBeLessThan(20_000)
  await minh.channels.typing({ threadId: 't-yield-a', typing: false })
  expect((await heldFor('t-yield-a')).staffTypingUntil).toBeNull()
  // Gửi tin: humanUntil = yield_min (3 phút), hết "đang gõ".
  await minh.channels.typing({ threadId: 't-yield-a', typing: true })
  const t1 = Date.now()
  await minh.channels.send({ threadId: 't-yield-a', text: 'Dạ em đây' })
  const a = await heldFor('t-yield-a')
  expect(a.state).toBe('human')
  expect(a.humanUntil!.getTime() - t1).toBeGreaterThan(170_000)
  expect(a.humanUntil!.getTime() - t1).toBeLessThan(190_000)
  expect(a.staffTypingUntil).toBeNull()
  // Tiếp quản: cùng yield_min.
  const t2 = Date.now()
  await minh.channels.takeover({ threadId: 't-yield-b' })
  const b = await heldFor('t-yield-b')
  expect(b.humanUntil!.getTime() - t2).toBeGreaterThan(170_000)
  expect(b.humanUntil!.getTime() - t2).toBeLessThan(190_000)
  // Người không trực kênh: không gõ được.
  await expect(thao.channels.typing({ threadId: 't-yield-a', typing: true })).rejects.toBeTruthy()
  await sys().update(schema.channel).set({ yieldMin: 10 }).where(eq(schema.channel.id, 'c1'))
})

test('nháp của khách (direction in) không vào hộp thư; nháp của bot (out) vẫn vào, đếm, gửi và bỏ được', async () => {
  const key = await channelSpaceKey(sys(), api.deps.env.masterKey, spaceId)
  await seedThread('t-vd', { name: 'Khách tải ảnh', texts: [] })
  await seedThread('t-bd', { name: 'Khách có nháp bot', texts: [] })
  const vd = randomUUID(), b1 = randomUUID(), b2 = randomUUID()
  await sys().insert(schema.channelMessage).values([
    { id: vd, orgId, channelId: 'c1', threadId: 't-vd', direction: 'in', sender: 'contact', contactId: 'k-t-vd', draft: true },
    { id: b1, orgId, channelId: 'c1', threadId: 't-bd', direction: 'out', sender: 'bot', text: sealChannelText(key, b1, 'Nháp bot'), draft: true },
    { id: b2, orgId, channelId: 'c1', threadId: 't-bd', direction: 'out', sender: 'bot', text: sealChannelText(key, b2, 'Nháp bot 2'), draft: true, createdAt: new Date(Date.now() + 1) },
  ])
  const needs = (await minh.channels.inbox({ filter: 'needs' })).items.map((t) => t.id)
  expect(needs).toContain('t-bd'); expect(needs).not.toContain('t-vd')
  expect((await minh.channels.thread({ threadId: 't-vd' })).messages).toEqual([])
  expect((await minh.channels.thread({ threadId: 't-bd' })).messages.filter((m) => m.draft)).toHaveLength(2)
  await expect(minh.channels.draftSend({ messageId: vd })).rejects.toThrow('Không có nháp này')
  await expect(minh.channels.draftDiscard({ messageId: vd })).rejects.toThrow('Không có nháp này')
  expect(await sys().select().from(schema.channelMessage).where(eq(schema.channelMessage.id, vd))).toHaveLength(1)
  await minh.channels.draftDiscard({ messageId: b2 })
  expect(await sys().select().from(schema.channelMessage).where(eq(schema.channelMessage.id, b2))).toHaveLength(0)
  await minh.channels.draftSend({ messageId: b1 })
  expect((await sys().select().from(schema.channelMessage).where(eq(schema.channelMessage.id, b1)))[0]).toMatchObject({ draft: false })
})
