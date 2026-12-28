import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema } from '@aris/db'
import { RemindWorker } from '../src/remind.ts'
import { markHandoffAnswered } from '../src/handoff.ts'
import { type Harness, startHarness } from './harness.ts'

let h: Harness
beforeAll(async () => { h = await startHarness() })
afterAll(async () => { await h.close() })

test('đúng 15 phút, một lần, trong giờ; trả lời rồi thì không nhắc', async () => {
  await h.db.update(schema.channel).set({ hoursFrom: '08:00', hoursTo: '21:00', remindMin: 15 }).where(eq(schema.channel.id, 'c1'))
  const w = new RemindWorker(h.d)
  await h.dm('840', 'Chị Hạnh', 'cho tôi gặp nhân viên')
  h.advance(14 * 60_000)
  expect(await w.tick()).toBe(0)
  h.advance(2 * 60_000)
  expect(await w.tick()).toBe(1)
  expect(await w.tick()).toBe(0) // một lần
  expect(h.sentMail.some((m) => m.subject.includes('Khách đang chờ người'))).toBe(true)

  await h.dm('841', 'Chị Lan', 'người thật')
  const th = await h.thread('841')
  await markHandoffAnswered(h.db, th.id, 'minh', h.now())
  h.advance(20 * 60_000)
  expect(await w.tick()).toBe(0)
})

test('ngoài giờ không nhắc; tới giờ mở cửa thì nhắc ngay', async () => {
  const w = new RemindWorker(h.d)
  h.advance(12 * 3600_000) // quá 21:00 theo giờ VN
  await h.dm('842', 'Anh Quân', 'cho gặp nhân viên')
  h.advance(30 * 60_000)
  expect(await w.tick()).toBe(0)
  h.advance(11 * 3600_000) // sáng hôm sau, trong giờ
  expect(await w.tick()).toBe(1)
})

test('remind_min = 0 là tắt', async () => {
  await h.db.update(schema.channel).set({ remindMin: 0 }).where(eq(schema.channel.id, 'c1'))
  await h.dm('843', 'Chị Thu', 'gặp nhân viên')
  h.advance(60 * 60_000)
  expect(await new RemindWorker(h.d).tick()).toBe(0)
})
