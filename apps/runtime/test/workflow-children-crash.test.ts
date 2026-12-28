// NC25a Task 6: sập giữa chừng với lần chạy con: bộ quét và xếp hàng là lưới an toàn.
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema } from '@aris/db'
import { WorkflowSweeper } from '../src/workflows/sweeper.ts'
import type { WorkflowEngine } from '../src/workflows/engine.ts'
import { CALL, counters, engine, ENDED, env, family, kidsOf, lockViolations, noPromote, runOf, settle, setup, stateOf, stepsOf, teardown } from './workflow-children-helpers.ts'

beforeAll(setup)
afterAll(teardown)

const ended = (id: string) => async () => ENDED.includes((await runOf(id)).status)
/** Tiến trình "chết" ngay sau khi con commit: con không kịp đánh thức cha. */
const noNotify = (e: WorkflowEngine) => { (e as unknown as { notifyParent: () => void }).notifyParent = () => {} }
const sweeper = (e: WorkflowEngine) => new WorkflowSweeper({ db: env.db, engine: e, now: () => env.clock, graceMs: 2000 })

test('sập ngay sau khi con commit (không đánh thức cha) → bộ quét đánh thức, cha đi tiếp một lần', async () => {
  const e = engine()
  noNotify(e)
  const f = await family()
  const r = await f.start(e, [{ mode: 'ok' }, { mode: 'ok' }])
  await settle(e, async () => (await kidsOf(r.runId)).every((k) => k.status === 'succeeded'))
  expect((await runOf(r.runId)).status).toBe('waiting')
  const e2 = engine()
  await sweeper(e2).tick()
  await settle(e2, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect(counters.after.get(r.runId)).toBe(1)
  // lượt quét sau không làm gì thêm
  await sweeper(e2).tick(); await e2.idle()
  expect(counters.after.get(r.runId)).toBe(1)
})

test('sập sau khi chèn con, trước khi xếp hàng → promoteQueued (recover) nhặt con', async () => {
  const e = engine()
  noPromote(e)
  const f = await family()
  const r = await f.start(e, [{ mode: 'ok' }, { mode: 'ok' }, { mode: 'ok' }])
  await e.idle()
  expect((await kidsOf(r.runId)).map((k) => k.status)).toEqual(['queued', 'queued', 'queued'])
  const e2 = engine()
  await e2.recover()
  await settle(e2, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect(counters.after.get(r.runId)).toBe(1)
})

test('sập giữa hồi sinh 3 con (đã hồi sinh 1): cha không kết luận sớm; bộ quét hồi sinh phần còn lại', async () => {
  const e = engine()
  const f = await family()
  const r = await f.start(e, [{ mode: 'flaky' }, { mode: 'flaky' }, { mode: 'flaky' }])
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('failed')
  // chạy lại bước cha: handler hồi sinh 3 con; tiến trình chết sau con đầu tiên
  const e2 = engine()
  const real = e2.reviveChild.bind(e2)
  let n = 0
  e2.reviveChild = async (id, o) => { if (n++ > 0) throw new Error('tiến trình chết'); return real(id, o) }
  await e2.retry(r.runId, { useCurrentConfig: false })
  await settle(e2, async () => (await kidsOf(r.runId)).filter((k) => k.status === 'succeeded').length === 1)
  await e2.idle()
  expect((await runOf(r.runId)).status).toBe('waiting')
  expect(counters.concluded.get(r.runId)).toBeUndefined()
  const wait = (await stepsOf(r.runId)).find((s) => s.stepId === CALL && s.status === 'waiting')!
  expect(((await stateOf(wait.id))?.__kids as { revive: unknown[] }).revive).toHaveLength(3)
  // đánh thức thẳng: vẫn không kết luận khi còn con chờ hồi sinh
  await e2.wake(wait.id, { kind: 'child_done' })
  expect((await runOf(r.runId)).status).toBe('waiting')
  // khởi động lại: bộ quét hồi sinh 2 con còn lại, cha xong
  const e3 = engine()
  await sweeper(e3).tick()
  await settle(e3, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect(counters.concluded.get(r.runId)).toBe(1)
  expect((await kidsOf(r.runId)).map((k) => k.status)).toEqual(['succeeded', 'succeeded', 'succeeded'])
})

test('con bị xoá (workflow con bị xoá) khi cha đang chờ → bộ quét đánh thức, số con ít hơn số đã tạo → CHILD_FAILED', async () => {
  const e = engine()
  const f = await family()
  const r = await f.start(e, [{ mode: 'wait' }, { mode: 'wait' }])
  await settle(e, async () => (await kidsOf(r.runId)).every((k) => k.status === 'waiting'))
  const wait = (await stepsOf(r.runId)).find((s) => s.stepId === CALL)!
  expect(((await stateOf(wait.id))?.__kids as { n: number }).n).toBe(2)
  expect((await stateOf(wait.id))?.ids).toHaveLength(2) // state riêng của handler vẫn giữ
  await env.db.delete(schema.workflow).where(eq(schema.workflow.id, f.child))
  await sweeper(e).tick()
  await settle(e, ended(r.runId))
  expect((await stepsOf(r.runId)).find((s) => s.stepId === CALL)).toMatchObject({ status: 'failed', errorCode: 'CHILD_FAILED' })
  expect(lockViolations).toEqual([])
})
