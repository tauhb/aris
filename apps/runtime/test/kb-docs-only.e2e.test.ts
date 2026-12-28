// NC6: chế độ "Chỉ trả lời theo tài liệu" ở phiên riêng: bridge ẩn tool memory và web_search/web_fetch, không chèn khối memory.
// Đổi cờ giữa phiên (bot.updated) áp ngay từ lượt sau trên phiên đang mở: memory dùng điều kiện theo bước (when), web gỡ bằng hàm gỡ của restrict().
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { schema } from '@aris/db'
import { startSubagentHarness } from './helpers/subagent-harness.ts'

let h: Awaited<ReturnType<typeof startSubagentHarness>>
beforeAll(async () => {
  h = await startSubagentHarness()
  await h.db.insert(schema.kbCollection).values({ id: 'k1', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'Sổ tay', createdBy: 'u1' })
  await h.db.insert(schema.botKbCollection).values({ botId: 'b1', collectionId: 'k1', orgId: 'o1', spaceId: 's1' })
  await h.db.update(schema.bot).set({ kbDocsOnly: true }).where(eq(schema.bot.id, 'b1'))
})
afterEach(async () => { await h.quiet() }, 130_000)
afterAll(async () => { await h?.close() })

const ask = async (id: string, text: string) => {
  h.mock.script({ when: h.once(h.said(text)), reply: { text: 'Dạ.' } })
  const from = h.mock.requests.length
  await h.prompt(id, text); await h.runIs(id, 'completed')
  return h.mock.requests.slice(from).find(h.said(text))!
}

test('docs-only: không có tool memory, web; có kb_search; không chèn khối memory', async () => {
  const r = await ask('d1', 'hỏi lần một')
  expect(r.toolNames).toContain('kb_search')
  for (const n of ['remember', 'recall_memory', 'save_shared_memory', 'web_search', 'web_fetch']) expect(r.toolNames).not.toContain(n)
  expect(JSON.stringify(r.messages)).not.toContain('durable_memory')
}, 120_000)

test('tắt docs-only giữa phiên: lượt sau có lại tool memory và web; bật lại thì ẩn lại', async () => {
  await h.db.update(schema.bot).set({ kbDocsOnly: false }).where(eq(schema.bot.id, 'b1'))
  await h.rt.supervisor.botUpdated('b1')
  const r = await ask('d2', 'hỏi lần hai')
  for (const n of ['remember', 'recall_memory', 'web_search', 'kb_search']) expect(r.toolNames).toContain(n)
  await h.db.update(schema.bot).set({ kbDocsOnly: true }).where(eq(schema.bot.id, 'b1'))
  await h.rt.supervisor.botUpdated('b1')
  const r3 = await ask('d3', 'hỏi lần ba')
  for (const n of ['remember', 'web_search', 'web_fetch']) expect(r3.toolNames).not.toContain(n)
  expect(r3.toolNames).toContain('kb_search')
}, 120_000)
