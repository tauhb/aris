// NC25a Task 6: bộ chạy với lần chạy con: đánh thức cha, đồng thời, huỷ, hồi sinh, chặn chuỗi, khoá.
import { randomUUID } from 'node:crypto'
import { and, eq, like, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { finishStepRun, getWorkflow, insertChildren, insertRun, insertStepRun, schema } from '@aris/db'
import { reviveMarks } from '../src/workflows/children.ts'
import {
  AFTER, CALL, CT, childGraph, counters, edge, engine, ENDED, env, family, freshSpace, G, gate, entered, handlers, KS, KSEND, kidsOf, lockViolations, probeLocks, master, mkWorkflow, noPromote, RET, runOf, S, settle, setup, sideGraph,
  stateOf, stepsOf, summary, teardown, TRIG,
} from './workflow-children-helpers.ts'

beforeAll(setup)
afterAll(teardown)

const alive = (id: string) => env.db.update(schema.workflowRun).set({ status: 'waiting', endedAt: null }).where(eq(schema.workflowRun.id, id))
const ended = (id: string) => async () => ENDED.includes((await runOf(id)).status)
const allEnded = (id: string) => async () => ENDED.includes((await runOf(id)).status) && (await kidsOf(id)).every((k) => ENDED.includes(k.status))

test('cha chờ, hai con xong → cha đi tiếp đúng một lần; con mang chuỗi, gốc, đầu ra; không giao dịch nào khoá cả cha và con', async () => {
  const e = engine()
  const f = await family()
  const r = await f.start(e, [{ mode: 'ok' }, { mode: 'ok' }])
  await settle(e, ended(r.runId))
  const run = await runOf(r.runId)
  expect(run.status).toBe('succeeded')
  expect(counters.after.get(r.runId)).toBe(1)
  expect(counters.concluded.get(r.runId)).toBe(1)
  expect(await summary(r.runId)).toEqual([`${TRIG}#1:succeeded:next`, `${CALL}#1:succeeded:done`, `${AFTER}#1:succeeded:true`])
  const kids = await kidsOf(r.runId)
  expect(kids.map((k) => [k.status, k.childKind, k.rootRunId, k.trigger])).toEqual([['succeeded', 'call', r.runId, 'call'], ['succeeded', 'call', r.runId, 'call']])
  expect(kids[0]!.chain).toMatchObject({ id: run.chainId, depth: 1, path: [f.parent, f.child] })
  // {{run.id}} của con là của chính con
  const callRow = (await stepsOf(r.runId))[1]!
  expect(callRow.output).not.toBeNull()
  expect(lockViolations).toEqual([])
})

test('hai con kết thúc đồng thời (50 lần): cha đi tiếp đúng một lần mỗi lần', async () => {
  const e = engine()
  const f = await family()
  for (let i = 0; i < 50; i++) {
    const r = await f.start(e, [{ mode: 'wait' }, { mode: 'wait' }])
    await settle(e, async () => (await kidsOf(r.runId)).every((k) => k.status === 'waiting'))
    const waits = await Promise.all((await kidsOf(r.runId)).map(async (k) => (await stepsOf(k.id)).find((s) => s.status === 'waiting')!))
    await Promise.all(waits.map((w) => e.wake(w.id, { kind: 'due' })))
    await settle(e, ended(r.runId))
    expect((await runOf(r.runId)).status).toBe('succeeded')
    expect(counters.after.get(r.runId)).toBe(1)
    expect((await stepsOf(r.runId)).filter((s) => s.stepId === CALL)).toHaveLength(1)
  }
  expect(lockViolations).toEqual([])
}, 60_000)

test('huỷ cha khi con running (trong call), waiting, queued: cha cancelled trước, cả cây cancelled; bước dở ghi was', async () => {
  // running + waiting
  const e = engine()
  const f = await family()
  const g1 = `g-${randomUUID()}`
  const r = await f.start(e, [{ mode: 'call', gate: g1 }, { mode: 'wait' }])
  await settle(e, async () => {
    const ks = await kidsOf(r.runId)
    return ks.length === 2 && ks[0]!.status === 'running' && (await stepsOf(ks[0]!.id)).some((s) => s.status === 'running') && ks[1]!.status === 'waiting'
  }, { noIdle: true })
  await e.cancel(r.runId, 'u1')
  expect((await runOf(r.runId)).status).toBe('cancelled')
  await settle(e, allEnded(r.runId), { noIdle: true })
  const kids = await kidsOf(r.runId)
  expect(kids.map((k) => k.status)).toEqual(['cancelled', 'cancelled'])
  const last = async (id: string) => (await stepsOf(id)).at(-1)!
  expect((await last(kids[0]!.id)).status).toBe('cancelled')
  expect((await stateOf((await last(kids[0]!.id)).id))?.was).toBe('running')
  expect((await stateOf((await last(kids[1]!.id)).id))?.was).toBe('waiting')
  gate(g1).open()
  await settle(e)
  expect((await kidsOf(r.runId)).map((k) => k.status)).toEqual(['cancelled', 'cancelled'])
  expect(await summary(kids[0]!.id)).toEqual([`${CT}#1:succeeded:next`, `${KS}#1:cancelled`])

  // queued: con chưa được xếp (space đầy)
  const e2 = engine()
  noPromote(e2) // con nằm ở queued (như khi space đầy)
  const f2 = await family()
  const r2 = await f2.start(e2, [{ mode: 'ok' }, { mode: 'ok' }])
  await e2.idle()
  expect((await kidsOf(r2.runId)).map((k) => k.status)).toEqual(['queued', 'queued'])
  await e2.cancel(r2.runId, 'u1')
  await settle(e2, allEnded(r2.runId))
  expect((await kidsOf(r2.runId)).map((k) => k.status)).toEqual(['cancelled', 'cancelled'])
  expect(lockViolations).toEqual([])
})

test('con chèn rồi cha huỷ ngay (cuộc đua thật): huỷ chờ giao dịch chèn con; con đang giữ khoá trong handler; không con nào sống sót', async () => {
  const until = async (name: string) => { for (let i = 0; i < 400 && !entered.has(name); i++) await new Promise((r) => setTimeout(r, 10)); expect(entered.has(name)).toBe(true) }
  // (a) huỷ tới lúc cha đang ở giữa giao dịch chèn con (đã chèn, chưa commit)
  const e = engine()
  const f = await family()
  const gA = `ga-${randomUUID()}`
  const started = f.start(e, [{ mode: 'ok' }, { mode: 'ok' }], { holdAfterSpawn: gA })
  await until(gA)
  const cancelling = e.cancel((await env.db.select().from(schema.workflowRun).where(eq(schema.workflowRun.workflowId, f.parent)))[0]!.id, 'u1')
  await new Promise((r) => setTimeout(r, 50)) // huỷ đang chờ khoá cha
  gate(gA).open()
  const r = await started
  await cancelling
  await settle(e, allEnded(r.runId))
  expect((await runOf(r.runId)).status).toBe('cancelled')
  expect(counters.after.get(r.runId)).toBeUndefined()
  const kids = await kidsOf(r.runId)
  expect(kids).toHaveLength(2)
  for (const k of kids) expect(['cancelled', 'succeeded']).toContain(k.status)

  // (b) con đang chạy handler (giữ khoá con) khi cha bị huỷ: huỷ con chờ, con không đi bước mới sau đó
  const f2 = await family()
  const gB = `gb-${randomUUID()}`
  const r2 = await f2.start(e, [{ mode: 'hold', gate: gB }, { mode: 'wait' }], {}, { background: true })
  await until(gB)
  const c2 = e.cancel(r2.runId, 'u1')
  await new Promise((r) => setTimeout(r, 50))
  expect((await runOf(r2.runId)).status).toBe('cancelled') // cha huỷ trước, không chờ con
  gate(gB).open()
  await c2
  await settle(e, allEnded(r2.runId))
  for (const k of await kidsOf(r2.runId)) expect((await stepsOf(k.id)).some((s) => s.status === 'running' || s.status === 'waiting')).toBe(false)
  expect(lockViolations).toEqual([])
})

test('20 cha chờ và 100 con trong một space vẫn xong hết', async () => {
  const e = engine()
  const space = await freshSpace()
  const fs = await Promise.all(Array.from({ length: 20 }, () => family({ space })))
  const runs = await Promise.all(fs.map((f) => f.start(e, Array.from({ length: 5 }, () => ({ mode: 'ok' as const })))))
  for (const r of runs) await settle(e, ended(r.runId))
  for (const r of runs) {
    expect((await runOf(r.runId)).status).toBe('succeeded')
    expect(counters.after.get(r.runId)).toBe(1)
  }
  expect(lockViolations).toEqual([])
}, 60_000)

test('con lỗi không báo, không cộng fail_streak; cha lỗi CHILD_FAILED và báo một tin', async () => {
  const e = engine()
  const f = await family()
  const r = await f.start(e, [{ mode: 'ok' }, { mode: 'fail' }])
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('failed')
  expect((await stepsOf(r.runId)).find((s) => s.stepId === CALL)).toMatchObject({ status: 'failed', errorCode: 'CHILD_FAILED' })
  const child = (await env.db.select().from(schema.workflow).where(eq(schema.workflow.id, f.child)))[0]!
  const parent = (await env.db.select().from(schema.workflow).where(eq(schema.workflow.id, f.parent)))[0]!
  expect(child.failStreak).toBe(0)
  expect(parent.failStreak).toBe(1)
  expect(await env.db.select().from(schema.notification).where(like(schema.notification.dedupeKey, `%${f.child}%`))).toHaveLength(0)
  expect(await env.db.select().from(schema.notification).where(like(schema.notification.dedupeKey, `%${f.parent}%`))).toHaveLength(1)
})

test('gọi cancel/retry/skipWait thẳng vào con → INVALID', async () => {
  const e = engine()
  const f = await family()
  const r = await f.start(e, [{ mode: 'wait' }, { mode: 'fail' }])
  await settle(e, async () => { const ks = await kidsOf(r.runId); return ks[0]?.status === 'waiting' && ks[1]?.status === 'failed' })
  const [waiting, failed] = await kidsOf(r.runId)
  await expect(e.cancel(waiting!.id, 'u1')).rejects.toMatchObject({ code: 'INVALID' })
  await expect(e.retry(failed!.id, { useCurrentConfig: false })).rejects.toMatchObject({ code: 'INVALID' })
  await expect(e.skipWait(waiting!.id)).rejects.toMatchObject({ code: 'INVALID' })
  expect((await runOf(waiting!.id)).status).toBe('waiting')
  await e.cancel(r.runId, 'u1')
  await settle(e, allEnded(r.runId))
})

test('người bật rời space → cancelStrays huỷ cả cây', async () => {
  const e = engine()
  const f = await family({ runAs: 'u2' })
  const r = await f.start(e, [{ mode: 'wait' }, { mode: 'wait' }])
  await settle(e, async () => (await kidsOf(r.runId)).every((k) => k.status === 'waiting'))
  await env.db.delete(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, f.space), eq(schema.spaceMember.userId, 'u2')))
  await e.cancelStrays()
  await settle(e, allEnded(r.runId))
  expect((await runOf(r.runId)).status).toBe('cancelled')
  expect((await kidsOf(r.runId)).map((k) => k.status)).toEqual(['cancelled', 'cancelled'])
})

test('người bật rời công ty mà còn dòng space (space Cá nhân): cancelStrays huỷ', async () => {
  const e = engine()
  const f = await family({ runAs: 'u2' })
  const r = await f.start(e, [{ mode: 'wait' }])
  await settle(e, async () => (await kidsOf(r.runId)).every((k) => k.status === 'waiting'))
  await env.db.delete(schema.member).where(eq(schema.member.userId, 'u2'))
  try {
    await e.cancelStrays()
    await settle(e, allEnded(r.runId))
    expect((await runOf(r.runId)).status).toBe('cancelled')
  } finally { await env.db.insert(schema.member).values({ id: 'm-u2', organizationId: 'o1', userId: 'u2', role: 'member' }) }
})

test('con còn sống mà cha đã kết thúc: tự huỷ ở đầu đoạn; cancelStrays cũng nhặt', async () => {
  const e = engine()
  const f = await family()
  const r = await f.start(e, [{ mode: 'wait' }, { mode: 'wait' }])
  await settle(e, async () => (await kidsOf(r.runId)).every((k) => k.status === 'waiting'))
  // cha bị đánh dấu kết thúc mà con chưa huỷ (sập giữa chừng)
  await env.db.update(schema.workflowRun).set({ status: 'failed', endedAt: env.clock }).where(eq(schema.workflowRun.id, r.runId))
  const [k0, k1] = await kidsOf(r.runId)
  const w0 = (await stepsOf(k0!.id)).find((s) => s.status === 'waiting')!
  await e.wake(w0.id, { kind: 'due' })
  expect((await runOf(k0!.id)).status).toBe('cancelled')
  expect(await summary(k0!.id)).toEqual([`${CT}#1:succeeded:next`, `${KS}#1:cancelled`])
  expect(await e.cancelStrays()).toBeGreaterThanOrEqual(1)
  await settle(e)
  expect((await runOf(k1!.id)).status).toBe('cancelled')
})

test('hồi sinh từng trạng thái: lỗi → chạy lại; dừng khi chờ, giữa hai bước, khi chưa chạy → đi tiếp; dừng giữa bước tác dụng → INTERRUPTED', async () => {
  const e = engine()
  // lỗi → chạy lại (flaky: lần 2 qua)
  const f = await family()
  const r = await f.start(e, [{ mode: 'flaky' }])
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('failed')
  const [k] = await kidsOf(r.runId)
  expect(k!.status).toBe('failed')
  await alive(r.runId) // cha hồi sinh con khi đang chờ; cha đã kết thúc thì con tự huỷ
  await e.reviveChild(k!.id)
  await settle(e, ended(k!.id))
  expect(await summary(k!.id)).toEqual([`${CT}#1:succeeded:next`, `${KS}#1:failed`, `${KS}#2:succeeded:a`])

  // dừng khi chờ → bước chạy lại từ đầu (dòng mới)
  const f2 = await family()
  const r2 = await f2.start(e, [{ mode: 'wait' }])
  await settle(e, async () => (await kidsOf(r2.runId))[0]?.status === 'waiting')
  await e.cancel(r2.runId, 'u1')
  await settle(e, allEnded(r2.runId))
  const [k2] = await kidsOf(r2.runId)
  await alive(r2.runId)
  await e.reviveChild(k2!.id)
  await settle(e, async () => (await runOf(k2!.id)).status === 'waiting')
  expect(await summary(k2!.id)).toEqual([`${CT}#1:succeeded:next`, `${KS}#1:cancelled`, `${KS}#2:waiting`])

  // dừng giữa bước tác dụng → INTERRUPTED, không làm lại
  const f3 = await family({ child: sideGraph() })
  const g3 = `g-${randomUUID()}`
  const r3 = await f3.start(e, [{ mode: 'call', gate: g3 }])
  await settle(e, async () => { const ks = await kidsOf(r3.runId); return !!ks[0] && (await stepsOf(ks[0].id)).some((s) => s.status === 'running') }, { noIdle: true })
  await e.cancel(r3.runId, 'u1')
  await settle(e, allEnded(r3.runId), { noIdle: true })
  gate(g3).open()
  const [k3] = await kidsOf(r3.runId)
  await e.reviveChild(k3!.id)
  await settle(e)
  expect((await runOf(k3!.id)).status).toBe('failed')
  expect((await stepsOf(k3!.id)).at(-1)).toMatchObject({ status: 'failed', errorCode: 'INTERRUPTED' })

  // dừng khi chưa chạy (queued) → đi từ đầu; dừng giữa hai bước (bước cuối succeeded) → đi bước kế
  const f4 = await family()
  const r4 = await f4.start(e, [{ mode: 'ok' }, { mode: 'ok' }])
  await settle(e, ended(r4.runId))
  const [a, b] = await kidsOf(r4.runId)
  await env.db.delete(schema.workflowStepRun).where(eq(schema.workflowStepRun.runId, a!.id))
  await env.db.update(schema.workflowRun).set({ status: 'cancelled' }).where(eq(schema.workflowRun.id, a!.id))
  await env.db.delete(schema.workflowStepRun).where(and(eq(schema.workflowStepRun.runId, b!.id), eq(schema.workflowStepRun.stepId, KS)))
  await env.db.update(schema.workflowRun).set({ status: 'cancelled' }).where(eq(schema.workflowRun.id, b!.id))
  await alive(r4.runId)
  await e.reviveChild(a!.id); await e.reviveChild(b!.id)
  await settle(e, async () => (await runOf(a!.id)).status === 'succeeded' && (await runOf(b!.id)).status === 'succeeded')
  expect(await summary(a!.id)).toEqual([`${CT}#1:succeeded:next`, `${KS}#1:succeeded:a`])
  expect(await summary(b!.id)).toEqual([`${CT}#1:succeeded:next`, `${KS}#1:succeeded:a`])

  // lần chạy không phải con, hoặc con đang sống: không làm gì / INVALID
  await expect(e.reviveChild(r4.runId)).rejects.toMatchObject({ code: 'INVALID' })
})

test('chạy lại bước của cha: con xong giữ nguyên, con lỗi hồi sinh, cha xong một lần', async () => {
  const e = engine()
  const f = await family()
  const r = await f.start(e, [{ mode: 'ok' }, { mode: 'flaky' }])
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('failed')
  const [ok0] = await kidsOf(r.runId)
  const okSteps = await summary(ok0!.id)
  await e.retry(r.runId, { useCurrentConfig: false })
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect(counters.after.get(r.runId)).toBe(1)
  expect(await summary(ok0!.id)).toEqual(okSteps)
  expect((await kidsOf(r.runId)).map((k) => k.status)).toEqual(['succeeded', 'succeeded'])
})

test('nhánh: bắt đầu ở entry_step_id, dừng trước stop_step_id, thấy đầu ra của cha; Trả kết quả kết thúc lần chạy', async () => {
  const space = await freshSpace()
  const X = 's_brx00001', Y = 's_bry00001', Z = 's_brz00001'
  const sw = (id: string) => S(id, 'logic.switch', id, { value: `{{${TRIG}.ten}}`, cases: [{ key: 'a', equals: 'x' }] })
  const g = G([S(TRIG, 'trigger.manual', 'K', { fields: [] }), sw(X), sw(Y), sw(Z)], [edge(TRIG, 'next', X), edge(X, 'a', Y), edge(Y, 'a', Z)])
  const wid = await mkWorkflow(g, space)
  // cha: chỉ chạy kích hoạt (dựng tay) rồi chèn một nhánh X → Y, dừng trước Z
  const seen: string[] = []
  const e2 = engine({ 'logic.switch': { kind: 'logic.switch', async run(ctx) { seen.push(`${ctx.step.id}:${JSON.stringify(ctx.config)}`); return { port: 'a', output: {} } } } })
  const parent = await env.db.transaction(async (tx) => {
    const w = await getWorkflow(tx, wid)
    const p = await insertRun(tx, master, { workflow: w, versionId: w.currentVersionId, graphSnapshot: null, mode: 'real', trigger: 'manual', input: { ten: 'An' }, tainted: false, runAs: 'u1', status: 'running' })
    const s = await insertStepRun(tx, master, { run: p, stepId: TRIG, input: null })
    await finishStepRun(tx, master, { stepRun: s, status: 'succeeded', port: 'next', output: { ten: 'An' }, now: env.clock })
    const [kid] = await insertChildren(tx, master, { parent: { ...p, status: 'waiting' }, stepId: 's_par00001', now: env.clock, children: [{ index: 0, kind: 'branch', input: null, entryStepId: X, stopStepId: Z, workflow: w, versionId: null, taintSeq: null }] })
    await tx.update(schema.workflowRun).set({ status: 'waiting' }).where(eq(schema.workflowRun.id, p.id))
    return { p, kid: kid! }
  })
  await e2.promoteQueued(space)
  await settle(e2, ended(parent.kid))
  expect((await runOf(parent.kid)).status).toBe('succeeded')
  expect(await summary(parent.kid)).toEqual([`${X}#1:succeeded:a`, `${Y}#1:succeeded:a`])
  expect(seen[0]).toContain('"value":"An"')

  // flow.return thành công → kết thúc, không đi tiếp dù còn cạnh
  const callee = G([S(CT, 'trigger.call', 'Được gọi', { fields: [] }), S(RET, 'flow.return', 'Trả', { fields: [] }), S(KS, 'logic.switch', 'Không tới', { value: 'x', cases: [{ key: 'a', equals: 'x' }] })],
    [edge(CT, 'next', RET), edge(RET, 'done', KS)])
  const f = await family({ child: callee })
  const r = await f.start(e2, [{ mode: 'ok' }])
  await settle(e2, ended(r.runId))
  const [k] = await kidsOf(r.runId)
  expect(await summary(k!.id)).toEqual([`${CT}#1:succeeded:next`, `${RET}#1:succeeded:done`])
  expect((await runOf(r.runId)).status).toBe('succeeded')
})

test('chuỗi A→A bị chặn: lần chạy failed "Bị chặn", chỉ bước kích hoạt lỗi LOOP_BLOCKED, không cộng fail_streak, báo chủ một tin mỗi giờ', async () => {
  const e = engine()
  const space = await freshSpace()
  const a = await mkWorkflow(childGraph(), space)
  const chain = { id: randomUUID(), depth: 0, path: [a] }
  const ids: string[] = []
  for (let i = 0; i < 3; i++) {
    const r = await e.start({ workflowId: a, mode: 'real', trigger: 'table_row', input: {}, tainted: false, runAs: 'u1', chain })
    expect(r.status).toBe('failed')
    ids.push(r.runId)
  }
  const run = await runOf(ids[0]!)
  expect(run.error).toMatch(/^Bị chặn: /)
  expect(run.chainId).toBe(chain.id)
  expect(await summary(ids[0]!)).toEqual([`${CT}#1:failed`])
  expect((await stepsOf(ids[0]!))[0]!.errorCode).toBe('LOOP_BLOCKED')
  expect((await env.db.select().from(schema.workflow).where(eq(schema.workflow.id, a)))[0]!.failStreak).toBe(0)
  expect(await env.db.select().from(schema.notification).where(like(schema.notification.dedupeKey, `workflow-chain:${a}:%`))).toHaveLength(1)

  // quá sâu
  const b = await mkWorkflow(childGraph(), space)
  const deep = await e.start({ workflowId: b, mode: 'real', trigger: 'table_row', input: {}, tainted: false, runAs: 'u1', chain: { id: randomUUID(), depth: 5, path: ['x1', 'x2', 'x3', 'x4', 'x5', 'x6'] } })
  expect(deep.status).toBe('failed')
  // chuỗi đã đủ 100 lần chạy
  const c = await mkWorkflow(childGraph(), space)
  const full = { id: randomUUID(), depth: 0, path: ['zz'] }
  await env.db.insert(schema.workflowRun).values(Array.from({ length: 100 }, () => ({ id: randomUUID(), orgId: 'o1', spaceId: space, workflowId: b, mode: 'real' as const, trigger: 'table_row', status: 'succeeded', chain: full, chainId: full.id })))
  expect((await e.start({ workflowId: c, mode: 'real', trigger: 'table_row', input: {}, tainted: false, runAs: 'u1', chain: full })).status).toBe('failed')
  // chuỗi bình thường: chạy, mang chuỗi nối dài
  const ok = await e.start({ workflowId: c, mode: 'real', trigger: 'table_row', input: { mode: 'ok' }, tainted: false, runAs: 'u1', chain: { id: chain.id, depth: 0, path: [a] } })
  expect(ok.status).toBe('succeeded')
  expect((await runOf(ok.runId)).chain).toEqual({ id: chain.id, depth: 1, path: [a, c] })
})

test('con gọi workflow đã có trong chuỗi: bước lỗi LOOP_BLOCKED trước khi tạo con nào', async () => {
  const e = engine()
  const space = await freshSpace()
  const f = await family({ space })
  // cha chạy với chuỗi đã có workflow con trong path
  const r = await e.start({ workflowId: f.parent, mode: 'real', trigger: 'table_row', input: { child: f.child, kids: [{ mode: 'ok' }] }, tainted: false, runAs: 'u1', chain: { id: randomUUID(), depth: 0, path: [f.child] } })
  expect(r.status).toBe('failed')
  expect((await stepsOf(r.runId)).find((s) => s.stepId === CALL)).toMatchObject({ status: 'failed', errorCode: 'LOOP_BLOCKED' })
  expect(await kidsOf(r.runId)).toHaveLength(0)
})

// ---------- vòng sửa 1 ----------

test('I1+8: hồi sinh con của workflow đã lưu trữ/tắt: không hồi sinh, bỏ khỏi danh sách chờ, cha kết luận CHILD_FAILED (không kẹt)', async () => {
  for (const how of ['archived', 'off'] as const) {
    const e = engine()
    const f = await family()
    const r = await f.start(e, [{ mode: 'flaky' }])
    await settle(e, ended(r.runId))
    await env.db.update(schema.workflow).set(how === 'archived' ? { archivedAt: env.clock } : { status: 'off' }).where(eq(schema.workflow.id, f.child))
    await e.retry(r.runId, { useCurrentConfig: false })
    await settle(e, ended(r.runId))
    expect((await runOf(r.runId)).status, how).toBe('failed')
    const rows = (await stepsOf(r.runId)).filter((s) => s.stepId === CALL)
    expect(rows.at(-1), how).toMatchObject({ status: 'failed', errorCode: 'CHILD_FAILED' })
    const [k] = await kidsOf(r.runId)
    expect(await summary(k!.id), how).toEqual([`${CT}#1:succeeded:next`, `${KS}#1:failed`])
  }
})

test('I2: cha hồi sinh cả con đã xong: con đã xong không được hồi sinh, cũng không làm cha kẹt', async () => {
  const e = engine()
  const f = await family()
  const r = await f.start(e, [{ mode: 'ok' }, { mode: 'flaky' }], { reviveAll: true })
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('failed')
  const [ok0] = await kidsOf(r.runId)
  const before = await summary(ok0!.id)
  await e.retry(r.runId, { useCurrentConfig: false })
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect(await summary(ok0!.id)).toEqual(before)
  const wait = (await stepsOf(r.runId)).filter((s) => s.stepId === CALL).at(-1)!
  expect(((await stateOf(wait.id))?.__kids as { revive: Array<{ id: string }> }).revive.map((x) => x.id)).not.toContain(ok0!.id)
})

test('I3: lần chạy bị chặn chuỗi không chạy lại được (INVALID), không bước nào khác được tạo', async () => {
  const e = engine()
  const space = await freshSpace()
  const a = await mkWorkflow(childGraph(), space)
  const r = await e.start({ workflowId: a, mode: 'real', trigger: 'table_row', input: { mode: 'ok' }, tainted: false, runAs: 'u1', chain: { id: randomUUID(), depth: 0, path: [a] } })
  expect(r.status).toBe('failed')
  await expect(e.retry(r.runId, { useCurrentConfig: false })).rejects.toMatchObject({ code: 'INVALID' })
  await e.idle()
  expect(await summary(r.runId)).toEqual([`${CT}#1:failed`])
})

test('I4: hai đường cùng hồi sinh một con lỗi (cha và bộ quét): chỉ một lần chạy lại', async () => {
  const e = engine()
  for (let i = 0; i < 15; i++) {
    const f = await family()
    const r = await f.start(e, [{ mode: 'fail' }])
    await settle(e, ended(r.runId))
    const [k] = await kidsOf(r.runId)
    await alive(r.runId)
    const mark = (await env.db.transaction((tx) => reviveMarks(tx as never, [k!.id]))).get(k!.id)!
    await Promise.all([e.reviveChild(k!.id, { mark }), e.reviveChild(k!.id, { mark }), e.reviveChild(k!.id, { mark })])
    await settle(e, ended(k!.id))
    expect(await summary(k!.id)).toEqual([`${CT}#1:succeeded:next`, `${KS}#1:failed`, `${KS}#2:failed`])
  }
})

test('5: cha kết thúc khi còn con sống → con bị huỷ ngay (không đợi huỷ bù)', async () => {
  const e = engine()
  const f = await family()
  const r = await f.start(e, [{ mode: 'ok' }, { mode: 'wait' }], { early: true })
  await settle(e, allEnded(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect((await kidsOf(r.runId)).map((k) => k.status)).toEqual(['succeeded', 'cancelled'])
})

test('6: handler gọi stop() rồi trả lỗi: con vẫn bị dừng', async () => {
  const e = engine()
  const f = await family()
  const r = await f.start(e, [{ mode: 'ok' }, { mode: 'wait' }, { mode: 'wait' }], { stopFail: true })
  await settle(e, allEnded(r.runId))
  expect((await runOf(r.runId)).status).toBe('failed')
  expect((await kidsOf(r.runId)).map((k) => k.status)).toEqual(['succeeded', 'cancelled', 'cancelled'])
})

test('7: cancelStrays kiểm lại dưới khoá: người chạy vào lại space trước lúc huỷ thì không huỷ', async () => {
  const e = engine()
  const f = await family({ runAs: 'u2' })
  const r = await f.start(e, [{ mode: 'wait' }])
  await settle(e, async () => (await kidsOf(r.runId)).every((k) => k.status === 'waiting'))
  await env.db.delete(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, f.space), eq(schema.spaceMember.userId, 'u2')))
  const orig = e.cancel.bind(e)
  e.cancel = async (...a) => {
    await env.db.insert(schema.spaceMember).values({ spaceId: f.space, userId: 'u2', orgId: 'o1', role: 'member' }).onConflictDoNothing()
    return orig(...a)
  }
  await e.cancelStrays()
  await e.idle()
  expect((await runOf(r.runId)).status).toBe('waiting')
  expect((await kidsOf(r.runId))[0]!.status).toBe('waiting')
  e.cancel = orig
  await e.cancel(r.runId, 'u1'); await settle(e, allEnded(r.runId))
})

test('9: con bị dừng khi đang gọi ra ngoài trong resume (bước vẫn waiting) → was=waiting, bước có tác dụng nên hồi sinh thành INTERRUPTED, không làm lại', async () => {
  const e = engine()
  const f = await family({ child: sideGraph() })
  const g = `g9-${randomUUID()}`
  const r = await f.start(e, [{ mode: 'resumecall', gate: g }])
  await settle(e, async () => (await kidsOf(r.runId))[0]?.status === 'waiting')
  const [k] = await kidsOf(r.runId)
  const w = (await stepsOf(k!.id)).find((s) => s.status === 'waiting')!
  void e.wake(w.id, { kind: 'due' }, { background: true })
  for (let i = 0; i < 400 && !entered.has(g); i++) await new Promise((res) => setTimeout(res, 10))
  expect((await stepsOf(k!.id)).at(-1)!.status).toBe('waiting')
  await e.cancel(r.runId, 'u1')
  await settle(e, allEnded(r.runId), { noIdle: true })
  // Không còn cờ riêng cho "đang gọi trong resume": phán quyết INTERRUPTED áp cho mọi bước có tác dụng bị dừng khi chờ.
  expect((await stateOf((await stepsOf(k!.id)).at(-1)!.id))?.was).toBe('waiting')
  gate(g).open()
  await settle(e)
  await alive(r.runId)
  await e.reviveChild(k!.id)
  await settle(e)
  expect((await runOf(k!.id)).status).toBe('failed')
  expect((await stepsOf(k!.id)).at(-1)).toMatchObject({ status: 'failed', errorCode: 'INTERRUPTED' })
  expect(await summary(k!.id)).toEqual([`${CT}#1:succeeded:next`, `${KSEND}#1:failed`])
})

test('phán quyết INTERRUPTED: con bị dừng khi bước có tác dụng (send.message/wait.email/bot.task) đang CHỜ → hồi sinh thành INTERRUPTED, không làm lại', async () => {
  const e = engine()
  const f = await family({ child: sideGraph() })
  const r = await f.start(e, [{ mode: 'resumecall', gate: `gw-${randomUUID()}` }])
  await settle(e, async () => (await kidsOf(r.runId))[0]?.status === 'waiting')
  const [k] = await kidsOf(r.runId)
  await e.cancel(r.runId, 'u1')
  await settle(e, allEnded(r.runId))
  expect((await stateOf((await stepsOf(k!.id)).at(-1)!.id))?.was).toBe('waiting')
  await alive(r.runId)
  await e.reviveChild(k!.id)
  await settle(e)
  expect((await runOf(k!.id)).status).toBe('failed')
  expect(await summary(k!.id)).toEqual([`${CT}#1:succeeded:next`, `${KSEND}#1:failed`])
  expect((await stepsOf(k!.id)).at(-1)).toMatchObject({ status: 'failed', errorCode: 'INTERRUPTED' })
})

test('phán quyết INTERRUPTED, ngoại lệ: wait.approval bị dừng khi chờ → hồi sinh đi tiếp từ chỗ dở (dòng mới, lại chờ)', async () => {
  const APR = 's_kapr0001'
  const e = engine({ 'wait.approval': { kind: 'wait.approval', async run() { return { wait: { reason: 'approval', dueAt: null } } }, async resume() { return { wait: { reason: 'approval', dueAt: null } } } } })
  const f = await family({ child: G([S(CT, 'trigger.call', 'Được gọi', { fields: [] }), S(APR, 'wait.approval', 'Duyệt', { approvers: ['u2'], proposal: 'ok?' })], [edge(CT, 'next', APR)]) })
  const r = await f.start(e, [{ mode: 'ok' }])
  await settle(e, async () => (await kidsOf(r.runId))[0]?.status === 'waiting')
  const [k] = await kidsOf(r.runId)
  await e.cancel(r.runId, 'u1')
  await settle(e, allEnded(r.runId))
  await alive(r.runId)
  await e.reviveChild(k!.id)
  await settle(e, async () => (await runOf(k!.id)).status === 'waiting')
  await settle(e) // vòng của con có thể còn việc sau commit khi trạng thái vừa thành waiting
  expect(await summary(k!.id)).toEqual([`${CT}#1:succeeded:next`, `${APR}#1:cancelled`, `${APR}#2:waiting`])
})

test('kiểm khoá không rỗng: giao dịch của cha cố ý khoá dòng con thì bộ dò (pgrowlocks + pg_locks) bắt được', async () => {
  expect(lockViolations).toEqual([]) // các test trên sạch
  const base = handlers['flow.call']!
  const e = engine({ 'flow.call': { ...base, async resume(ctx, ev) {
    const kids = await ctx.children.list()
    if (kids[0]) { await ctx.tx.execute(sql`select id from workflow_run where id = ${kids[0].id} for update`); await probeLocks('cố ý') }
    return base.resume!(ctx, ev)
  } } })
  const f = await family()
  const r = await f.start(e, [{ mode: 'ok' }])
  await settle(e, ended(r.runId))
  expect(lockViolations.some((v) => v.startsWith('cố ý'))).toBe(true)
})
