import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema } from '@aris/db'
import { type Harness, startHarness } from './harness.ts'

let h: Harness
beforeAll(async () => { h = await startHarness() })
afterAll(async () => { await h.close() })

test('khách nhắn liên tục: lượt chạy khi chạm trần 30 giây, tin sau nối vào lượt kế', async () => {
  await h.db.update(schema.channel).set({ batchSec: 5 }).where(eq(schema.channel.id, 'c1'))
  await h.dm('850', 'Chị Hạnh', 'tin 1')
  for (let i = 2; i <= 7; i++) { h.advance(4000); await h.dm('850', 'Chị Hạnh', `tin ${i}`) } // 24 giây, mỗi tin dời hẹn
  expect(await h.turnWorker.tick()).toBe(false)
  h.advance(6000) // 30 giây kể từ tin đầu: tới trần
  expect(await h.turnWorker.tick()).toBe(true)
  expect(h.turns.at(-1)!.text).toContain('tin 1')
  await h.dm('850', 'Chị Hạnh', 'tin 8')
  h.advance(5000); await h.turnWorker.tick()
  expect(h.turns.at(-1)!.text).toContain('tin 8')
})

test('batch_sec = 0: chạy ngay không chờ', async () => {
  await h.db.update(schema.channel).set({ batchSec: 0 }).where(eq(schema.channel.id, 'c1'))
  await h.dm('851', 'Chị Lan', 'alo')
  expect(await h.turnWorker.tick()).toBe(true)
})
