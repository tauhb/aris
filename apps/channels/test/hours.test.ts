import { and, eq, isNull } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { markHandoffAnswered, schema } from '@aris/db'
import { type Harness, startHarness } from './harness.ts'
import { ingest } from '../src/ingest.ts'
import { G, seedRoom } from './room-setup.ts'

let h: Harness
beforeAll(async () => { h = await startHarness() })
afterAll(async () => { await h.close() })
const setCh = (p: Partial<typeof schema.channel.$inferInsert>) => h.db.update(schema.channel).set(p).where(eq(schema.channel.id, 'c1'))
const outTexts = async (ext: string) => h.texts((await h.thread(ext)).id)

test('trong giờ: cụm từ chuyển người gửi câu cố định thường', async () => {
  await setCh({ hoursFrom: '08:00', hoursTo: '21:00', afterHours: 'reply' })
  await h.dm('830', 'Chị Hạnh', 'cho tôi gặp nhân viên')
  expect(JSON.stringify(await outTexts('830'))).toContain('Mình đã chuyển cho nhân viên, bạn chờ chút nhé.')
})

test('ngoài giờ, reply: cụm từ chuyển người báo giờ mở; bot vẫn trả lời tin thường', async () => {
  h.advance(11 * 3600_000) // 21:00
  await h.dm('831', 'Chị Lan', 'người thật đâu')
  expect(JSON.stringify(await outTexts('831'))).toContain('trả lời bạn từ 08:00 ngày mai')
  await h.dm('832', 'Anh Quân', 'Giá áo bao nhiêu?')
  h.advance(5000); await h.turnWorker.tick()
  expect(h.turns.some((t) => t.text.includes('Giá áo bao nhiêu?'))).toBe(true)
})

test('ngoài giờ, rest: bot không chạy; một câu mỗi hội thoại mỗi ngày; lý do after_hours', async () => {
  await setCh({ afterHours: 'rest' })
  const before = h.turns.length
  await h.dm('833', 'Chị Mai', 'Alo shop')
  await h.dm('833', 'Chị Mai', 'Có ai không')
  h.advance(5000); await h.turnWorker.tick()
  expect(h.turns.length).toBe(before)
  const t = JSON.stringify(await outTexts('833'))
  expect(t.match(/Shop đang ngoài giờ làm việc/g)).toHaveLength(1)
  const th = await h.thread('833')
  expect(th.state).toBe('needs_human')
  const [ho] = await h.db.select().from(schema.channelHandoff).where(eq(schema.channelHandoff.threadId, th.id))
  expect(ho!.reason).toBe('after_hours')
})

test('câu ngoài giờ tuỳ chỉnh có HH:MM được thay', async () => {
  await setCh({ afterHoursText: 'Chúng tôi mở lại lúc HH:MM.' })
  await h.dm('834', 'Chị Thu', 'Hello')
  expect(JSON.stringify(await outTexts('834'))).toContain('Chúng tôi mở lại lúc 08:00 ngày mai.')
})

test('nhóm ở chế độ nghỉ: tin không nhắc bot bị bỏ qua, nhắc bot thì báo ngoài giờ', async () => {
  await h.group('g1', 'u1', 'Khách', 'mở nhóm', false) // nhóm mới chờ duyệt
  await h.db.update(schema.channelThread).set({ state: 'bot', botId: 'b1' }).where(eq(schema.channelThread.id, (await h.thread('g1')).id))
  await h.group('g1', 'u1', 'Khách', 'nói chuyện thường', false)
  expect(JSON.stringify(await h.texts((await h.thread('g1')).id))).not.toContain('mở lại')
  await h.group('g1', 'u1', 'Khách', '@bot ơi', true)
  expect(JSON.stringify(await h.texts((await h.thread('g1')).id))).toContain('mở lại lúc 08:00 ngày mai')
})

test('phòng nhiều bot: xin gặp nhân viên thì câu cố định theo giờ của kênh bot trả lời, không theo kênh nhận tin', async () => {
  await seedRoom(h)
  const ask = async (id: string) => {
    await h.db.update(schema.channelThread).set({ state: 'bot' }).where(eq(schema.channelThread.externalId, G))
    // Tin tới qua kênh c1, nhắc tên bot của kênh c2.
    expect(await ingest(h.d, 'c1', { type: 'message', message: { thread: { kind: 'group', externalId: G, title: 'Khách sỉ An Phát' }, from: { externalId: '900', name: 'Chị Hạnh' }, externalId: id, text: 'cho tôi gặp nhân viên', mentionsBot: false, mentions: ['@mai_anphat_bot'], at: h.now() } })).toBe('handoff')
    return (await h.texts('gm')).filter((m) => m.sender === 'bot').at(-1)!.text
  }
  const setMai = (p: Partial<typeof schema.channel.$inferInsert>) => h.db.update(schema.channel).set(p).where(eq(schema.channel.id, 'c2'))
  await setMai({ hoursFrom: '08:00', hoursTo: '21:00' })
  await setCh({ hoursFrom: null, hoursTo: null })
  expect(await ask('ph-1')).toBe('Mình đã chuyển cho nhân viên, nhân viên trả lời bạn từ 08:00 ngày mai nhé.')
  await setMai({ hoursFrom: null, hoursTo: null })
  await setCh({ hoursFrom: '08:00', hoursTo: '21:00' })
  expect(await ask('ph-2')).toBe('Mình đã chuyển cho nhân viên, bạn chờ chút nhé.')
})

test('phòng nhiều bot, bot nghỉ ngoài giờ: một câu mỗi phòng mỗi ngày, cả phòng Cần người, bot không chạy; tin tự động thì im', async () => {
  const say = (id: string, extra: object = {}, from: object = {}) => ingest(h.d, 'c1', { type: 'message', message: { thread: { kind: 'group', externalId: G, title: 'Khách sỉ An Phát' }, from: { externalId: '900', name: 'Chị Hạnh', ...from }, externalId: id, text: 'giá áo bao nhiêu', mentionsBot: false, mentions: ['@mai_anphat_bot'], at: h.now(), ...extra } })
  const states = async () => (await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.externalId, G))).map((t) => [t.state, t.turnDueAt])
  const release = () => h.db.update(schema.channelThread).set({ state: 'bot' }).where(eq(schema.channelThread.externalId, G))
  const closed = async () => (await h.texts('gm')).concat(await h.texts('gt')).filter((m) => m.text?.startsWith('Mai nghỉ')).map((m) => m.text)
  const setMai = (p: Partial<typeof schema.channel.$inferInsert>) => h.db.update(schema.channel).set(p).where(eq(schema.channel.id, 'c2'))
  // Kênh nhận tin (c1) đang trong giờ; chỉ kênh của bot trả lời (c2) nghỉ.
  await setCh({ hoursFrom: null, hoursTo: null, afterHours: 'reply' })
  await setMai({ hoursFrom: '08:00', hoursTo: '21:00', afterHours: 'rest', afterHoursText: 'Mai nghỉ, mở lại lúc HH:MM.' })
  await h.db.update(schema.channelHandoff).set({ closedAt: h.now() })
  await release()
  await h.db.update(schema.channelMessage).set({ seenByBot: true })

  // Không nhắc bot (phòng chỉ nghe khi nhắc): không báo gì.
  expect(await say('ng-0', { mentions: [] })).toBe('ignored')
  // Tin tự động mà phòng cho bot trả lời: bot nghỉ, không gửi câu báo cho bot khác, không gọi người.
  await h.db.update(schema.channelRoom).set({ autoPolicy: 'always' })
  expect(await say('ng-1', {}, { externalId: '901', name: 'Bot lạ', automated: true })).toBe('scheduled')
  const turns = h.turns.length
  h.advance(5000); await h.turnWorker.tick()
  expect(h.turns).toHaveLength(turns)
  await h.db.update(schema.channelRoom).set({ autoPolicy: 'ignore' })
  expect(await states()).toEqual([['bot', null], ['bot', null]])
  expect(await closed()).toEqual([])

  await h.db.update(schema.channelThread).set({ notifiedAt: null }).where(eq(schema.channelThread.externalId, G))
  const mails = h.mailer.outbox.length
  expect(await say('ng-2')).toBe('needs_human')
  expect(await states()).toEqual([['needs_human', null], ['needs_human', null]])
  expect(await closed()).toEqual(['Mai nghỉ, mở lại lúc 08:00 ngày mai.'])
  const [ho] = await h.db.select().from(schema.channelHandoff).where(and(eq(schema.channelHandoff.threadId, 'gm'), isNull(schema.channelHandoff.closedAt)))
  expect(ho!.reason).toBe('after_hours')
  expect(h.mailer.outbox.slice(mails).map((m) => m.subject)).toContain('[aris] Mai An Phát: Khách cần người (Nhắn ngoài giờ)')

  // Người trực trả lại bot trong đêm: khách hỏi tiếp thì không báo lần hai, vẫn chờ người.
  await release()
  expect(await say('ng-3')).toBe('needs_human')
  expect(await closed()).toHaveLength(1)

  // Nhắc bot của kênh không nghỉ: bot đó trả lời như thường.
  await release()
  expect(await say('ng-4', { mentions: ['@shop_anphat_bot'] })).toBe('scheduled')
  // Trong giờ: như thường.
  await release()
  await setMai({ hoursFrom: null, hoursTo: null })
  expect(await say('ng-5')).toBe('scheduled')
})

test('phòng, bot nghỉ: đêm sau mở thẻ chuyển người mới (thẻ đêm trước người trực đã trả lời qua dòng của bot khác)', async () => {
  const say = (id: string) => ingest(h.d, 'c1', { type: 'message', message: { thread: { kind: 'group', externalId: G, title: 'Khách sỉ An Phát' }, from: { externalId: '900', name: 'Chị Hạnh' }, externalId: id, text: 'giá áo bao nhiêu', mentionsBot: false, mentions: ['@mai_anphat_bot'], at: h.now() } })
  const inRoom = eq(schema.channelThread.externalId, G)
  const cards = () => h.db.select().from(schema.channelHandoff).where(and(eq(schema.channelHandoff.threadId, 'gm'), eq(schema.channelHandoff.reason, 'after_hours'), isNull(schema.channelHandoff.closedAt)))
  await h.db.update(schema.channel).set({ hoursFrom: '08:00', hoursTo: '21:00', afterHours: 'rest' }).where(eq(schema.channel.id, 'c2'))
  await h.db.update(schema.channelHandoff).set({ closedAt: h.now() })
  await h.db.update(schema.channelThread).set({ state: 'bot', turnDueAt: null }).where(inRoom)
  expect(await say('dem-1')).toBe('needs_human')
  const [first] = await cards()
  // Người trực trả lời ở hội thoại của Tín (dòng đại diện của phòng có thể là bot khác): thẻ của Mai cũng tính là đã trả lời.
  await markHandoffAnswered(h.db, 'gt', 'lan', h.now())
  expect((await cards())[0]!.answeredAt).not.toBeNull()
  await h.db.update(schema.channelThread).set({ state: 'human', humanUntil: new Date(h.now().getTime() + 60_000) }).where(inRoom)
  h.advance(24 * 3_600_000)
  expect(await say('dem-2')).toBe('needs_human')
  const open = await cards()
  expect(open).toHaveLength(1)
  expect(open[0]!.id).not.toBe(first!.id)
  expect(open[0]!.answeredAt).toBeNull()
})

test('phòng nghe mọi tin, bot chính nghỉ: chờ gom nên bot được nhắc vẫn giành được tin; không ai giành thì báo nghỉ, không chạy bot; không chuyển lượt cho bot đang nghỉ', async () => {
  const inRoom = eq(schema.channelThread.externalId, G)
  const say = (id: string, via: string, extra: object = {}) => ingest(h.d, via, { type: 'message', message: { thread: { kind: 'group', externalId: G, title: 'Khách sỉ An Phát' }, from: { externalId: '900', name: 'Chị Hạnh' }, externalId: id, text: 'có ai không', mentionsBot: false, at: h.now(), ...extra } })
  const reset = async () => { await h.db.update(schema.channelHandoff).set({ closedAt: h.now() }); await h.db.update(schema.channelThread).set({ state: 'bot', turnDueAt: null, humanUntil: null, afterHoursDay: null }).where(inRoom); await h.db.update(schema.channelMessage).set({ seenByBot: true }) }
  const due = async () => { const from = h.turns.length; h.advance(5000); await h.turnWorker.tick(); return h.turns.slice(from) }
  await h.db.update(schema.channelRoom).set({ listen: 'all' })
  await reset()
  // Tài khoản của Mai (đang nghỉ) thấy tin trước mà không biết tin nhắc ai; tài khoản của Tín tới sau, được nhắc.
  h.setReply(() => ({ status: 'ok' as const, text: 'Dạ Tín đây', files: [], handoff: null, tokens: 1, pass: { botId: 'b2', note: 'hỏi giá' } }))
  expect(await say('gom-1', 'c2')).toBe('scheduled')
  expect(await say('gom-1', 'c1', { mentionsBot: true })).toBe('scheduled')
  const ran = await due()
  expect(ran.map((t) => t.botId)).toEqual(['b1'])
  expect(ran[0]!.room!.peers).toEqual([{ botId: 'b2', name: 'Mai', available: false }])
  // Tín cố chuyển cho Mai đang nghỉ: không tạo lượt cho Mai.
  expect((await h.db.select().from(schema.channelThread).where(inRoom)).map((t) => [t.state, t.turnDueAt])).toEqual([['bot', null], ['bot', null]])

  await reset()
  const before = (await h.texts('gm')).length
  expect(await say('gom-2', 'c2')).toBe('scheduled')
  expect(await due()).toEqual([])
  expect((await h.db.select().from(schema.channelThread).where(inRoom)).map((t) => [t.state, t.turnDueAt])).toEqual([['needs_human', null], ['needs_human', null]])
  expect((await h.texts('gm')).slice(before).filter((m) => m.sender === 'bot')).toHaveLength(1)
})
