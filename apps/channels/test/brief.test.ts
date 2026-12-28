import { and, eq, isNull } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { channelSpaceKey, schema, sealChannelText } from '@aris/db'
import { readHandoff } from '../src/handoff.ts'
import { BriefWorker } from '../src/brief.ts'
import { loadChannel } from '../src/store.ts'
import { type Harness, startHarness } from './harness.ts'

let h: Harness
beforeAll(async () => { h = await startHarness() })
afterAll(async () => { await h.close() })

test('cụm từ chuyển người: BriefWorker điền tóm tắt, briefState thành ready; bọc tin khách là dữ liệu', async () => {
  await h.dm('820', 'Chị Hạnh', 'Cho chị gặp nhân viên về đơn hàng 123')
  const th = await h.thread('820')
  h.setBrief(async (p) => { h.briefInputs.push(p.text); return { summary: 'Chị Hạnh hỏi đơn 123.', suggestedReply: 'Dạ em kiểm tra đơn 123 giúp chị.' } })
  const w = new BriefWorker(h.d)
  expect(await w.tick()).toBe(true)
  const ch = (await loadChannel(h.db, 'c1'))!
  expect(await readHandoff(h.db, h.d, ch, th.id)).toMatchObject({ briefState: 'ready', summary: 'Chị Hạnh hỏi đơn 123.', suggestedReply: 'Dạ em kiểm tra đơn 123 giúp chị.' })
  expect(h.briefInputs[0]).toContain('<guest_message from="Chị Hạnh">')
  expect(await w.tick()).toBe(false)
})

test('runtime lỗi: briefState thành none, không thử lại, không ném', async () => {
  await h.dm('821', 'Chị Lan', 'Tôi muốn khiếu nại')
  const th = await h.thread('821')
  let calls = 0
  h.setBrief(async () => { calls++; throw new Error('runtime tắt') })
  const w = new BriefWorker(h.d)
  await w.tick()
  const [r] = await h.db.select().from(schema.channelHandoff).where(and(eq(schema.channelHandoff.threadId, th.id), isNull(schema.channelHandoff.closedAt)))
  expect(r!.briefState).toBe('none')
  await w.tick()
  expect(calls).toBe(1)
})

test('kết quả rỗng: briefState none; dòng pending quá 5 phút bị đánh none không gọi runtime', async () => {
  await h.dm('822', 'Chị Mai', 'Gặp nhân viên giúp tôi')
  const th = await h.thread('822')
  h.setBrief(async () => ({ summary: null, suggestedReply: null }))
  await new BriefWorker(h.d).tick()
  const [r] = await h.db.select().from(schema.channelHandoff).where(and(eq(schema.channelHandoff.threadId, th.id), isNull(schema.channelHandoff.closedAt)))
  expect(r!.briefState).toBe('none')

  await h.dm('823', 'Chị Cúc', 'Cho gặp nhân viên')
  const th2 = await h.thread('823')
  h.advance(6 * 60_000)
  let called = false
  h.setBrief(async () => { called = true; return { summary: 'x', suggestedReply: null } })
  await new BriefWorker(h.d).tick()
  expect(called).toBe(false)
  const [r2] = await h.db.select().from(schema.channelHandoff).where(and(eq(schema.channelHandoff.threadId, th2.id), isNull(schema.channelHandoff.closedAt)))
  expect(r2!.briefState).toBe('none')
})

test('tin thoại đã nghe: tóm tắt đưa chữ nghe được thay chữ giữ chỗ', async () => {
  await h.dm('825', 'Chị Mận', 'gặp nhân viên')
  const th = await h.thread('825')
  const ch = (await loadChannel(h.db, 'c1'))!
  const key = await channelSpaceKey(h.db, h.master, ch.spaceId)
  const [msg] = await h.db.select().from(schema.channelMessage).where(eq(schema.channelMessage.threadId, th.id))
  await h.db.update(schema.channelMessage).set({ voiceState: 'done', voiceSec: 4, transcript: sealChannelText(key, msg!.id, 'em lấy năm cái') }).where(eq(schema.channelMessage.id, msg!.id))
  h.setBrief(async (p) => { h.briefInputs.push(p.text); return { summary: 'ok', suggestedReply: '' } })
  await new BriefWorker(h.d).tick()
  expect(h.briefInputs.at(-1)).toContain('[Tin nhắn thoại] em lấy năm cái')
})
