// NC19 Task 10: bước "Chờ duyệt".
import { randomBytes, randomUUID } from 'node:crypto'
import { asc, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { approvalOfStep, createDb, decideApproval, dropApprover, emptyApprovalSteps, newWrappedSpaceKey, notifyIn, runMigrations, schema, stepRunsOf, type Db } from '@aris/db'
import type { Graph } from '@aris/contracts/workflows'
import { WorkflowEngine } from '../src/workflows/engine.ts'
import { WorkflowSweeper } from '../src/workflows/sweeper.ts'
import type { StepServices } from '../src/workflows/types.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const svc = { notify: notifyIn, publicUrl: 'https://aris.test', linkSecret: randomBytes(32) } as unknown as StepServices
let engine: WorkflowEngine

const S = (id: string, kind: string, name: string, config: unknown) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
const edge = (from: string, port: string, to: string) => ({ from, port, to })
const TRIG = 's_trig0001', APR = 's_apr00001'
const sw = (id: string) => S(id, 'logic.switch', id, { value: 'x', cases: [{ key: 'a', equals: 'x' }] })
const DEFAULT = [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }]
const graph = (cfg: Record<string, unknown> = {}, ports = ['approve', 'reject']) => ({
  steps: [S(TRIG, 'trigger.manual', 'Kích hoạt', { fields: [] }), S(APR, 'wait.approval', 'Duyệt giá', { approvers: ['u2', 'u3'], proposal: 'Giảm giá 10% cho khách An Phát', ...cfg }),
    ...ports.map((p) => sw(`s_${p}`.padEnd(10, '0')))],
  edges: [edge(TRIG, 'next', APR), ...ports.map((p) => edge(APR, p, `s_${p}`.padEnd(10, '0')))],
}) as Graph
const sid = (p: string) => `s_${p}`.padEnd(10, '0')

let n = 0
async function mk(g: Graph) {
  const id = `w${++n}-${randomUUID().slice(0, 6)}`
  await db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId: 's1', name: 'Giảm giá', draft: g, createdBy: 'u1', status: 'on', runAs: 'u2' })
  await db.insert(schema.workflowVersion).values({ id: `v-${id}`, orgId: 'o1', spaceId: 's1', workflowId: id, version: 1, graph: g, publishedBy: 'u1' })
  await db.update(schema.workflow).set({ currentVersionId: `v-${id}` }).where(eq(schema.workflow.id, id))
  return id
}
async function go(g: Graph, mode: 'real' | 'test' = 'real') {
  const r = await engine.start({ workflowId: await mk(g), mode, trigger: 'manual', input: {}, tainted: false, runAs: 'u2' })
  return r.runId
}
async function view(runId: string) {
  const [run] = await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, runId))
  const steps = await db.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.runId, runId)).orderBy(asc(schema.workflowStepRun.seq))
  const apr = steps.find((s) => s.stepId === APR)!
  const out = (await db.transaction(async (tx) => (await stepRunsOf(tx, master, run!)).find((x) => x.stepId === APR)!.outputData)) as Record<string, unknown> | null
  return { run: run!, apr, out, ran: steps.map((s) => s.stepId) }
}
const card = (stepRunId: string) => db.transaction((tx) => approvalOfStep(tx, master, stepRunId))
const notices = (stepRunId: string) => db.select().from(schema.notification).where(eq(schema.notification.dedupeKey, `workflow-approval:${stepRunId}`))
const past = (stepRunId: string) => db.update(schema.workflowStepRun).set({ dueAt: new Date(Date.now() - 1000) }).where(eq(schema.workflowStepRun.id, stepRunId))

beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values(['u1', 'u2', 'u3', 'u4'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.spaceMember).values(['u1', 'u2', 'u3'].map((u) => ({ spaceId: 's1', userId: u, orgId: 'o1', role: u === 'u1' ? 'owner' as const : 'member' as const })))
  engine = new WorkflowEngine({ db, master, svc })
})
afterAll(async () => { vi.restoreAllMocks(); await end?.(); await t?.drop() })

test('tạo thẻ và báo hai người duyệt; bước chờ approval tới hạn now + hours', async () => {
  vi.mocked(console.error).mockClear()
  const r = await view(await go(graph({ hours: 2 })))
  expect(console.error).not.toHaveBeenCalled()
  expect(r.apr).toMatchObject({ status: 'waiting', waitReason: 'approval' })
  expect(r.run.status).toBe('waiting')
  const a = await card(r.apr.id)
  expect(a).toMatchObject({ approvers: ['u2', 'u3'], proposalText: 'Giảm giá 10% cho khách An Phát', decision: null, closedReason: null })
  expect(a!.choices).toEqual(DEFAULT)
  expect(Math.abs(a!.expiresAt.getTime() - (Date.now() + 2 * 3_600_000))).toBeLessThan(60_000)
  expect(r.apr.dueAt!.getTime()).toBe(a!.expiresAt.getTime())
  const ns = await notices(r.apr.id)
  expect(ns).toHaveLength(2)
  expect(ns.map((x) => x.userId).sort()).toEqual(['u2', 'u3'])
  // R28: body không chứa đề xuất (nội dung có thể nhạy cảm), chỉ nêu tên bước.
  expect(ns[0]).toMatchObject({ type: 'workflow.approval', title: 'Workflow "Giảm giá" chờ anh/chị duyệt', link: '/app/waiting', body: 'Bước "Duyệt giá" đang chờ quyết định' })
  expect(ns.every((x) => !x.body.includes('An Phát'))).toBe(true)
})

test('một người đã rời space → thẻ chỉ còn 1 người duyệt', async () => {
  const r = await view(await go(graph({ approvers: ['u2', 'u4'] })))
  expect((await card(r.apr.id))!.approvers).toEqual(['u2'])
  expect((await notices(r.apr.id)).map((x) => x.userId)).toEqual(['u2'])
})

test('rời hết → NO_APPROVER_LEFT, không tạo thẻ', async () => {
  const r = await view(await go(graph({ approvers: ['u4'] })))
  expect(r.apr).toMatchObject({ status: 'failed', errorCode: 'NO_APPROVER_LEFT' })
  expect(await card(r.apr.id)).toBeNull()
})

const decide = async (stepRunId: string, userId: string, choice: string, proposal: string | null) => {
  const a = await card(stepRunId)
  return db.transaction((tx) => decideApproval(tx, master, { id: a!.id, userId, choice, proposal, now: new Date() }))
}

test('wake approval tu_choi (sau decideApproval thật) → cổng tu_choi, đề xuất sửa lấy từ thẻ, thông báo được dọn', async () => {
  const r0 = await view(await go(graph()))
  expect(await decide(r0.apr.id, 'u2', 'reject', 'Giảm 5% thôi')).not.toBeNull()
  await engine.wake(r0.apr.id, { kind: 'approval', choice: 'reject', proposal: 'KHÔNG DÙNG', by: 'ai-do' })
  const r = await view(r0.run.id)
  expect(r.ran).toContain(sid('reject')); expect(r.ran).not.toContain(sid('approve'))
  expect(r.out).toEqual({ choice: 'reject', proposal: 'Giảm 5% thôi', by: 'u2', expired: false })
  expect((await notices(r0.apr.id)).every((x) => x.resolvedAt)).toBe(true)
})

test('approval với lựa chọn lạ (không có trong thẻ) → không đi cổng lạ, vẫn chờ', async () => {
  const r0 = await view(await go(graph()))
  await engine.wake(r0.apr.id, { kind: 'approval', choice: 'la_hoac', proposal: 'x', by: 'u2' })
  const r = await view(r0.run.id)
  expect(r.apr.status).toBe('waiting'); expect(r.run.status).toBe('waiting')
  expect(r.ran).toEqual([TRIG, APR])
})

test('M2: wake approval khi thẻ chưa có decision → giữ chờ (API luôn ghi quyết định trước khi wake)', async () => {
  const r0 = await view(await go(graph()))
  await engine.wake(r0.apr.id, { kind: 'approval', choice: 'approve', proposal: 'x', by: 'u2' })
  expect((await view(r0.run.id)).apr.status).toBe('waiting')
})

test('approval tới khi thẻ đã đóng (hết hạn/huỷ) → bị bỏ, vẫn chờ', async () => {
  const r0 = await view(await go(graph()))
  await db.update(schema.workflowApproval).set({ closedReason: 'cancelled' }).where(eq(schema.workflowApproval.stepRunId, r0.apr.id))
  await engine.wake(r0.apr.id, { kind: 'approval', choice: 'approve', proposal: 'x', by: 'u2' })
  expect((await view(r0.run.id)).apr.status).toBe('waiting')
})

test('hết hạn → cổng tu_choi, expired true, by null, đề xuất gốc; thẻ đóng expired; thông báo dọn', async () => {
  const r0 = await view(await go(graph()))
  await past(r0.apr.id)
  await engine.wake(r0.apr.id, { kind: 'due' })
  const r = await view(r0.run.id)
  expect(r.ran).toContain(sid('reject'))
  expect(r.out).toEqual({ choice: 'reject', proposal: 'Giảm giá 10% cho khách An Phát', by: null, expired: true })
  expect((await card(r0.apr.id))!.closedReason).toBe('expired')
  expect((await notices(r0.apr.id)).every((x) => x.resolvedAt)).toBe(true)
})

test('lựa chọn tuỳ đặt [a, b] hết hạn → b (lựa chọn cuối)', async () => {
  const g = graph({ choices: [{ key: 'a', name: 'A' }, { key: 'b', name: 'B' }] }, ['a', 'b'])
  const r0 = await view(await go(g))
  await past(r0.apr.id)
  await engine.wake(r0.apr.id, { kind: 'due' })
  const r = await view(r0.run.id)
  expect(r.ran).toContain(sid('b')); expect(r.out).toMatchObject({ choice: 'b', expired: true })
})

test('due khi thẻ vừa được người quyết (wake approval chưa tới) → theo quyết định, không ghi đè hết hạn', async () => {
  const r0 = await view(await go(graph()))
  await decide(r0.apr.id, 'u3', 'approve', 'Sửa lại 8%')
  await past(r0.apr.id)
  await engine.wake(r0.apr.id, { kind: 'due' })
  const r = await view(r0.run.id)
  expect(r.ran).toContain(sid('approve')); expect(r.ran).not.toContain(sid('reject'))
  expect(r.out).toEqual({ choice: 'approve', proposal: 'Sửa lại 8%', by: 'u3', expired: false })
  expect((await card(r0.apr.id))).toMatchObject({ decision: 'approve', closedReason: null })
})

test('I1: đua thật: decideApproval giữ giao dịch mở, due chạy song song, commit → theo quyết định, by đúng người', async () => {
  const r0 = await view(await go(graph()))
  const a = await card(r0.apr.id)
  await past(r0.apr.id)
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  let decided!: () => void
  const inTx = new Promise<void>((r) => { decided = r })
  const deciding = db.transaction(async (tx) => {
    const ok = await decideApproval(tx, master, { id: a!.id, userId: 'u3', choice: 'approve', proposal: 'Sửa 7%', now: new Date() })
    decided(); await gate
    return ok
  })
  await inTx
  const waking = engine.wake(r0.apr.id, { kind: 'due' })
  await new Promise((r) => setTimeout(r, 300)) // để due chạm khoá dòng thẻ
  release()
  expect(await deciding).not.toBeNull()
  await waking
  const r = await view(r0.run.id)
  expect(r.ran).toContain(sid('approve')); expect(r.ran).not.toContain(sid('reject'))
  expect(r.out).toEqual({ choice: 'approve', proposal: 'Sửa 7%', by: 'u3', expired: false })
  expect(await card(r0.apr.id)).toMatchObject({ decision: 'approve', closedReason: null })
})

test('I1: đóng thắng → decideApproval sau đó trả null', async () => {
  const r0 = await view(await go(graph()))
  await past(r0.apr.id)
  await engine.wake(r0.apr.id, { kind: 'due' })
  expect(await decide(r0.apr.id, 'u3', 'approve', null)).toBeNull()
  expect((await card(r0.apr.id))).toMatchObject({ decision: null, closedReason: 'expired' })
})

test('skip (chạy thử) → lựa chọn đầu tiên, by "thử"', async () => {
  const r0 = await view(await go(graph(), 'test'))
  await engine.skipWait(r0.run.id)
  const r = await view(r0.run.id)
  expect(r.ran).toContain(sid('approve'))
  expect(r.out).toEqual({ choice: 'approve', proposal: 'Giảm giá 10% cho khách An Phát', by: 'thử', expired: false })
})

test('huỷ lần chạy → thẻ đóng cancelled, thông báo dọn', async () => {
  const r0 = await view(await go(graph()))
  await engine.cancel(r0.run.id, 'u1')
  expect((await card(r0.apr.id))!.closedReason).toBe('cancelled')
  expect((await notices(r0.apr.id)).every((x) => x.resolvedAt)).toBe(true)
  expect((await view(r0.run.id)).run.status).toBe('cancelled')
})

test('dọn thông báo khớp đúng khoá: bước khác và khoá có đuôi `<id>x` không bị đụng; có đúng 2 dòng của bước này', async () => {
  const a = await view(await go(graph())); const b = await view(await go(graph()))
  const extra = `workflow-approval:${a.apr.id}x`
  await db.transaction((tx) => notifyIn(tx, { orgId: 'o1', userIds: ['u2'], type: 'workflow.approval', title: 't', body: 'b', dedupeKey: extra }))
  await decide(a.apr.id, 'u2', 'approve', null)
  await engine.wake(a.apr.id, { kind: 'approval', choice: 'approve', proposal: '', by: 'u2' })
  const mine = await notices(a.apr.id)
  expect(mine).toHaveLength(2); expect(mine.every((x) => x.resolvedAt)).toBe(true)
  expect((await notices(b.apr.id)).every((x) => !x.resolvedAt)).toBe(true)
  const [x] = await db.select().from(schema.notification).where(eq(schema.notification.dedupeKey, extra))
  expect(x!.resolvedAt).toBeNull()
})

// ---- Task 18 vòng 1 (I3): thẻ mở hết người duyệt → bước lỗi NO_APPROVER_LEFT ----
const dropAll = (userIds: string[]) => db.transaction(async (tx) => { for (const u of userIds) await dropApprover(tx, { spaceId: 's1', userId: u }) })

test('approvers_gone: thẻ mở hết người duyệt → đóng thẻ (cancelled), dọn thông báo, bước lỗi NO_APPROVER_LEFT', async () => {
  const r0 = await view(await go(graph()))
  await dropAll(['u2', 'u3'])
  expect(await engine.wake(r0.apr.id, { kind: 'approvers_gone' })).toBe(true)
  const r = await view(r0.run.id)
  expect(r.apr).toMatchObject({ status: 'failed', errorCode: 'NO_APPROVER_LEFT' })
  expect(await card(r0.apr.id)).toMatchObject({ approvers: [], closedReason: 'cancelled', decision: null })
  expect((await notices(r0.apr.id)).every((x) => x.resolvedAt)).toBe(true)
})

test('approvers_gone khi còn người duyệt hoặc đã có quyết định → không đổi gì', async () => {
  const r0 = await view(await go(graph()))
  await dropAll(['u2'])
  await engine.wake(r0.apr.id, { kind: 'approvers_gone' })
  expect((await view(r0.run.id)).apr).toMatchObject({ status: 'waiting' })
  expect(await card(r0.apr.id)).toMatchObject({ approvers: ['u3'], closedReason: null })
  // đã quyết thì đi theo quyết định, không phải lỗi
  expect(await decide(r0.apr.id, 'u3', 'approve', null)).not.toBeNull()
  await dropAll(['u3'])
  await engine.wake(r0.apr.id, { kind: 'approvers_gone' })
  const r = await view(r0.run.id)
  expect(r.apr.status).toBe('succeeded')
  expect(r.out).toMatchObject({ choice: 'approve', expired: false })
})

test('sweeper nhặt thẻ mở có approvers rỗng (phòng runtime chết giữa chừng)', async () => {
  const r0 = await view(await go(graph()))
  await dropAll(['u2', 'u3'])
  const sweeper = new WorkflowSweeper({ db, engine, graceMs: 2000 })
  await sweeper.tick()
  const r = await view(r0.run.id)
  expect(r.apr).toMatchObject({ status: 'failed', errorCode: 'NO_APPROVER_LEFT' })
  expect((await card(r0.apr.id))!.closedReason).toBe('cancelled')
})

// ---- Task 19: quyết định đã ghi mà runtime chết trước khi đánh thức → bộ quét đánh thức bước ----
test('sweeper đánh thức bước chờ duyệt mà thẻ đã có quyết định (runtime chết sau decideApproval), có độ trễ để không tranh với đường chính', async () => {
  const r0 = await view(await go(graph()))
  expect(await decide(r0.apr.id, 'u3', 'approve', 'Sửa: giảm 8%')).not.toBeNull()
  const sweeper = new WorkflowSweeper({ db, engine, graceMs: 2000 })
  // Vừa quyết xong: đường chính (API gọi approval) còn đang chạy, bộ quét chưa chen vào.
  await sweeper.tick()
  expect((await view(r0.run.id)).apr.status).toBe('waiting')
  await db.update(schema.workflowApproval).set({ decidedAt: new Date(Date.now() - 30_000) }).where(eq(schema.workflowApproval.stepRunId, r0.apr.id))
  await sweeper.tick()
  const r = await view(r0.run.id)
  expect(r.apr.status).toBe('succeeded')
  expect(r.out).toMatchObject({ choice: 'approve', proposal: 'Sửa: giảm 8%', by: 'u3', expired: false })
  expect(r.run.status).not.toBe('waiting')
})

// ---- Task 19 (N2): emptyApprovalSteps chỉ nhặt bước còn chờ duyệt, exclude nằm trong SQL, có thứ tự ----
test('emptyApprovalSteps: bỏ bước đã xong, exclude lọc trong truy vấn (không ăn mất chỗ của limit), thứ tự ổn định', async () => {
  const rs = [await view(await go(graph())), await view(await go(graph())), await view(await go(graph()))]
  await dropAll(['u2', 'u3'])
  const mine = rs.map((r) => r.apr.id)
  // bước đã xong (thẻ còn dở nhưng bước không còn chờ) thì không nhặt
  await db.update(schema.workflowStepRun).set({ status: 'cancelled', waitReason: null }).where(eq(schema.workflowStepRun.id, mine[2]!))
  const all = (await emptyApprovalSteps(db, 500)).filter((id) => mine.includes(id))
  expect(all.sort()).toEqual([mine[0]!, mine[1]!].sort())
  // exclude áp trong truy vấn: loại hết trừ một bước thì limit 1 vẫn ra đúng bước còn lại (lọc sau limit sẽ ra rỗng)
  const everything = await emptyApprovalSteps(db, 500)
  expect(await emptyApprovalSteps(db, 1, everything.slice(0, -1))).toEqual([everything[everything.length - 1]])
  expect(await emptyApprovalSteps(db, 500, [mine[0]!])).not.toContain(mine[0])
  expect(await emptyApprovalSteps(db, 500)).toEqual(everything)
})
