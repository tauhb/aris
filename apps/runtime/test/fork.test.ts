// NC23a: rẽ nhánh. Supervisor.fork (mốc, bận, ghi chú tới mốc, dự phòng) và projector ghi phiên 'fork' kèm thẻ divider.
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { appendMessage, createDb, listMessages, newWrappedSpaceKey, runMigrations, schema, seal, type Db } from '@aris/db'
import { Projector } from '../src/projector.ts'
import { privateSession } from '../src/session-key.ts'
import { Supervisor } from '../src/supervisor.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
let userMsg: string, pickedBot: string, laterBot: string

const prompts: string[] = []
const helper = (line: string | null): typeof fetch => (async (_u: unknown, init?: RequestInit) => {
  prompts.push(String(init?.body))
  if (line === null) return new Response('hỏng', { status: 500 })
  return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ lines: [line] }) } }], usage: { prompt_tokens: 50, completion_tokens: 10 } }), { status: 200, headers: { 'content-type': 'application/json' } })
}) as never

function sup(f: typeof fetch) {
  const sent: Array<Record<string, unknown>> = []
  const s = new Supervisor({ db, master, dataDir: '', gatewayUrl: '', idleMs: 60_000, turnTimeoutMs: 60_000, hub: { send: (_scope: string, m: Record<string, unknown>) => { sent.push(m); return true } } as never, projector: {} as never, modelFetch: f, deepseekHosts: ['ds.test'] })
  ;(s as unknown as { ensureBot: () => Promise<{ scopeId: string }> }).ensureBot = async () => ({ scopeId: 'sc1' })
  return { s, sent }
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'cr1', orgId: 'o1', ownerId: 'u1', label: 'DS', baseUrl: 'http://ds.test/v1', apiKey: seal(master, 'k', 'model_credential:cr1'), models: ['ds-chat'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Tín', modelProvider: 'cr1', modelId: 'ds-chat' })
  await db.insert(schema.bot).values({ id: 'b-cu', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Cũ', modelProvider: 'cr1', modelId: 'ds-chat' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  await db.insert(schema.chatSession).values({ orgId: 'o1', spaceId: 's1', threadId: 'th1', segment: 1, reason: 'first', startedAt: new Date(Date.now() - 600_000) })
  await db.transaction(async (tx) => {
    userMsg = (await appendMessage(tx, master, { threadId: 'th1', role: 'user', blocks: [{ type: 'text', text: 'CAU_HOI_DAU' }], authorId: 'u1' })).id
    pickedBot = (await appendMessage(tx, master, { threadId: 'th1', role: 'bot', blocks: [{ type: 'text', text: 'TRA_LOI_DUOC_CHON' }] })).id
    await appendMessage(tx, master, { threadId: 'th1', role: 'user', blocks: [{ type: 'text', text: 'CAU_HOI_SAU' }], authorId: 'u1' })
    laterBot = (await appendMessage(tx, master, { threadId: 'th1', role: 'bot', blocks: [{ type: 'text', text: 'SAU_MOC' }] })).id
  })
})
afterAll(async () => { await end(); await t?.drop() })

describe('Supervisor.fork', () => {
  it('có run đang chạy: BUSY', async () => {
    await db.insert(schema.run).values({ id: 'r-busy', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'running' })
    const { s, sent } = sup(helper('x'))
    await expect(s.fork(privateSession('b1'), { messageId: pickedBot })).rejects.toThrow('BUSY')
    expect(sent).toHaveLength(0)
    await db.update(schema.run).set({ status: 'completed' }).where(eq(schema.run.id, 'r-busy'))
  })

  it('tin của người hoặc tin không có: NOT_FOUND', async () => {
    const { s } = sup(helper('x'))
    await expect(s.fork(privateSession('b1'), { messageId: userMsg })).rejects.toThrow('NOT_FOUND')
    await expect(s.fork(privateSession('b1'), { messageId: 'khong-co' })).rejects.toThrow('NOT_FOUND')
  })

  it('Model phụ trả ghi chú: session.renew reason fork, ghi chú chỉ đọc tới mốc', async () => {
    prompts.length = 0
    const { s, sent } = sup(helper('Đã chốt phương án A'))
    await s.fork(privateSession('b1'), { messageId: pickedBot })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ type: 'session.renew', botId: privateSession('b1'), reason: 'fork', handoff: ['Đã chốt phương án A'], forkAnswer: 'TRA_LOI_DUOC_CHON', forkMessageId: pickedBot })
    expect(typeof sent[0]!.forkAt).toBe('string')
    const sentToHelper = prompts.join('\n')
    expect(sentToHelper).toContain('TRA_LOI_DUOC_CHON')
    expect(sentToHelper).not.toContain('SAU_MOC')
    expect(sentToHelper).not.toContain('CAU_HOI_SAU')
    expect(String(sent[0]!.fallback)).not.toContain('SAU_MOC')
  })

  it('Model phụ lỗi: handoff null, fallback có các dòng tới mốc', async () => {
    const { s, sent } = sup(helper(null))
    await s.fork(privateSession('b1'), { messageId: pickedBot })
    expect(sent[0]).toMatchObject({ reason: 'fork', handoff: null })
    const fb = String(sent[0]!.fallback)
    expect(fb).toContain('CAU_HOI_DAU')
    // Câu trả lời được chọn đi riêng ở forkAnswer, không lặp trong fallback.
    expect(fb).not.toContain('TRA_LOI_DUOC_CHON')
    expect(sent[0]!.forkAnswer).toBe('TRA_LOI_DUOC_CHON')
    expect(fb).not.toContain('SAU_MOC')
  })

  it('rẽ từ tin cuối: fallback gồm các tin trước đó, tin được chọn ở forkAnswer', async () => {
    const { s, sent } = sup(helper(null))
    await s.fork(privateSession('b1'), { messageId: laterBot })
    expect(String(sent[0]!.fallback)).toContain('CAU_HOI_SAU')
    expect(sent[0]!.forkAnswer).toBe('SAU_MOC')
  })

  it('thread có tin cũ hơn dòng chat_session đầu tiên (trước NC17): vẫn rẽ nhánh được, đọc từ đầu thread', async () => {
    await db.insert(schema.thread).values({ id: 'th-cu', orgId: 'o1', spaceId: 's1', botId: 'b-cu' })
    await db.insert(schema.chatSession).values({ orgId: 'o1', spaceId: 's1', threadId: 'th-cu', segment: 1, reason: 'first', startedAt: new Date(Date.now() + 3_600_000) })
    const id = await db.transaction(async (tx) => {
      await appendMessage(tx, master, { threadId: 'th-cu', role: 'user', blocks: [{ type: 'text', text: 'HOI_CU' }], authorId: 'u1' })
      return (await appendMessage(tx, master, { threadId: 'th-cu', role: 'bot', blocks: [{ type: 'text', text: 'DAP_CU' }] })).id
    })
    prompts.length = 0
    const { s, sent } = sup(helper('Ghi chú cũ'))
    await s.fork(privateSession('b-cu'), { messageId: id })
    expect(sent[0]).toMatchObject({ reason: 'fork', handoff: ['Ghi chú cũ'], forkAnswer: 'DAP_CU', forkMessageId: id })
    expect(prompts.join('\n')).toContain('HOI_CU')
  })

  it('đã gửi renew cho phiên này (marker còn hạn): BUSY, không viết ghi chú nữa', async () => {
    const { s, sent } = sup(helper('x'))
    ;(s as unknown as { renewAsked: Map<string, { segment: number; at: number }> }).renewAsked.set(privateSession('b1'), { segment: 1, at: Date.now() })
    prompts.length = 0
    await expect(s.fork(privateSession('b1'), { messageId: pickedBot })).rejects.toThrow('BUSY')
    expect(sent).toHaveLength(0)
    expect(prompts).toHaveLength(0)
  })
})

describe('projector: rotated reason fork', () => {
  it('chat_session.reason fork kèm fork_message_id, thẻ divider có forkFrom', async () => {
    const p = new Projector(db, master, { flushMs: 20 })
    const at = new Date().toISOString()
    await p.handle({ type: 'rotated', botId: privateSession('b1'), segment: 2, reason: 'fork', startedAt: at, forkMessageId: pickedBot, forkAt: '2026-12-01T03:00:00.000Z', handoff: ['Ghi chú'], handoffSource: 'helper' })
    await p.flushAll()
    const [row] = await db.select().from(schema.chatSession).where(eq(schema.chatSession.segment, 2))
    expect(row).toMatchObject({ threadId: 'th1', reason: 'fork', forkMessageId: pickedBot, handoffSource: 'helper' })
    const msgs = await db.transaction((tx) => listMessages(tx, master, { threadId: 'th1', limit: 50 }))
    const card = msgs.flatMap((m) => m.blocks).map((b) => (b as { card?: Record<string, unknown> }).card).find((c) => c?.kind === 'session_divider')
    expect(card).toMatchObject({ reason: 'fork', segment: 2, forkFrom: { messageId: pickedBot, at: '2026-12-01T03:00:00.000Z' } })
  })
})
