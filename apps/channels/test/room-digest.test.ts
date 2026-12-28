import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ROOM } from '@aris/contracts/channels'
import { channelSpaceKey, schema, sealChannelText } from '@aris/db'
import { ingest } from '../src/ingest.ts'
import { DIGEST_NOTE, parseDigestReply } from '../src/rooms/digest.ts'
import { RoomKeeper } from '../src/rooms/keeper.ts'
import { type Harness, startHarness } from './harness.ts'
import { G, seedRoom } from './room-setup.ts'

let h: Harness, roomId = '', keeper: RoomKeeper
const R = schema.channelRoom, M = schema.channelMessage
let seq = 500
const auto = (text: string) => ingest(h.d, 'c2', { type: 'message', message: { thread: { kind: 'group', externalId: G, title: 'Khách sỉ An Phát' },
  from: { externalId: '777', name: 'Bot đơn hàng', automated: true }, externalId: String(seq++), text, mentionsBot: false, at: h.now() } })
beforeAll(async () => {
  h = await startHarness(); roomId = await seedRoom(h); keeper = new RoomKeeper(h.d)
  await h.db.update(R).set({ autoPolicy: 'digest', digestHours: 6 }).where(eq(R.id, roomId))
})
afterAll(async () => { await h.close() })

test('parseDigestReply: tóm tắt trong khối, phần sau là tin cho nhóm hoặc im', () => {
  expect(parseDigestReply('<digest_summary>3 đơn đã giao</digest_summary>\n[im lặng]')).toEqual({ summary: '3 đơn đã giao', post: null })
  expect(parseDigestReply('<digest_summary>Đơn #15 lỗi</digest_summary>\nĐơn #15 lỗi, chị Lan xem giúp')).toEqual({ summary: 'Đơn #15 lỗi', post: 'Đơn #15 lỗi, chị Lan xem giúp' })
  expect(parseDigestReply('không có khối')).toEqual({ summary: '', post: 'không có khối' })
})

test('tới giờ: bot chính đọc cả gói (khung gom), im → chỉ ghi chú tóm tắt; tin đã gom không vào gói sau', async () => {
  await auto('Đơn #12 đã giao'); await auto('Đơn #13 đã giao')
  expect(await keeper.tick()).toBe(0)
  h.advance(6 * 3_600_000)
  h.setReply(() => ({ status: 'ok', text: '<digest_summary>2 đơn đã giao</digest_summary>\n[im lặng]', files: [], handoff: null, tokens: 50 }))
  expect(await keeper.tick()).toBe(1)
  const input = h.turns.at(-1)!
  expect(input).toMatchObject({ botId: 'b2', channelThreadId: 'gm' })
  expect(input.text).toContain('gói tin của người gửi tự động')
  expect(input.text.match(/<auto_message from="Bot đơn hàng"/g)).toHaveLength(2)
  const texts = await h.texts('gm')
  expect(texts.at(-1)).toMatchObject({ sender: 'system', text: `${DIGEST_NOTE}\n2 đơn đã giao` })
  expect((await h.db.select().from(schema.channelOutbox).innerJoin(M, eq(M.id, schema.channelOutbox.messageId)).where(eq(M.roomId, roomId)))).toHaveLength(0)
  expect((await h.db.select().from(R).where(eq(R.id, roomId)))[0]).toMatchObject({ digestDueAt: null, digestFails: 0 })
})

test('gói quá ROOM.digestMax tin: giữ tin mới nhất, ghi số tin bị bỏ; bot đăng tin vào nhóm → vào hàng đợi bằng tài khoản bot chính', async () => {
  const [th] = await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.id, 'gm'))
  const [k] = await h.db.select().from(schema.channelContact).where(and(eq(schema.channelContact.channelId, 'c2'), eq(schema.channelContact.externalId, '777')))
  const key = await channelSpaceKey(h.db, h.master, 's1')
  const rows = Array.from({ length: ROOM.digestMax + 5 }, (_, i) => { const id = `dg-${i}`; return { id, orgId: 'o1', channelId: 'c2', threadId: th!.id, direction: 'in', sender: 'contact', contactId: k!.id,
    text: sealChannelText(key, id, `Đơn ${i}`), externalId: `x${i}`, roomId, externalMsgId: `x${i}`, createdAt: new Date(h.now().getTime() + i) } })
  await h.db.insert(M).values(rows)
  await h.db.update(R).set({ digestDueAt: h.now() }).where(eq(R.id, roomId))
  h.setReply(() => ({ status: 'ok', text: '<digest_summary>205 đơn</digest_summary>\nCó 205 đơn mới, chị Lan xem giúp', files: [], handoff: null, tokens: 50 }))
  h.advance(1000)
  expect(await keeper.tick()).toBe(1)
  expect(h.turns.at(-1)!.text).toContain('(5 tin cũ hơn đã bỏ, không có trong gói.)')
  expect(h.turns.at(-1)!.text).not.toContain('Đơn 4\n')
  const posted = (await h.texts('gm')).filter((x) => x.sender === 'bot').at(-1)!
  expect(posted.text).toBe('Có 205 đơn mới, chị Lan xem giúp')
  const [ob] = await h.db.select({ channelId: schema.channelOutbox.channelId }).from(schema.channelOutbox).innerJoin(M, eq(M.id, schema.channelOutbox.messageId)).where(eq(M.roomId, roomId))
  expect(ob).toMatchObject({ channelId: 'c2' })
})

test('gom hỏng: giữ gói, hẹn lần kế; ROOM.digestMaxFails lần liên tiếp → báo người trực, gói vẫn giữ', async () => {
  await auto('Đơn #99')
  h.setReply(() => ({ status: 'error', code: 'RUN_FAILED' }))
  for (let i = 1; i <= ROOM.digestMaxFails; i++) {
    h.advance(6 * 3_600_000 + 1000)
    expect(await keeper.tick()).toBe(1)
    expect((await h.db.select().from(R).where(eq(R.id, roomId)))[0]!.digestFails).toBe(i)
  }
  const [left] = await h.db.select().from(M).where(and(eq(M.roomId, roomId), eq(M.seenByBot, false)))
  expect(left).toBeTruthy()
  expect((await h.db.select().from(R).where(eq(R.id, roomId)))[0]!.digestDueAt).not.toBeNull()
})

test('lượt gom không chạy trùng lượt thường của bot chính: đang có lượt → hẹn lại, không tính hỏng; lúc gom giữ turn_started_at, xong thì bỏ', async () => {
  const TH = schema.channelThread
  await h.db.update(R).set({ digestFails: 0 }).where(eq(R.id, roomId))
  await auto('Đơn #100')
  await h.db.update(TH).set({ turnStartedAt: h.now() }).where(eq(TH.id, 'gm'))
  await h.db.update(R).set({ digestDueAt: h.now() }).where(eq(R.id, roomId))
  const n = h.turns.length
  expect(await keeper.tick()).toBe(0)
  expect(h.turns.length).toBe(n)
  const [busy] = await h.db.select().from(R).where(eq(R.id, roomId))
  expect(busy).toMatchObject({ digestFails: 0, digestDueAt: new Date(h.now().getTime() + 60_000) })
  await h.db.update(TH).set({ turnStartedAt: null }).where(eq(TH.id, 'gm'))
  h.advance(61_000)
  let during: Promise<Date | null> | null = null
  h.setReply(() => {
    during = h.db.select({ s: TH.turnStartedAt }).from(TH).where(eq(TH.id, 'gm')).then((x) => x[0]!.s)
    return { status: 'ok', text: '<digest_summary>1 đơn</digest_summary>\n[im lặng]', files: [], handoff: null, tokens: 5 }
  })
  expect(await keeper.tick()).toBe(1)
  expect(await during).not.toBeNull()
  expect((await h.db.select().from(TH).where(eq(TH.id, 'gm')))[0]!.turnStartedAt).toBeNull()
  expect((await h.db.select().from(R).where(eq(R.id, roomId)))[0]!.digestFails).toBe(0)
})

test('review cuối I1: gói 200 tin dài vẫn dưới trần GuestTurnInput (runtime giả kiểm hợp đồng) — bỏ tin cũ nhất, ghi số tin bị bỏ, mọi tin của gói đánh đã đọc', async () => {
  const [k] = await h.db.select().from(schema.channelContact).where(and(eq(schema.channelContact.channelId, 'c2'), eq(schema.channelContact.externalId, '777')))
  const key = await channelSpaceKey(h.db, h.master, 's1')
  const rows = Array.from({ length: ROOM.digestMax }, (_, i) => { const id = `dl-${i}`; return { id, orgId: 'o1', channelId: 'c2', threadId: 'gm', direction: 'in', sender: 'contact', contactId: k!.id,
    text: sealChannelText(key, id, `Dài ${i} ${'đ'.repeat(600)}`), externalId: `dl${i}`, roomId, externalMsgId: `dl${i}`, createdAt: new Date(h.now().getTime() + i) } })
  await h.db.insert(M).values(rows)
  await h.db.update(R).set({ digestDueAt: h.now(), digestFails: 0 }).where(eq(R.id, roomId))
  h.setReply(() => ({ status: 'ok', text: '<digest_summary>200 đơn</digest_summary>\n[im lặng]', files: [], handoff: null, tokens: 5 }))
  h.advance(1000)
  expect(await keeper.tick()).toBe(1)
  const text = h.turns.at(-1)!.text
  expect(text.length).toBeLessThanOrEqual(ROOM.turnTextMax)
  expect(text).toMatch(/\(\d+ tin cũ hơn đã bỏ, không có trong gói\.\)/)
  expect(text).toContain(`Dài ${ROOM.digestMax - 1} `)
  expect((await h.db.select().from(R).where(eq(R.id, roomId)))[0]!.digestFails).toBe(0)
  expect(await h.db.select().from(M).where(and(eq(M.roomId, roomId), eq(M.seenByBot, false), eq(M.sender, 'contact')))).toHaveLength(0)
})

test('NC20: tin bot đăng vào nhóm sau khi gom mang run_id của lượt gom; ghi chú tóm tắt (system) không có', async () => {
  await auto('Đơn #20 lỗi')
  h.advance(6 * 3_600_000)
  h.setReply(() => ({ status: 'ok', text: '<digest_summary>Đơn #20 lỗi</digest_summary>\nĐơn #20 lỗi, chị Lan xem giúp', files: [], handoff: null, tokens: 10, runId: 'run-dg1' }))
  expect(await keeper.tick()).toBe(1)
  const rows = await h.db.select({ sender: M.sender, runId: M.runId }).from(M).where(and(eq(M.roomId, roomId), eq(M.runId, 'run-dg1')))
  expect(rows).toEqual([{ sender: 'bot', runId: 'run-dg1' }])
  const note = await h.texts('gm')
  expect(note.some((m) => m.sender === 'system' && m.text?.includes('Đơn #20 lỗi'))).toBe(true)
})
