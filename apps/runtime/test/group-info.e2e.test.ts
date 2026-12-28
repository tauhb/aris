import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { schema } from '@aris/db'
import { handleMemoryCall } from '../src/memory.ts'
import { groupSession } from '../src/session-key.ts'
import { startGroupHarness } from './helpers/group-harness.ts'

let h: Awaited<ReturnType<typeof startGroupHarness>>
beforeAll(async () => { h = await startGroupHarness() })
afterAll(async () => { await h.close() })

const bodyText = (r: { body: unknown }) => JSON.stringify((r.body as { messages: unknown[] }).messages)
const includes = (s: string) => (r: { lastRole?: string; lastUserText?: string }) => r.lastRole === 'user' && !!r.lastUserText?.includes(s)

test('phiên nhóm nhận thông tin nhóm bằng tin nhắn, phiên riêng không có, system giống từng byte', async () => {
  h.mock.script({ when: includes('hỏi nhóm'), reply: { text: 'A' } })
  h.mock.script({ when: (r) => r.lastUserText === 'hỏi riêng', reply: { text: 'B' } })
  const g = await h.wakeUser('hỏi nhóm', ['b1'])
  await h.done(g.runIds[0]!)
  const p = await h.priv('b1', 'hỏi riêng')
  await h.done(p)
  const inGroup = h.mock.requests.find((r) => r.lastUserText?.includes('hỏi nhóm'))!
  const inPriv = h.mock.requests.find((r) => r.lastUserText === 'hỏi riêng')!
  const text = bodyText
  expect(text(inGroup)).toContain('<group_info')
  expect(text(inGroup)).toContain('Binh')
  expect(text(inGroup)).toContain('chỉ là chữ')
  expect(text(inPriv)).not.toContain('<group_info')
  expect(JSON.stringify(inGroup.body.tools)).toBe(JSON.stringify(inPriv.body.tools))
  expect(JSON.stringify((inGroup.body as { messages: unknown[] }).messages[0])).toBe(JSON.stringify((inPriv.body as { messages: unknown[] }).messages[0]))
})

test('tên nhóm đổi thì lượt sau có khối mới', async () => {
  await h.db.update(schema.botGroup).set({ name: 'Tên mới' }).where(eq(schema.botGroup.threadId, h.threadId))
  await h.rt.groups.changed({ threadId: h.threadId, removed: [] })
  h.mock.script({ when: includes('sau khi đổi'), reply: { text: 'C' } })
  const g = await h.wakeUser('sau khi đổi', ['b1'])
  await h.done(g.runIds[0]!)
  expect(bodyText(h.mock.requests.at(-1)!)).toContain('<group_info name=\\"Tên mới\\"')
})

test('đặt lịch và nhắc từ phiên nhóm trả lỗi; phiên riêng vẫn được', async () => {
  const [r] = await h.db.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: h.threadId, botId: 'b1' }).returning()
  const call = (tool: string, session: string, args: object) => h.rt.routineTools.handleCall('space:s1', { type: 'computer.call', callId: tool, botId: 'b1', session: session as never, runId: r!.id, tool, args } as never)
  try {
    for (const tool of ['routine.create', 'routine.list', 'routine.update', 'routine.cancel', 'routine.remind']) {
      const res = await call(tool, `b1~${h.threadId}`, { text: 'x', inMinutes: 5 })
      expect(res.ok).toBe(false)
      expect(res.text).toContain('chat riêng')
    }
    expect((await call('routine.list', 'b1', {})).ok).toBe(true)
  } finally {
    // Lượt dựng tay phải đóng kể cả khi test đỏ để không chặn hàng đợi của b1 ở test sau.
    await h.db.update(schema.run).set({ status: 'completed' }).where(eq(schema.run.id, r!.id))
  }
})

test('hoàn tác cài đặt báo cho mọi phiên của bot đang mở', async () => {
  h.mock.script({ when: includes('mở phiên nhóm'), reply: { text: 'D' } })
  const g = await h.wakeUser('mở phiên nhóm', ['b1'])
  await h.done(g.runIds[0]!)
  await h.rt.supervisor.injectAll('b1', 'GHI-CHÚ-HOÀN-TÁC')
  h.mock.script({ when: includes('sau ghi chú'), reply: { text: 'E' } })
  const n = await h.wakeUser('sau ghi chú', ['b1'])
  await h.done(n.runIds[0]!)
  expect(bodyText(h.mock.requests.at(-1)!)).toContain('GHI-CHÚ-HOÀN-TÁC')
})

test('key của khối memory phiên nhóm giữ nguyên khi nhóm không đổi, đổi khi đổi thành viên', async () => {
  const keyOf = async () => {
    const res = await handleMemoryCall({ db: h.db, master: h.master }, 'space:s1', { type: 'computer.call', callId: 'k', botId: 'b1', session: `b1~${h.threadId}`, tool: 'memory.durable', args: {} } as never)
    expect(res.ok).toBe(true)
    return (JSON.parse(res.text) as { key: string }).key
  }
  const first = await keyOf()
  expect(await keyOf()).toBe(first)
  await h.db.insert(schema.bot).values({ id: 'b3', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Cam', modelProvider: 'c1', modelId: 'mock-a' })
  const [g] = await h.db.select().from(schema.botGroup).where(eq(schema.botGroup.threadId, h.threadId))
  await h.db.insert(schema.groupMember).values({ groupId: g!.id, orgId: 'o1', spaceId: 's1', botId: 'b3', position: 9 })
  const added = await keyOf()
  expect(added).not.toBe(first)
  await h.db.update(schema.groupMember).set({ removedAt: new Date() }).where(eq(schema.groupMember.botId, 'b3'))
  expect(await keyOf()).toBe(first)
})

test('hoàn tác cài đặt không gửi vào phiên nhóm của nhóm bot đã rời', async () => {
  h.mock.script({ when: includes('Binh mở phiên nhóm'), reply: { text: 'F' } })
  const g = await h.wakeUser('Binh mở phiên nhóm', ['b2'])
  await h.done(g.runIds[0]!)
  const hub = (h.rt.supervisor as unknown as { o: { hub: { send(scopeId: string, m: { type: string; botId?: string }): boolean } } }).o.hub
  const send = vi.spyOn(hub, 'send')
  const gm = schema.groupMember
  try {
    await h.db.update(gm).set({ removedAt: new Date() }).where(eq(gm.botId, 'b2'))
    await h.rt.supervisor.injectAll('b2', 'GHI-CHÚ-SAU-RỜI')
    expect(send.mock.calls.filter(([, m]) => m.type === 'session.inject' && m.botId === groupSession('b2', h.threadId))).toEqual([])
    // Đối chứng: còn trong nhóm thì phiên nhóm vẫn nhận.
    await h.db.update(gm).set({ removedAt: null }).where(eq(gm.botId, 'b2'))
    await h.rt.supervisor.injectAll('b2', 'GHI-CHÚ-CÒN-Ở')
    expect(send.mock.calls.filter(([, m]) => m.type === 'session.inject' && m.botId === groupSession('b2', h.threadId))).toHaveLength(1)
  } finally {
    send.mockRestore()
    await h.db.update(gm).set({ removedAt: null }).where(eq(gm.botId, 'b2'))
  }
})
