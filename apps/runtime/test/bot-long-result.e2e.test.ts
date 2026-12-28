import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema } from '@aris/db'
import { startSubagentHarness } from './helpers/subagent-harness.ts'

let h: Awaited<ReturnType<typeof startSubagentHarness>>
const LONG = `DAU_BAO_CAO${'y'.repeat(20_000)}PHAN_GIUA${'z'.repeat(20_000)}KET_LUAN`

beforeAll(async () => {
  h = await startSubagentHarness()
  await h.setMode('never')
  await h.db.insert(schema.bot).values({ id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bin', modelProvider: 'c1', modelId: 'mock-a', approvalMode: 'never' })
  await h.db.insert(schema.thread).values({ id: 'th2', orgId: 'o1', spaceId: 's1', botId: 'b2' })
})
afterAll(async () => { await h?.close() })

test('Bin trả báo cáo 40.000 ký tự: Aris nhận đầu, đuôi, đọc phần giữa bằng tool, không có thẻ duyệt, hội thoại chỉ nối thêm', async () => {
  h.mock.script({ when: h.said('giao viết dài'), reply: { toolCall: { name: 'message_bot', args: { to: 'Bin', text: 'Viết báo cáo dài' } } } })
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('Viết báo cáo dài'), reply: { text: LONG } })
  h.mock.script({
    when: (r) => r.lastRole === 'user' && r.lastUserText.startsWith('[Kết quả các việc'),
    get reply() {
      const id = /id "([^"]+)"/.exec(h.mock.requests.at(-1)!.lastUserText)![1]!
      return { toolCall: { name: 'read_bot_message', args: { id, offset: 6000, limit: 8000 } } }
    },
  })
  h.mock.script({ when: (r) => r.lastRole === 'tool' && JSON.stringify(r.messages.at(-1)).includes('yyy'), reply: { text: 'TONG_HOP_CUOI' } })
  const from = h.cards.length
  await h.prompt('l1', 'giao viết dài')
  await h.until(() => h.mock.requests.some((r) => r.lastRole === 'tool' && JSON.stringify(r.messages.at(-1)).includes('offset')), 60_000)
  const reqs = h.mock.requests.filter((r) => r.messages.some((m) => JSON.stringify(m.content).includes('[Kết quả các việc')))
  expect(reqs.length).toBeGreaterThan(1)
  expect(JSON.stringify(reqs[0]!.messages)).not.toContain('PHAN_GIUA')
  // Tool chỉ nối vào đuôi: phần đầu request của lượt trước giữ nguyên từng byte.
  expect(reqs[1]!.messages.slice(0, reqs[0]!.messages.length)).toEqual(reqs[0]!.messages)
  expect(h.cards.slice(from).some((c) => c.kind === 'tool-approval' && c.tool === 'read_bot_message')).toBe(false)
}, 120_000)
