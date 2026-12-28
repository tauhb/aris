// GĐ 3 đợt 4: xoá cuộc trò chuyện mật bằng runtime thật. Sau khi xoá không còn chữ của cuộc đó ở đâu trong dataDir (kể cả chỉ mục tìm lịch sử) và trong DB.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { appendMessage, schema } from '@aris/db'
import { personSession } from '../src/session-key.ts'
import { said, startGroupHarness } from './helpers/group-harness.ts'

const MARK = 'zzdaumat7781qq'
const key = personSession('b1', 'tm')
let h: Awaited<ReturnType<typeof startGroupHarness>>
beforeAll(async () => {
  h = await startGroupHarness({ sweepMs: 3_600_000 })
  await h.db.insert(schema.thread).values({ id: 'tm', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'sealed' })
}, 120_000)
afterAll(async () => { await h?.close() })

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
/** Tệp phiên của dsh là nhiều khung zstd nối nhau: giải từng khung, nối lại. */
function unzstd(buf: Buffer): Buffer {
  const at: number[] = []
  for (let i = buf.indexOf(ZSTD_MAGIC); i >= 0; i = buf.indexOf(ZSTD_MAGIC, i + 4)) at.push(i)
  return Buffer.concat(at.map((i, n) => zstdDecompressSync(buf.subarray(i, at[n + 1] ?? buf.length))))
}

/** Mọi tệp dưới `dir` có chữ đánh dấu; tệp nén zstd của dsh được giải nén (từng khung) trước khi tìm. */
function filesWithMark(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    let st
    try { st = statSync(p) } catch { continue }
    if (st.isDirectory()) { out.push(...filesWithMark(p)); continue }
    if (!st.isFile()) continue
    let buf: Buffer = readFileSync(p)
    if (name.endsWith('.zstd')) buf = unzstd(buf)
    if (buf.toString('latin1').toLowerCase().includes(MARK)) out.push(p)
  }
  return out
}
/** Bảng nào còn dòng chứa chữ đánh dấu (chữ thô), và số dòng còn trỏ tới cuộc đã xoá. */
async function tablesWith(needle: string): Promise<string[]> {
  const rows = async (q: ReturnType<typeof sql>) => ((await h.db.execute(q)) as unknown as { rows: Array<Record<string, unknown>> }).rows
  const out: string[] = []
  for (const t of await rows(sql`select table_name as t from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`)) {
    const name = String(t.t)
    const [r] = await rows(sql`select count(*)::int as n from ${sql.identifier(name)} x where strpos(lower(x::text), ${needle}) > 0`)
    if (Number(r!.n)) out.push(name)
  }
  return out
}

test('chat mật, bot khác dựng chỉ mục tìm lịch sử, xoá: không còn gì trong dataDir và DB', async () => {
  h.mock.script({ when: said(`nhớ ${MARK}`), reply: { text: `Đã nghe ${MARK}.` } })
  h.mock.script({ when: said('tìm lại'), reply: { toolCall: { name: 'search_history', args: { query: 'chào' } } } })
  h.mock.script({ when: (r) => r.lastRole === 'tool', reply: { text: 'Xong.' } })
  await h.db.insert(schema.run).values({ id: 'r-mat', orgId: 'o1', spaceId: 's1', threadId: 'tm', botId: 'b1', userId: 'u1' })
  await h.db.transaction((tx) => appendMessage(tx, h.master, { threadId: 'tm', role: 'user', runId: 'r-mat', authorId: 'u1', blocks: [{ type: 'text', text: `nhớ ${MARK}` }] }))
  await h.rt.supervisor.prompt({ botId: key, runId: 'r-mat', text: `nhớ ${MARK}`, mode: 'followup' })
  await h.done('r-mat')
  // Phiên còn mở chỉ nằm ở bảng tạm trong bộ nhớ: đóng nó để lần tìm của bot khác ghi chữ xuống tệp chỉ mục (như sau khi runner mở lại).
  expect(await h.rt.supervisor.closeSession(key)).toBe(true)
  await h.done(await h.priv('b2', 'tìm lại'))
  const index = join(h.dataDir, 'runners', 's1', 'dsh-home', 'session-query.sqlite')
  // Đối chứng: chỉ mục đã dựng và đang giữ chữ của phiên mật; phiên mật có tệp trên đĩa.
  expect(existsSync(index)).toBe(true)
  const before = filesWithMark(h.dataDir)
  expect(before.some((p) => p.includes('session-query.sqlite'))).toBe(true)
  expect(before.some((p) => p.includes('~002Btm~'))).toBe(true)

  expect(await h.rt.sealedPurge('tm')).toBe('deleted')

  expect(filesWithMark(h.dataDir)).toEqual([])
  expect(await tablesWith(MARK)).toEqual([])
  expect(await h.db.select().from(schema.thread).where(eq(schema.thread.id, 'tm'))).toEqual([])
  expect(await h.db.select().from(schema.run).where(eq(schema.run.id, 'r-mat'))).toEqual([])
  // Phiên của bot khác còn nguyên, lần tìm sau dựng lại chỉ mục.
  await h.done(await h.priv('b2', 'tìm lại'))
  expect(existsSync(index)).toBe(true)
  expect(filesWithMark(h.dataDir)).toEqual([])
}, 180_000)

test('runner còn bận lúc xoá: bảo đối chiếu chỉ mục ngay, xoá hẳn tệp khi runner rảnh', async () => {
  await h.db.insert(schema.thread).values({ id: 'tm2', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'sealed' })
  const key2 = personSession('b1', 'tm2')
  h.mock.script({ when: said(`giữ ${MARK}`), reply: { text: `Đã nghe ${MARK}.` } })
  h.mock.script({ when: said('làm lâu'), delayMs: 4000, reply: { text: 'Lâu xong.' } })
  await h.db.insert(schema.run).values({ id: 'r-mat2', orgId: 'o1', spaceId: 's1', threadId: 'tm2', botId: 'b1', userId: 'u1' })
  await h.db.transaction((tx) => appendMessage(tx, h.master, { threadId: 'tm2', role: 'user', runId: 'r-mat2', authorId: 'u1', blocks: [{ type: 'text', text: `giữ ${MARK}` }] }))
  await h.rt.supervisor.prompt({ botId: key2, runId: 'r-mat2', text: `giữ ${MARK}`, mode: 'followup' })
  await h.done('r-mat2')
  expect(await h.rt.supervisor.closeSession(key2)).toBe(true)
  await h.done(await h.priv('b2', 'tìm lại'))
  const long = await h.priv('b2', 'làm lâu')
  await h.until(async () => (await h.statusOf(long)) === 'running')
  const hub = h.captureHub('history.reconcile')
  expect(await h.rt.sealedPurge('tm2')).toBe('deleted')
  expect(hub.sent()).toHaveLength(1)
  hub.restore()
  await h.done(long)
  // Vòng quét của supervisor: runner đã rảnh thì tắt và xoá tệp chỉ mục.
  await h.until(async () => { await h.rt.supervisor.sweep(); return filesWithMark(h.dataDir).length === 0 })
}, 180_000)

test('lượt không còn dòng (cuộc đã xoá) thì không gửi xuống runner', async () => {
  const sup = h.rt.supervisor as unknown as { runCancelled(runId: string, session?: string): Promise<boolean> }
  expect(await sup.runCancelled('r-khong-co', personSession('b1', 'x'))).toBe(true)
  expect(await sup.runCancelled('r-khong-co')).toBe(false)
})

test('bridge còn có thể có việc (freeAfter xa): không tắt runner để xoá chỉ mục, giữ dấu cho lần sau', async () => {
  await h.done(await h.priv('b2', 'tìm lại'))
  const live = (h.rt.supervisor as unknown as { live: Map<string, { freeAfter: number }> }).live.get('space:s1')!
  live.freeAfter = Date.now() + 30_000
  h.rt.supervisor.markSearchIndex('s1')
  await h.rt.supervisor.forgetSearchIndex('s1')
  expect((h.rt.supervisor as unknown as { live: Map<string, unknown> }).live.has('space:s1')).toBe(true)
  live.freeAfter = 0
  await h.until(async () => { await h.rt.supervisor.forgetSearchIndex('s1'); return !existsSync(join(h.dataDir, 'stale-search-index', 's1')) })
})

test('xoá hẳn bot: chữ của cuộc mật cũng không còn trong chỉ mục tìm lịch sử', async () => {
  await h.db.insert(schema.thread).values({ id: 'tm3', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'sealed' })
  const key3 = personSession('b1', 'tm3')
  h.mock.script({ when: said(`cất ${MARK}`), reply: { text: `Đã nghe ${MARK}.` } })
  await h.db.insert(schema.run).values({ id: 'r-mat3', orgId: 'o1', spaceId: 's1', threadId: 'tm3', botId: 'b1', userId: 'u1' })
  await h.rt.supervisor.prompt({ botId: key3, runId: 'r-mat3', text: `cất ${MARK}`, mode: 'followup' })
  await h.done('r-mat3')
  expect(await h.rt.supervisor.closeSession(key3)).toBe(true)
  await h.done(await h.priv('b2', 'tìm lại'))
  expect(filesWithMark(h.dataDir).some((p) => p.includes('session-query.sqlite'))).toBe(true)
  expect((await h.rt.purgeBot('b1')).removed).toBeGreaterThan(0)
  await h.until(async () => { await h.rt.supervisor.sweep(); return filesWithMark(h.dataDir).length === 0 })
}, 180_000)
