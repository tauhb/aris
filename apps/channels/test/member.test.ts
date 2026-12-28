import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { MEMBER_REFUSAL } from '@aris/contracts/channels'
import { schema } from '@aris/db'
import type { FakeSlack } from '@aris/testkit'
import { slackDriver } from '../src/adapters/slack.ts'
import { ingest } from '../src/ingest.ts'
import type { LiveHub } from '../src/live/hub.ts'
import { MemberApiError, type MemberAnswerP, type MemberSendP } from '../src/member/api.ts'
import { MEMBER_BUSY, MEMBER_NO_BOT } from '../src/member/ingest.ts'
import type { Harness } from './harness.ts'
import { seedCardMessage, seedRun, startMemberHarness } from './member-setup.ts'

let h: Harness, sl: FakeSlack, hub: LiveHub
const sent: MemberSendP[] = [], answers: MemberAnswerP[] = []
let nextRun = 1
const flush = async () => { await new Promise((r) => setTimeout(r, 120)); while (await h.outbox.tick()) { /* gửi hết */ } }
const refusals = () => sl.posted.filter((p) => p.text === MEMBER_REFUSAL)
const normalSend = async (p: MemberSendP) => {
  sent.push(p)
  const runId = `r${nextRun++}`
  await seedRun(h, { runId, userId: p.userId, botId: 'b1' })
  return { threadId: `th-${p.userId}`, runId, messageId: `m-${runId}`, eventSeq: 1, botId: 'b1', duplicate: false }
}

beforeAll(async () => {
  ({ h, sl } = await startMemberHarness())
  h.d.member = { send: normalSend, async answer(p) { answers.push(p) }, session: async () => { throw new Error('không dùng') } }
  hub = h.liveHub(slackDriver({ apiUrl: sl.url, transport: sl.transport })); await hub.sync(); await new Promise((r) => setTimeout(r, 80))
  expect(hub.held()).toEqual(['slm'])
})
afterAll(async () => { await hub.stop(); await h.close(); await sl.close() })

test('khớp email (không phân biệt hoa thường) với thành viên space: gắn tài khoản, gọi API đúng userId + externalUserId, via slack, clientNonce theo kênh+mã tin; không vào hộp thư khách', async () => {
  sl.dm({ user: 'U-minh', text: 'Tín ơi tóm tắt doanh số' }); await flush()
  expect(sent).toEqual([{ channelId: 'slm', externalUserId: 'U-minh', userId: 'minh', channelThreadId: expect.any(String), text: 'Tín ơi tóm tắt doanh số', clientNonce: expect.stringMatching(/^slm:/), via: 'slack' }])
  expect(sent[0]!.clientNonce.length).toBeLessThanOrEqual(64)
  expect(await h.db.select().from(schema.channelMemberLink)).toEqual([expect.objectContaining({ channelId: 'slm', externalUserId: 'U-minh', userId: 'minh', email: 'minh@anphat.vn' })])
  const dm = await h.thread(sl.lastDmChannel)
  expect(sent[0]!.channelThreadId).toBe(dm.id)
  expect(await h.db.select().from(schema.channelMemberRun)).toEqual([expect.objectContaining({ runId: 'r1', userId: 'minh', externalUserId: 'U-minh', afterSeq: 1, channelThreadId: dm.id, arisThreadId: 'th-minh', botId: 'b1' })])
  // Không tạo khách chờ duyệt, không báo người trực; tin vào không giữ chữ.
  expect(dm).toMatchObject({ channelId: 'slm', state: 'bot', botId: null, turnDueAt: null })
  expect(await h.texts(dm.id)).toEqual([{ sender: 'contact', draft: false, text: null, fileId: null }])
  expect(h.mailer.outbox).toEqual([])
})

test('tin trùng mã (nền tảng gửi lại): không gọi API lần hai', async () => {
  const msg = { thread: { kind: 'direct' as const, externalId: 'D-trung' }, from: { externalId: 'U-minh', name: 'Minh' }, externalId: '9.9', text: 'x', mentionsBot: true, at: h.now() }
  expect(await ingest(h.d, 'slm', { type: 'message', message: msg })).toBe('scheduled')
  expect(await ingest(h.d, 'slm', { type: 'message', message: msg })).toBe('duplicate')
  expect(sent.filter((s) => s.text === 'x')).toHaveLength(1)
})

test('người ngoài space (Thảo ở space khác) và email lạ: một câu từ chối, tối đa một lần mỗi giờ; không gọi API, không gắn', async () => {
  const before = refusals().length
  sl.dm({ user: 'U-thao', text: 'a' }); await flush(); sl.dm({ user: 'U-thao', text: 'b' }); await flush()
  sl.dm({ user: 'U-la', text: 'c' }); await flush()
  expect(sent.filter((s) => s.userId === 'thao')).toEqual([])
  expect(refusals().length - before).toBe(2) // Thảo 1 lần, người lạ 1 lần
  h.advance(3_600_001)
  sl.dm({ user: 'U-thao', text: 'd' }); await flush()
  expect(refusals().length - before).toBe(3)
  expect(await h.db.select().from(schema.channelMemberLink).where(eq(schema.channelMemberLink.externalUserId, 'U-thao'))).toEqual([])
  // Email chưa xác minh cũng không khớp.
  sl.users.set('U-chua', { name: 'Chưa', email: 'lan@anphat.vn', emailConfirmed: false })
  sl.dm({ user: 'U-chua', text: 'e' }); await flush()
  expect(refusals().length - before).toBe(4)
  expect(sent.filter((s) => s.externalUserId === 'U-chua')).toEqual([])
})

test('nhóm: chỉ tin nhắc tên bot; người nhắc phải khớp; tin không nhắc bỏ qua (chỉ ghi hội thoại nhóm không chữ cho danh sách "Nhóm bot đang ở", GĐ 6E3)', async () => {
  sl.channelMsg({ channel: 'C9', user: 'U-lan', text: 'chào cả nhà' }); await flush()
  expect(sent.filter((s) => s.userId === 'lan')).toEqual([])
  const g9 = await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.externalId, 'C9'))
  expect(g9.map((t) => [t.kind, t.state, t.roomId])).toEqual([['group', 'bot', null]])
  expect(await h.db.select().from(schema.channelMessage).where(eq(schema.channelMessage.threadId, g9[0]!.id))).toEqual([])
  sl.channelMsg({ channel: 'C9', user: 'U-lan', text: 'báo cáo tuần', mention: true }); await flush()
  expect(sent.at(-1)).toMatchObject({ userId: 'lan', externalUserId: 'U-lan', text: 'báo cáo tuần' })
  const c9 = await h.thread('C9')
  expect(c9).toMatchObject({ kind: 'group', state: 'bot' })
  expect(await h.db.select().from(schema.channelMemberRun).where(eq(schema.channelMemberRun.userId, 'lan'))).toEqual([expect.objectContaining({ channelThreadId: c9.id })])
})

test('nút: chỉ tài khoản của lượt bấm được; đúng người → API answer đúng thẻ, userId, runId; sai người → nhắn riêng; value giả → bỏ; thẻ đã xong → "Thẻ không còn chờ."', async () => {
  const [run] = await h.db.select().from(schema.channelMemberRun).where(eq(schema.channelMemberRun.runId, 'r1'))
  const msgId = await seedCardMessage(h, { channelId: 'slm', threadId: run!.channelThreadId, runId: 'r1', externalId: '1.1',
    card: { botId: 'b1', cardId: 'k1', cardKind: 'approval', title: 'Tín muốn chạy gmail_send', body: 'Báo giá', state: 'waiting' } })
  sl.click({ user: 'U-lan', channel: 'D-minh', messageTs: '1.1', value: `${msgId}|once` }); await flush()
  expect(answers).toEqual([])
  expect(sl.posted.at(-1)).toMatchObject({ method: 'chat.postEphemeral', user: 'U-lan', text: 'Chỉ Minh bấm được nút này.' })
  sl.click({ user: 'U-minh', channel: 'D-minh', messageTs: '1.1', value: `${msgId}|once` }); await flush()
  expect(answers).toEqual([{ channelId: 'slm', externalUserId: 'U-minh', userId: 'minh', botId: 'b1', cardId: 'k1', runId: 'r1', kind: 'approval', decision: 'once' }])
  // value giả mạo (id không có / tin của tin khác trên nền tảng) → bỏ.
  sl.click({ user: 'U-minh', channel: 'D-minh', messageTs: '1.1', value: `${randomUUID()}|once` }); await flush()
  sl.click({ user: 'U-minh', channel: 'D-minh', messageTs: '7.7', value: `${msgId}|deny` }); await flush()
  expect(answers).toHaveLength(1)
  // Tin thẻ của kênh khác (Telegram c1) dù có id thật → bỏ.
  const other = await seedCardMessage(h, { channelId: 'c1', threadId: (await h.db.insert(schema.channelThread).values({ orgId: 'o1', channelId: 'c1', kind: 'direct', externalId: 'tg-1', state: 'bot', lastMessageAt: h.now() }).returning())[0]!.id,
    runId: 'r1', externalId: '1.2', card: { botId: 'b1', cardId: 'k9', cardKind: 'approval', title: 't', body: 'b', state: 'waiting' } })
  sl.click({ user: 'U-minh', channel: 'D-minh', messageTs: '1.2', value: `${other}|once` }); await flush()
  expect(answers).toHaveLength(1)
  // Hỏi chọn một: lựa chọn ngoài danh sách bỏ; đúng → câu trả lời là nhãn lựa chọn.
  const ask = await seedCardMessage(h, { channelId: 'slm', threadId: run!.channelThreadId, runId: 'r1', externalId: '1.3',
    card: { botId: 'b1', cardId: 'k2', cardKind: 'ask', title: 'Tín hỏi', body: 'Gửi bản nào?', options: ['Bản A', 'Bản B'], state: 'waiting' } })
  sl.click({ user: 'U-minh', channel: 'D-minh', messageTs: '1.3', value: `${ask}|7` }); await flush()
  sl.click({ user: 'U-minh', channel: 'D-minh', messageTs: '1.3', value: `${ask}|1` }); await flush()
  expect(answers.at(-1)).toEqual({ channelId: 'slm', externalUserId: 'U-minh', userId: 'minh', botId: 'b1', cardId: 'k2', runId: 'r1', kind: 'ask', answer: 'Bản B' })
  expect(answers).toHaveLength(2)
  // Thẻ đã xử lý.
  const done = await seedCardMessage(h, { channelId: 'slm', threadId: run!.channelThreadId, runId: 'r1', externalId: '1.4',
    card: { botId: 'b1', cardId: 'k3', cardKind: 'approval', title: 't', body: 'b', state: 'done', done: 'Đã từ chối' } })
  sl.click({ user: 'U-minh', channel: 'D-minh', messageTs: '1.4', value: `${done}|once` }); await flush()
  expect(answers).toHaveLength(2)
  expect(sl.posted.at(-1)).toMatchObject({ method: 'chat.postEphemeral', user: 'U-minh', text: 'Thẻ không còn chờ.' })
})

test('API báo NO_BOT: một câu cố định; NOT_MEMBER (vừa bị gỡ khỏi space): gỡ gắn, trả câu từ chối', async () => {
  h.d.member!.send = async () => { throw new MemberApiError('NO_BOT', 'x') }
  const noBot = () => sl.posted.filter((p) => p.text === MEMBER_NO_BOT).length
  sl.dm({ user: 'U-minh', text: 'y' }); await flush()
  expect(sl.posted.at(-1)).toMatchObject({ method: 'chat.postMessage', text: MEMBER_NO_BOT })
  // Câu "chưa có bot" cũng tối đa một lần mỗi giờ mỗi người.
  sl.dm({ user: 'U-minh', text: 'y2' }); await flush()
  expect(noBot()).toBe(1)
  h.advance(3_600_001)
  sl.dm({ user: 'U-minh', text: 'y3' }); await flush()
  expect(noBot()).toBe(2)
  h.advance(3_600_001)
  h.d.member!.send = async () => { throw new MemberApiError('NOT_MEMBER', 'không ở space') }
  const before = refusals().length
  sl.dm({ user: 'U-minh', text: 'z' }); await flush()
  expect(await h.db.select().from(schema.channelMemberLink).where(eq(schema.channelMemberLink.externalUserId, 'U-minh'))).toEqual([])
  expect(refusals().length - before).toBe(1)
  // Lỗi tạm: không giữ tin vào (lần gửi lại không bị coi là trùng).
  h.d.member!.send = async () => { throw new MemberApiError('INTERNAL', 'API chưa chạy') }
  const msg = { thread: { kind: 'direct' as const, externalId: 'D-tam' }, from: { externalId: 'U-lan', name: 'Lan' }, externalId: '5.5', text: 'q', mentionsBot: true, at: h.now() }
  await expect(ingest(h.d, 'slm', { type: 'message', message: msg })).rejects.toMatchObject({ code: 'INTERNAL' })
  const t = await h.thread('D-tam')
  expect(await h.db.select().from(schema.channelMessage).where(and(eq(schema.channelMessage.threadId, t.id), eq(schema.channelMessage.direction, 'in')))).toEqual([])
  h.d.member!.send = normalSend
  expect(await ingest(h.d, 'slm', { type: 'message', message: msg })).toBe('scheduled')
})

test('review T6: cùng runId trả về cho tin từ hội thoại khác / người khác: không đổi kênh, người hay hội thoại nhận trả lời của lượt', async () => {
  const r1Row = await h.db.select().from(schema.channelMemberRun).where(eq(schema.channelMemberRun.runId, 'r1'))
  const reuse = async () => ({ threadId: 'th-minh', runId: 'r1', messageId: randomUUID(), eventSeq: 99, botId: 'b1', duplicate: false })
  h.d.member!.send = reuse
  // Minh nhắc bot trong nhóm (riêng → nhóm) và Lan nhắn riêng: API (lỗi) trả lượt r1 của hội thoại riêng của Minh.
  const g = { thread: { kind: 'group' as const, externalId: 'C-doi' }, from: { externalId: 'U-minh', name: 'Minh' }, externalId: '8.1', text: 'a', mentionsBot: true, at: h.now() }
  expect(await ingest(h.d, 'slm', { type: 'message', message: g })).toBe('ignored')
  const o = { thread: { kind: 'direct' as const, externalId: 'D-lan2' }, from: { externalId: 'U-lan', name: 'Lan' }, externalId: '8.2', text: 'b', mentionsBot: true, at: h.now() }
  expect(await ingest(h.d, 'slm', { type: 'message', message: o })).toBe('ignored')
  expect(await h.db.select().from(schema.channelMemberRun).where(eq(schema.channelMemberRun.runId, 'r1'))).toEqual(r1Row)
  h.d.member!.send = normalSend
})

test('review T6: tra người lỗi tạm (Slack ratelimited / internal_error): không từ chối, không gắn, ném để thử lại; lần sau khớp bình thường', async () => {
  sl.users.set('U-moi', { name: 'Mới', email: 'moi@anphat.vn' })
  await h.db.insert(schema.user).values({ id: 'moi', name: 'Mới', email: 'moi@anphat.vn' })
  await h.db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'moi', orgId: 'o1' })
  const before = refusals().length
  const msg = (id: string) => ({ thread: { kind: 'direct' as const, externalId: 'D-moi' }, from: { externalId: 'U-moi', name: 'Mới' }, externalId: id, text: 'q', mentionsBot: true, at: h.now() })
  for (const [i, error] of ['ratelimited', 'internal_error'].entries()) {
    sl.failNext({ error, retryAfter: 1 })
    await expect(ingest(h.d, 'slm', { type: 'message', message: msg(`6.${i}`) })).rejects.toMatchObject({ name: 'LookupRetry' })
  }
  expect(refusals().length).toBe(before)
  expect(await h.db.select().from(schema.channelMemberLink).where(eq(schema.channelMemberLink.externalUserId, 'U-moi'))).toEqual([])
  expect(await ingest(h.d, 'slm', { type: 'message', message: msg('6.9') })).toBe('scheduled')
  expect(sent.at(-1)).toMatchObject({ userId: 'moi', externalUserId: 'U-moi' })
  // Lỗi không tạm (user_not_found): người lạ như cũ.
  sl.failNext({ error: 'user_not_found' })
  expect(await ingest(h.d, 'slm', { type: 'message', message: { ...msg('6.10'), from: { externalId: 'U-khac', name: 'Khác' }, thread: { kind: 'direct' as const, externalId: 'D-khac' } } })).toBe('stranger')
})

test('review T6: tin thành viên không có mã tin: bỏ, không gọi API, không lưu', async () => {
  const n = sent.length
  const m = { thread: { kind: 'direct' as const, externalId: 'D-khongma' }, from: { externalId: 'U-minh', name: 'Minh' }, externalId: null, text: 'bí mật', mentionsBot: true, at: h.now() }
  expect(await ingest(h.d, 'slm', { type: 'message', message: m as never })).toBe('ignored')
  expect(sent.length).toBe(n)
  expect(await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.externalId, 'D-khongma'))).toEqual([])
})

test('review T6 vòng 2: API báo BUSY (bot CLI đang bận): một câu cố định, tối đa một lần mỗi giờ; tin vào giữ (không gửi lại)', async () => {
  h.advance(3_600_001)
  h.d.member!.send = async () => { throw new MemberApiError('BUSY', 'x') }
  const busy = () => sl.posted.filter((p) => p.text === MEMBER_BUSY).length
  const msg = (id: string) => ({ thread: { kind: 'direct' as const, externalId: 'D-ban' }, from: { externalId: 'U-lan', name: 'Lan' }, externalId: id, text: 'q', mentionsBot: true, at: h.now() })
  expect(await ingest(h.d, 'slm', { type: 'message', message: msg('7.1') })).toBe('ignored')
  expect(await ingest(h.d, 'slm', { type: 'message', message: msg('7.2') })).toBe('ignored')
  await flush()
  expect(busy()).toBe(1)
  expect(sl.posted.find((p) => p.text === MEMBER_BUSY)).toMatchObject({ channel: 'D-ban' })
  h.d.member!.send = normalSend
})

test('kênh Thành viên không vào hộp thư khách: không báo người trực, không hẹn lượt khách', async () => {
  expect(h.mailer.outbox).toEqual([])
  expect(h.turns).toEqual([])
})

test('httpMemberApi: header bí mật, mã lỗi biết thì giữ, lạ → INTERNAL, không đưa thông điệp API vào lỗi; phản hồi sai dạng → INTERNAL', async () => {
  const { httpMemberApi } = await import('../src/member/api.ts')
  const calls: Array<{ url: string; headers: Record<string, string> }> = []
  let reply: Response = new Response('{}')
  const f = (async (url: string, init: RequestInit) => { calls.push({ url, headers: init.headers as Record<string, string> }); return reply }) as unknown as typeof fetch
  const api = httpMemberApi('http://127.0.0.1:1', 's'.repeat(32), f)
  const p = { channelId: 'slm', externalUserId: 'U', userId: 'minh', channelThreadId: 'ct', text: 't', clientNonce: 'n', via: 'slack' as const }
  reply = new Response(JSON.stringify({ code: 'NOT_MEMBER', message: 'minh@anphat.vn không ở space' }), { status: 400 })
  const e = await api.send(p).catch((x: unknown) => x as MemberApiError)
  expect(e).toMatchObject({ code: 'NOT_MEMBER' })
  expect((e as Error).message).not.toContain('@')
  expect(calls[0]).toMatchObject({ url: 'http://127.0.0.1:1/internal/member/message', headers: { 'x-aris-internal': 's'.repeat(32) } })
  reply = new Response(JSON.stringify({ code: 'WEIRD' }), { status: 500 })
  await expect(api.answer({ ...p, botId: 'b1', cardId: 'k', runId: 'r', kind: 'approval', decision: 'once' })).rejects.toMatchObject({ code: 'INTERNAL' })
  reply = new Response(JSON.stringify({ threadId: 1 }))
  await expect(api.send(p)).rejects.toMatchObject({ code: 'INTERNAL' })
  reply = new Response(JSON.stringify({ threadId: 't', messageId: 'm', eventSeq: 0, botId: 'b1', duplicate: true }))
  expect(await api.send(p)).toMatchObject({ duplicate: true })
})
