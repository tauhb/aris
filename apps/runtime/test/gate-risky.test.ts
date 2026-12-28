// GĐ 3 đợt 1 ở cửa duyệt thật (DB): secret_request luôn hỏi, lệnh tải mạng làm nhiễm lượt, mức "Chỉ việc rủi ro", bảng có kích hoạt.
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, createRows, createTable, newWrappedSpaceKey, runMigrations, schema, type Db, type Mode } from '@aris/db'
import { Gate } from '../src/approvals/gate.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, tableId = ''
const posted: Array<Record<string, any>> = []
const projector = { postCard: async (_b: string, _r: string | undefined, c: Record<string, unknown>) => { posted.push(c); return `m${posted.length}` }, updateCard: async () => {} }
let seq = 0
const newRun = async () => { const id = `r${++seq}`; await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' }); return id }
const gateOf = () => new Gate({ db, master, projector, timeoutMs: 5_000 })
const check = (gate: Gate, runId: string, tool: string, args: unknown) => gate.check({ botId: 'b1', runId, toolCallId: `c${++seq}`, tool, args })
const setMode = (mode: Mode) => db.update(schema.bot).set({ approvalMode: mode }).where(eq(schema.bot.id, 'b1'))
const taintOfRun = async (id: string) => (await db.select({ s: schema.run.taintSource }).from(schema.run).where(eq(schema.run.id, id)))[0]!.s
/** Chờ thẻ mới, trả lời, lấy cả thẻ lẫn kết quả. */
async function carded(gate: Gate, p: Promise<unknown>, from: number, decision: 'once' | 'deny' = 'deny') {
  await vi.waitFor(() => expect(posted.length).toBeGreaterThan(from))
  const card = posted[from]!
  await gate.answer({ cardId: String(card.id), userId: 'u1', decision })
  return { card, result: await p }
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'lan@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Nhóm', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Tín', approvalMode: 'risky' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  tableId = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Đơn hàng', actor: 'user:u1' }))).id
})
afterAll(async () => { await end?.(); await t?.drop() })

test.each(['ask', 'risky', 'auto', 'never'] as const)('secret_request ở mức %s luôn có thẻ không "Luôn cho phép", dù có luật Cho phép', async (mode) => {
  await setMode(mode)
  await db.insert(schema.approvalRule).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', effect: 'allow', tool: 'secret_request', createdBy: 'u1' })
  const gate = gateOf(), run = await newRun(), from = posted.length
  const { card } = await carded(gate, check(gate, run, 'secret_request', { url: 'https://a.vn' }), from)
  expect(card.tool).toBe('secret_request')
  expect(card.noAlways).toBe(true)
  await db.delete(schema.approvalRule)
})

test('curl tải về chạy không thẻ, lượt nhiễm "web", ghi tệp ngay sau đó hỏi', async () => {
  await setMode('risky')
  const gate = gateOf(), run = await newRun()
  expect(await check(gate, run, 'shell', { command: 'ls' })).toEqual({ verdict: 'allow' })
  expect(await taintOfRun(run)).toBeNull()
  expect(await check(gate, run, 'shell', { command: 'git clone https://a.vn/x' })).toEqual({ verdict: 'allow', taint: 'web' })
  expect(await taintOfRun(run)).toBe('web')
  const from = posted.length
  await carded(gate, check(gate, run, 'write_file', { path: 'a', content: 'x' }), from)
})

test('lệnh đọc thư mục Downloads làm nhiễm "tệp tải về", kể cả qua cwd', async () => {
  await setMode('never')
  const gate = gateOf()
  for (const args of [{ command: 'cat ~/Downloads/a' }, { command: 'cat a', cwd: '~/Downloads' }, { command: 'cat Downloads/a' }]) {
    const run = await newRun()
    expect(await check(gate, run, 'shell', args)).toEqual({ verdict: 'allow', taint: 'tệp tải về' })
  }
})

test('lệnh bị từ chối trên thẻ thì không nhiễm', async () => {
  await setMode('ask')
  const gate = gateOf(), run = await newRun(), from = posted.length
  await carded(gate, check(gate, run, 'shell', { command: 'curl https://a.vn' }), from)
  expect(await taintOfRun(run)).toBeNull()
})

test('add_rows ở "Chỉ việc rủi ro": bảng không kích hoạt thì chạy, có routine nghe dòng thì hỏi', async () => {
  await setMode('risky')
  const gate = gateOf()
  const args = { table: 'Đơn hàng', rows: [{ values: {} }] }
  expect(await check(gate, await newRun(), 'add_rows', args)).toEqual({ verdict: 'allow' })
  await db.insert(schema.routine).values({ id: 'ro1', orgId: 'o1', spaceId: 's1', botId: 'b1', createdBy: 'u1', name: 'Nghe dòng', instruction: 'x', trigger: { kind: 'table_row', tableId }, enabled: true, timezone: 'Asia/Ho_Chi_Minh' } as never)
  const from = posted.length
  await carded(gate, check(gate, await newRun(), 'add_rows', args), from)
  await db.update(schema.routine).set({ enabled: false }).where(eq(schema.routine.id, 'ro1'))
  expect(await check(gate, await newRun(), 'add_rows', args)).toEqual({ verdict: 'allow' })
})

test('publish_app lên trang đang công khai luôn có thẻ: lượt sạch ở mức risky, lượt nhiễm ở mọi mức; trang riêng thì không', async () => {
  const page = { orgId: 'o1', spaceId: 's1', botId: 'b1', title: 'T' }
  await db.insert(schema.appPage).values([{ ...page, slug: 'cong-khai', publicKey: 'k1' }, { ...page, slug: 'rieng' }])
  await setMode('risky')
  const gate = gateOf()
  expect(await check(gate, await newRun(), 'publish_app', { slug: 'rieng', title: 'T', html: 'x' })).toEqual({ verdict: 'allow' })
  let from = posted.length
  const clean = await carded(gate, check(gate, await newRun(), 'publish_app', { slug: 'cong-khai', title: 'T', html: 'x' }), from)
  expect(clean.card.reason).toBe('Trang đang có link công khai: ai có link thấy ngay bản mới')
  for (const mode of ['ask', 'risky', 'auto', 'never'] as const) {
    await setMode(mode)
    const run = await newRun()
    await gate.taint({ botId: 'b1', runId: run, source: 'web' })
    from = posted.length
    await carded(gate, check(gate, run, 'publish_app', { slug: 'cong-khai', title: 'T', html: 'x' }), from)
  }
})

test.each(['cd ~/Downloads && cat a', 'ls ~/Downloads', 'cat "$HOME/Downloads"/a'])('%s: lượt nhiễm "tệp tải về"', async (command) => {
  await setMode('never')
  const run = await newRun()
  expect(await check(gateOf(), run, 'shell', { command })).toMatchObject({ verdict: 'allow', taint: 'tệp tải về' })
})

test('tool ghi issue ở "Chỉ việc rủi ro": bảng không kích hoạt thì chạy, có routine nghe dòng thì hỏi, không tra được bảng thì hỏi', async () => {
  const id = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Issues', template: 'issues', actor: 'user:u1' }))).id
  const map = (await db.select().from(schema.dataTable).where(eq(schema.dataTable.id, id)))[0]!.templateMap!
  const issueId = (await db.transaction((tx) => createRows(tx, { tableId: id, actor: 'user:u1', rows: [{ [map.columns.title]: 'x' }] })))[0]!
  await setMode('risky')
  const gate = gateOf()
  const calls: Array<[string, unknown]> = [['create_issue', { title: 'x' }], ['update_issue', { issue_id: issueId, status: 'done' }], ['claim_issue', { issue_id: issueId }]]
  for (const [tool, args] of calls) expect(await check(gate, await newRun(), tool, args), tool).toEqual({ verdict: 'allow' })
  await db.insert(schema.routine).values({ id: 'ro-issue', orgId: 'o1', spaceId: 's1', botId: 'b1', createdBy: 'u1', name: 'Nghe issue', instruction: 'x', trigger: { kind: 'table_row', tableId: id }, enabled: true, timezone: 'Asia/Ho_Chi_Minh' } as never)
  for (const [tool, args] of [...calls, ['update_issue', { issue_id: 'khong-co' }] as [string, unknown]]) {
    const from = posted.length
    await carded(gate, check(gate, await newRun(), tool, args), from)
  }
})
