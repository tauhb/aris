import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, listMessages, newWrappedSpaceKey, runMigrations, schema, type Db } from '@aris/db'
import { CitationBook, guestReply } from '../src/kb/citations.ts'
import { DOCS_ONLY_MEMORY, handleMemoryCall } from '../src/memory.ts'
import { eligible } from '../src/memory-review/review.ts'
import { Projector } from '../src/projector.ts'
import { guestSession, privateSession } from '../src/session-key.ts'
import { Supervisor } from '../src/supervisor.ts'
import { showSources } from '../src/guest/turns.ts'
import { botDocsOnly } from '../src/kb/docs-only.ts'
// @ts-expect-error bridge là JS thuần
import { DOCS_ONLY_HIDDEN, MEMORY_TOOLS } from '../bridge/index.js'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const book = new CitationBook()
const hit = (id: string, title: string) => ({ chunkId: id, sourceId: `s-${id}`, collectionId: 'k1', title, loc: { heading: 'Mục 3' }, text: 't', score: 1, via: 'lexical' as const, similarity: null, sourceKind: 'note' as const })

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan', kbDocsOnly: true })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  // Docs-only chỉ có hiệu lực khi bot có ít nhất một bộ còn hiệu lực.
  await db.insert(schema.kbCollection).values({ id: 'k0', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'Sổ tay', createdBy: 'u1' } as never)
  await db.insert(schema.botKbCollection).values({ botId: 'b1', collectionId: 'k0', orgId: 'o1', spaceId: 's1' } as never)
})
afterAll(async () => { await end(); await t?.drop() })

test('projector gắn thẻ citations và xoá số bịa trong tin bot', async () => {
  const p = new Projector(db, master, { cite: (runId: string, text: string) => book.finalize(runId, text) } as never)
  book.assign('r1', [hit('a', 'Đổi trả'), hit('b', 'Giao hàng')])
  await (p as unknown as { botText(s: string, r: string, t: string): Promise<void> }).botText(privateSession('b1'), 'r1', 'Đổi được [1]. Phí [5].')
  const msgs = await db.transaction((tx) => listMessages(tx, master, { threadId: 'th1' }))
  const last = msgs.at(-1)!
  expect(last.blocks[0]).toEqual({ type: 'text', text: 'Đổi được [1]. Phí.' })
  expect(last.blocks[1]).toMatchObject({ type: 'card', card: { kind: 'citations', items: [{ n: 1, title: 'Đổi trả' }] } })
  expect(last.blocks).toHaveLength(2)
})

test('projector: lượt không gọi kb_search thì chữ giữ nguyên, chỉ một khối chữ', async () => {
  const p = new Projector(db, master, { cite: (runId: string, text: string) => book.finalize(runId, text) } as never)
  await (p as unknown as { botText(s: string, r: string, t: string): Promise<void> }).botText(privateSession('b1'), 'r2', 'Chào anh [2].')
  const last = (await db.transaction((tx) => listMessages(tx, master, { threadId: 'th1' }))).at(-1)!
  expect(last.blocks).toEqual([{ type: 'text', text: 'Chào anh [2].' }])
})

test('projector: chữ dở khi bị chen ngang (steer.interrupted) cũng qua soát số và có thẻ', async () => {
  const p = new Projector(db, master, { cite: (runId: string, text: string) => book.finalize(runId, text) } as never)
  book.assign('r3', [hit('c', 'Bảo hành')])
  await p.handle({ type: 'steer.interrupted', botId: privateSession('b1'), runId: 'r3', partial: 'Bảo hành 12 tháng [1]. Bịa [4].' })
  const last = (await db.transaction((tx) => listMessages(tx, master, { threadId: 'th1' }))).at(-1)!
  expect(last.blocks[0]).toEqual({ type: 'text', text: 'Bảo hành 12 tháng [1]. Bịa.' })
  expect(last.blocks[1]).toMatchObject({ type: 'card', card: { kind: 'citations', items: [{ n: 1, title: 'Bảo hành' }] } })
})

test('bot docs-only: memory.* bị từ chối, không chạy tự nhớ sau lượt', async () => {
  const r = await handleMemoryCall({ db, master }, 'space:s1', { type: 'computer.call', callId: 'c1', botId: 'b1', tool: 'memory.recall_memory', args: {} } as never)
  expect(r).toMatchObject({ ok: false, text: `[DENIED] ${DOCS_ONLY_MEMORY}` })
  // memory.durable vẫn trả khối rỗng để bridge không kẹt.
  const d = await handleMemoryCall({ db, master }, 'space:s1', { type: 'computer.call', callId: 'c2', botId: 'b1', tool: 'memory.durable', args: {} } as never)
  expect(d.ok).toBe(true)
  await db.insert(schema.run).values({ id: 'run-u', orgId: 'o1', spaceId: 's1', botId: 'b1', threadId: 'th1', status: 'completed', trigger: 'user', userId: 'u1' } as never)
  expect(await eligible(db, 'run-u')).toEqual({ ok: false, why: 'bot chỉ trả lời theo tài liệu' })
})

test('cờ docs-only bật mà bot không còn bộ nào: không có hiệu lực (memory chạy, tự nhớ được xét tiếp)', async () => {
  await db.insert(schema.bot).values({ id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Mai', kbDocsOnly: true })
  expect(await botDocsOnly(db, 'b2')).toBe(false)
  expect(await botDocsOnly(db, 'b1')).toBe(true)
  const r = await handleMemoryCall({ db, master }, 'space:s1', { type: 'computer.call', callId: 'c3', botId: 'b2', tool: 'memory.recall_memory', args: {} } as never)
  expect(r.ok).toBe(true)
  await db.insert(schema.run).values({ id: 'run-v', orgId: 'o1', spaceId: 's1', botId: 'b2', threadId: 'th1', status: 'completed', trigger: 'user', userId: 'u1' } as never)
  expect(await eligible(db, 'run-v')).not.toEqual({ ok: false, why: 'bot chỉ trả lời theo tài liệu' })
})

test('guestReply: mặc định bỏ số, trả dòng nguồn cho nhân viên; bật hiện nguồn thì giữ số và thêm dòng Nguồn', () => {
  const items = [{ n: 1, sourceId: 's', chunkId: 'c', collectionId: 'k', title: 'Đổi trả', loc: { heading: 'Mục 3' } }]
  expect(guestReply('Được đổi [1].', items, false)).toEqual({ text: 'Được đổi.', sources: 'Nguồn bot dùng: [1] Đổi trả, Mục 3' })
  expect(guestReply('Được đổi [1].', items, true)).toEqual({ text: 'Được đổi [1].\n\nNguồn: [1] Đổi trả, Mục 3' })
  expect(guestReply('Chào anh.', [], false)).toEqual({ text: 'Chào anh.' })
})

test('showSources: chỉ true khi mọi bộ được trích đều bật hiện nguồn cho khách', async () => {
  await db.insert(schema.kbCollection).values([
    { id: 'kA', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'A', showSourcesToGuests: true, createdBy: 'u1' },
    { id: 'kB', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'B', showSourcesToGuests: false, createdBy: 'u1' },
  ] as never)
  expect(await showSources(db, ['kA'])).toBe(true)
  expect(await showSources(db, ['kA', 'kB'])).toBe(false)
  expect(await showSources(db, ['kA', 'kX'])).toBe(false)
  expect(await showSources(db, [])).toBe(false)
})

test('bridge docs-only ẩn tool memory và web', () => {
  for (const tl of MEMORY_TOOLS as Array<{ name: string }>) expect(DOCS_ONLY_HIDDEN.has(tl.name)).toBe(true)
  expect(DOCS_ONLY_HIDDEN.has('web_search')).toBe(true)
  expect(DOCS_ONLY_HIDDEN.has('web_fetch')).toBe(true)
  expect(DOCS_ONLY_HIDDEN.has('kb_search')).toBe(false)
})

test('supervisor: tra Kho lỗi vẫn gửi cờ docs-only theo DB (đóng an toàn); phiên khách không có cờ', async () => {
  const sup = new Supervisor({ db, master, dataDir: '', gatewayUrl: '', idleMs: 60_000, turnTimeoutMs: 60_000, hub: { send: () => true } as never, projector: {} as never,
    kbFor: async () => { throw new Error('hỏng') } })
  const kbField = (k: string) => (sup as unknown as { kbField(k: string): Promise<Record<string, unknown>> }).kbField(k)
  expect(await kbField(privateSession('b1'))).toEqual({ kbDocsOnly: true })
  expect(await kbField(guestSession('b1', 'th1'))).toEqual({})
})
