import { and, eq, isNull } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema } from '@aris/db'
import { readHandoff } from '../src/handoff.ts'
import { loadChannel } from '../src/store.ts'
import { type Harness, startHarness } from './harness.ts'

let h: Harness
beforeAll(async () => { h = await startHarness() })
afterAll(async () => { await h.close() })
const run = async () => { h.advance(5000); await h.turnWorker.tick() }
const open = (threadId: string) => h.db.select().from(schema.channelHandoff).where(and(eq(schema.channelHandoff.threadId, threadId), isNull(schema.channelHandoff.closedAt)))

test('bot gọi handoff có lý do, tóm tắt, câu gợi ý: một dòng mở, tóm tắt mã hoá', async () => {
  h.setReply(() => ({ status: 'ok', text: 'Mình chuyển cho nhân viên nhé.', files: [], tokens: 10,
    handoff: { reason: 'buying', summary: 'Anh Quân hỏi mua 200 áo.', suggestedReply: 'Dạ em gửi báo giá sỉ ngay ạ.' } }))
  await h.dm('810', 'Anh Quân', 'Cho anh hỏi mua sỉ 200 cái')
  await run()
  const th = await h.thread('810')
  expect(th.state).toBe('needs_human')
  const rows = await open(th.id)
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ reason: 'buying', source: 'bot', briefState: 'ready' })
  expect(rows[0]!.summary).not.toContain('Anh Quân') // đã mã hoá
  const ch = (await loadChannel(h.db, 'c1'))!
  const r = await readHandoff(h.db, h.d, ch, th.id)
  expect(r).toMatchObject({ reason: 'buying', summary: 'Anh Quân hỏi mua 200 áo.', suggestedReply: 'Dạ em gửi báo giá sỉ ngay ạ.' })
})

test('chuỗi handoff kiểu cũ vẫn chạy, thành lý do unknown', async () => {
  h.setReply(() => ({ status: 'ok', text: 'Mình chuyển nhé.', files: [], tokens: 10, handoff: 'khách cần người' }))
  await h.dm('811', 'Chị Mai', 'Em muốn hỏi chuyện lạ')
  await run()
  const th = await h.thread('811')
  expect((await open(th.id))[0]).toMatchObject({ reason: 'unknown', source: 'bot' })
})

test('cụm từ chuyển người: lý do keyword, tóm tắt đang chờ, câu cố định đi ra', async () => {
  await h.dm('812', 'Chị Hạnh', 'Cho chị gặp nhân viên')
  const th = await h.thread('812')
  expect(th.state).toBe('needs_human')
  expect((await open(th.id))[0]).toMatchObject({ reason: 'keyword', source: 'system', briefState: 'pending' })
})

test('lượt lỗi: lý do error, không tóm tắt', async () => {
  h.setReply(() => ({ status: 'error', code: 'RUN_FAILED' }))
  await h.dm('813', 'Chị Lan', 'Alo')
  await run()
  const th = await h.thread('813')
  expect((await open(th.id))[0]).toMatchObject({ reason: 'error', briefState: 'none' })
})

test('chỉ một dòng mở mỗi hội thoại; trả cho bot thì đóng dòng', async () => {
  const th = await h.thread('810')
  const ch = (await loadChannel(h.db, 'c1'))!
  await h.db.transaction(async (tx) => {
    const { openHandoff } = await import('../src/handoff.ts')
    const again = await openHandoff(tx, h.d, ch, th, { reason: 'angry', source: 'bot' }, h.now())
    expect(again.created).toBe(false)
  })
  expect(await open(th.id)).toHaveLength(1)
})
