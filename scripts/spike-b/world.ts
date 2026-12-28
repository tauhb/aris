// THROWAWAY: mã đo của Spike B. DB tạm, bot mẫu, Gate thật và "người duyệt" tự động.
import { randomBytes } from 'node:crypto'
import { MEMORY_TOOLS, KB_TOOLS } from '../../apps/runtime/bridge/index.js'
import { Gate } from '../../apps/runtime/src/approvals/gate.ts'
import { CitationBook } from '../../apps/runtime/src/kb/citations.ts'
import { KbCalls } from '../../apps/runtime/src/kb/calls.ts'
import { KbIngest } from '../../apps/runtime/src/kb/ingest.ts'
import { handleMemoryCall } from '../../apps/runtime/src/memory.ts'
import { privateSession } from '../../apps/runtime/src/session-key.ts'
import { addNoteSource, createCollection, createDb, newWrappedSpaceKey, putSecret, runMigrations, schema, seal, setBotCollections, withTenant } from '../../packages/db/src/index.ts'
import { createTestDatabase, startFakeEmbeddings } from '../../packages/testkit/src/index.ts'
import { startArisMcp, type ToolSpec } from './mcp-server.ts'

const EXPOSED = ['recall_memory', 'save_shared_memory', 'kb_search']
export const CONNECTOR_SECRET = `spike-secret-${randomBytes(8).toString('hex')}`
export type Decision = { answer: 'once' | 'deny'; delayMs: number }
export interface GateLog { tool: string; gateMs: number; cardAt: number | null; answeredAt: number | null; verdict: string; savedBeforeAnswer: boolean | null }

export async function createWorld() {
  const master = randomBytes(32)
  const t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const sys = createDb(t.ownerUrl), app = createDb(t.appUrl), db = sys.db
  const u1 = { userId: 'u1', orgId: 'o1' }
  await db.insert(schema.user).values({ id: 'u1', name: 'Tầu', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan', approvalMode: 'ask' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  await db.transaction((tx) => putSecret(tx, master, { spaceId: 's1', name: 'crm/token', value: CONNECTOR_SECRET, createdBy: 'u1' }))
  // Embedding giả (túi từ) như test của Kho: câu hỏi tự nhiên vẫn tìm ra đoạn.
  const emb = await startFakeEmbeddings()
  await db.insert(schema.modelCredential).values({ id: 'cred1', orgId: 'o1', ownerId: 'u1', label: 'Emb', baseUrl: emb.url, apiKey: seal(master, 'k', 'model_credential:cred1'), authKind: 'api_key', models: [], embeddingModel: 'emb-1' } as never)
  await db.insert(schema.orgPolicy).values({ orgId: 'o1', kbEmbedding: 'cred1/emb-1' })
  const col = (await withTenant(app.db, u1, (tx) => createCollection(tx, { orgId: 'o1', spaceId: 's1', name: 'Nội quy', createdBy: 'u1' }))).id
  for (const [title, body] of [
    ['Lương thưởng', 'Lương trả ngày 5 hằng tháng. Thưởng Tết bằng một tháng lương.'],
    ['Đổi trả hàng', 'Khách được đổi trả trong 7 ngày kể từ ngày nhận hàng.'],
    ['Công tác phí', 'Công tác phí tối đa mỗi ngày là 850.000 đồng.'],
    ['Bảo hành máy lọc nước', 'Thời hạn bảo hành máy lọc nước là 18 tháng.'],
  ]) await withTenant(app.db, u1, (tx) => addNoteSource(tx, master, { collectionId: col, title: title!, body: body!, addedBy: 'u1' }))
  const ingest = new KbIngest({ db, master, fetch, fetchPage: async () => { throw new Error('unused') } })
  for (let i = 0; i < 4; i++) await ingest.tick()
  await withTenant(app.db, u1, (tx) => setBotCollections(tx, { botId: 'b1', collectionIds: [col] }))

  const session = privateSession('b1')
  let seq = 0, runId = '', decision: Decision = { answer: 'once', delayMs: 0 }
  const memory = (tool: string, args: Record<string, unknown>) => handleMemoryCall({ db, master }, 'space:s1', { type: 'computer.call', callId: `m${++seq}`, botId: 'b1', session, tool: `memory.${tool}` as never, args })
  await memory('remember', { text: 'Anh Tầu thích báo cáo dạng bảng, gửi lúc 8 giờ sáng' })
  await memory('save_shared_memory', { text: 'Kho hàng nghỉ chiều thứ Bảy' })
  const kb = new KbCalls({ db, master, book: new CitationBook(), fetch, taint: async () => {} })
  const sharedText = async () => (await memory('recall_memory', { scope: 'shared' })).text

  const log: GateLog[] = []
  let current: GateLog | null = null
  const gate: Gate = new Gate({ db, master, projector: {
    postCard: async (_s: unknown, _r: unknown, card: Record<string, unknown>) => {
      const mine = current!; mine.cardAt = Date.now()
      const before = await sharedText(), d = decision
      setTimeout(async () => {
        mine.savedBeforeAnswer = (await sharedText()) !== before
        mine.answeredAt = Date.now()
        await gate.answer({ cardId: String(card.id), userId: 'u1', decision: d.answer })
      }, d.delayMs)
      return `card-${++seq}`
    },
    updateCard: async () => {},
  } as never })

  const token = randomBytes(24).toString('base64url')
  const tools = ([...MEMORY_TOOLS, ...KB_TOOLS] as ToolSpec[]).filter((x) => EXPOSED.includes(x.name))
  const mcp = await startArisMcp({ token, tools, run: async (name, args, toolCallId) => {
    const g: GateLog = { tool: name, gateMs: 0, cardAt: null, answeredAt: null, verdict: '', savedBeforeAnswer: null }
    log.push(g); current = g
    const t0 = Date.now()
    const v = await gate.check({ botId: 'b1', session, runId, toolCallId: `${runId}:${toolCallId}`, tool: name, args })
    g.verdict = v.verdict; g.gateMs = Date.now() - t0 - (g.cardAt && g.answeredAt ? g.answeredAt - g.cardAt : 0)
    if (v.verdict !== 'allow') return { ok: false, text: v.verdict === 'deny' ? v.reason : 'Đang chờ duyệt' }
    const r = name === 'kb_search'
      ? await kb.handleCall('space:s1', { type: 'computer.call', callId: `k${++seq}`, botId: 'b1', session, runId, tool: 'kb.search' as never, args })
      : await memory(name, args)
    return { ok: r.ok, text: r.text }
  } })
  return {
    token, mcp, log, sharedText,
    async startRun(id: string, d: Decision) {
      await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
      runId = id; decision = d
    },
    async close() { mcp.close(); await emb.close(); await sys.pool.end(); await app.pool.end(); await t.drop() },
  }
}
