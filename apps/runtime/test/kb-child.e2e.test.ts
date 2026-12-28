// NC6d: bot con (subagent) của bot có bộ tài liệu dùng được kb_search; lời gọi mang runId của lượt gốc để trích dẫn và answer_cited dồn về lượt gốc.
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { schema } from '@aris/db'
import { KbCalls } from '../src/kb/calls.ts'
import { startSubagentHarness } from './helpers/subagent-harness.ts'

let h: Awaited<ReturnType<typeof startSubagentHarness>>
beforeAll(async () => { h = await startSubagentHarness() })
afterAll(async () => { await h?.close() })

test('bot không có bộ thì con không có kb_search', async () => {
  h.giao('xem tool không bộ', 'việc xem tool không bộ')
  await h.prompt('k0', 'xem tool không bộ')
  await h.until(() => h.mock.requests.some((r) => r.lastUserText.startsWith('việc xem tool không bộ')))
  const child = h.mock.requests.find((r) => r.lastUserText.startsWith('việc xem tool không bộ'))!
  expect(child.toolNames).not.toContain('kb_search')
  await h.runIs('k0', 'completed'); await h.quiet()
}, 120_000)

test('agent con của bot có bộ tài liệu có kb_search và gọi với runId lượt gốc', async () => {
  await h.db.insert(schema.kbCollection).values({ id: 'k1', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'Sổ tay', createdBy: 'u1' })
  await h.db.insert(schema.botKbCollection).values({ botId: 'b1', collectionId: 'k1', orgId: 'o1', spaceId: 's1' })
  await h.rt.supervisor.botUpdated('b1')
  const spy = vi.spyOn(KbCalls.prototype, 'handleCall').mockImplementation(async (_scope, m) => ({ type: 'computer.result', callId: m.callId, ok: true, text: 'KET_QUA_KB' }))
  try {
    h.mock.script({ when: h.once(h.childAsked('việc tra kho')), reply: { toolCall: { name: 'kb_search', args: { query: 'hoàn tiền' } } } })
    h.giao('tra kho', 'việc tra kho')
    await h.prompt('k1r', 'tra kho')
    await h.until(() => spy.mock.calls.length > 0)
    const child = h.mock.requests.find((r) => r.lastUserText.startsWith('việc tra kho'))!
    expect(child.toolNames).toContain('kb_search')
    const m = spy.mock.calls[0]![1]
    expect(m).toMatchObject({ botId: 'b1', tool: 'kb.search', runId: 'k1r', args: { query: 'hoàn tiền' } })
    await h.runIs('k1r', 'completed'); await h.quiet()
  } finally { spy.mockRestore() }
}, 120_000)
