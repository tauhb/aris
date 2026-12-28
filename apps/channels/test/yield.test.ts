import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema, setFeature } from '@aris/db'
import { holdUntil } from '../src/ingest.ts'
import { type Harness, startHarness } from './harness.ts'

let h: Harness
beforeAll(async () => { h = await startHarness() })
afterAll(async () => { await h.close() })

test('người trực đang gõ: lượt bot dời; hết gõ thì chạy; quá trần 60 giây thì chạy', async () => {
  await h.dm('860', 'Chị Hạnh', 'cho hỏi giá')
  const th = await h.thread('860')
  await h.db.update(schema.channelThread).set({ staffTypingUntil: new Date(h.now().getTime() + 15_000), turnFirstAt: h.now() }).where(eq(schema.channelThread.id, th.id))
  h.advance(6000)
  expect(await h.turnWorker.tick()).toBe(false) // còn đang gõ
  h.advance(10_000)
  expect(await h.turnWorker.tick()).toBe(true)  // hết 15 giây
})

test('người gõ mãi: bot vẫn chạy khi quá trần 60 giây kể từ tin đầu', async () => {
  await h.dm('861', 'Chị Lan', 'alo')
  const th = await h.thread('861')
  const first = h.now()
  h.advance(65_000)
  await h.db.update(schema.channelThread).set({ staffTypingUntil: new Date(h.now().getTime() + 15_000), turnFirstAt: first }).where(eq(schema.channelThread.id, th.id))
  expect(await h.turnWorker.tick()).toBe(true)
})

test('lượt kết thúc xoá turnFirstAt', async () => {
  await h.dm('863', 'Anh Nam', 'chào shop')
  h.advance(6000)
  expect(await h.turnWorker.tick()).toBe(true)
  expect((await h.thread('863')).turnFirstAt).toBeNull()
})

test('customer_care tắt: lượt khách không chạy runtime', async () => {
  await h.dm('864', 'Chị Mai', 'alo')
  h.advance(6000)
  const before = h.turns.length
  await h.db.transaction((tx) => setFeature(tx, { orgId: 'o1', key: 'customer_care', enabled: false, userId: 'lan' }))
  h.d.features.invalidate('o1')
  await h.turnWorker.tick()
  expect(h.turns.length).toBe(before)
  await h.db.transaction((tx) => setFeature(tx, { orgId: 'o1', key: 'customer_care', enabled: true, userId: 'lan' }))
  h.d.features.invalidate('o1')
})

test('yield_min thay cho 10 phút cố định: tin người trực gõ từ ứng dụng giữ bot im đúng số phút của kênh', async () => {
  await h.db.update(schema.channel).set({ yieldMin: 2 }).where(eq(schema.channel.id, 'c1'))
  expect(holdUntil(h.now(), 2).getTime() - h.now().getTime()).toBe(120_000)
  await h.dm('862', 'Anh Quân', 'hello')
  const { ingest } = await import('../src/ingest.ts')
  await ingest(h.d, 'c1', { type: 'own_message', thread: { kind: 'direct', externalId: '862' }, externalId: 'own-862', text: 'em đây ạ', at: h.now() } as never)
  const th = await h.thread('862')
  expect(th.state).toBe('human')
  expect(th.humanUntil!.getTime() - h.now().getTime()).toBe(120_000)
  await h.db.update(schema.channel).set({ yieldMin: 10 }).where(eq(schema.channel.id, 'c1'))
})
