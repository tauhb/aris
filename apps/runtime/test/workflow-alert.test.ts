// NC24 Task 8: báo lỗi workflow (spec 7). Chỉ lần chạy thật hỏng hẳn mới báo; thông báo không chứa dữ liệu khách.
import { randomBytes, randomUUID } from 'node:crypto'
import { and, eq, isNull, like } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, notifyIn, runMigrations, schema, type Db } from '@aris/db'
import type { Graph, StepKind } from '@aris/contracts/workflows'
import { WorkflowEngine } from '../src/workflows/engine.ts'
import type { StepHandler, StepServices } from '../src/workflows/types.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const BUCKET = 10 * 60_000
let clock = new Date(Math.floor(Date.now() / BUCKET) * BUCKET)
const svc = { notify: notifyIn, publicUrl: 'https://aris.test', linkSecret: randomBytes(32) } as unknown as StepServices
const SECRET = 'MOI-KHACH-0912345678'
const flag = { fail: true }
const sender: StepHandler = { kind: 'send.message', run: async () => (flag.fail ? { error: { code: 'OTHER_ERROR' as const, message: `Gửi lỗi cho ${SECRET}` } } : { port: 'done', output: {} }) }
const engine = () => new WorkflowEngine({ db, master, svc, now: () => clock, handlers: { 'send.message': sender } as Partial<Record<StepKind, StepHandler>> })

const TRIG = 's_trig0001', SEND = 's_send0001'
const graph = () => ({
  steps: [{ id: TRIG, kind: 'trigger.manual', name: 'Kích hoạt', config: { fields: [] }, pos: { x: 0, y: 0 } },
    { id: SEND, kind: 'send.message', name: 'Gửi thư khách', config: { to: 'email', address: 'a@b.vn', subject: 'Chào', text: 'Nội dung' }, pos: { x: 0, y: 0 } }],
  edges: [{ from: TRIG, port: 'next', to: SEND }],
}) as unknown as Graph

let nWf = 0
async function mk(alert: { mode: 'first' | 'every' | 'off'; userIds: string[] } | null, runAs = 'u1') {
  const id = `w${++nWf}-${randomUUID().slice(0, 6)}`
  const g = graph()
  await db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId: 's1', name: `Quy trình báo ${nWf}`, draft: g, createdBy: 'u1', status: 'on', runAs, alert })
  await db.insert(schema.workflowVersion).values({ id: `v-${id}`, orgId: 'o1', spaceId: 's1', workflowId: id, version: 1, graph: g, publishedBy: 'u1' })
  await db.update(schema.workflow).set({ currentVersionId: `v-${id}` }).where(eq(schema.workflow.id, id))
  return id
}
const run = (e: WorkflowEngine, w: string, runAs = 'u1') => e.start({ workflowId: w, mode: 'real', trigger: 'manual', input: {}, tainted: false, runAs })
const notes = (w: string) => db.select().from(schema.notification).where(and(eq(schema.notification.type, 'workflow.failing'), like(schema.notification.dedupeKey, `workflow-%:${w}%`)))
const tick = () => { clock = new Date(clock.getTime() + 1000) }
/** Người nhận của các thông báo vừa ghi hoặc mở lại ở lần chạy này (createdAt = đồng hồ hiện tại, đang mở). Không đóng gì cả. */
async function fired(w: string): Promise<string[]> {
  return (await notes(w)).filter((n) => !n.resolvedAt && n.createdAt.getTime() === clock.getTime()).map((n) => n.userId).sort()
}
const closeAll = (w: string) => db.update(schema.notification).set({ resolvedAt: clock }).where(and(like(schema.notification.dedupeKey, `workflow-%:${w}%`), isNull(schema.notification.resolvedAt)))
const nextBucket = () => { clock = new Date(Math.floor(clock.getTime() / BUCKET) * BUCKET + BUCKET) }
const setAlert = (w: string, alert: { mode: 'first' | 'every' | 'off'; userIds: string[] } | null) => db.update(schema.workflow).set({ alert }).where(eq(schema.workflow.id, w))

beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'lan@x.vn' }, { id: 'u2', name: 'Minh', email: 'minh@x.vn' }, { id: 'u3', name: 'Đã rời', email: 'u3@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }])
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
})
afterAll(async () => { vi.restoreAllMocks(); await end?.(); await t?.drop() })

test('first: báo ở lỗi 1 và 5, không ở 2-4 và 6; mặc định (alert rỗng) là first', async () => {
  for (const alert of [{ mode: 'first' as const, userIds: [] }, null]) {
    flag.fail = true
    const w = await mk(alert), e = engine()
    const seen: number[] = []
    for (let i = 0; i < 6; i++) { tick(); await run(e, w); seen.push((await fired(w)).length) }
    expect(seen).toEqual([1, 0, 0, 0, 1, 0])
  }
})

test('first: lỗi 5 vẫn báo dù thông báo lỗi 1 chưa ai đóng (mở lại, nội dung mới)', async () => {
  flag.fail = true
  const w = await mk({ mode: 'first', userIds: [] }), e = engine()
  for (let i = 0; i < 5; i++) await run(e, w)
  const n = await notes(w)
  expect(n).toHaveLength(1)
  expect(n[0]!.resolvedAt).toBeNull()
  expect(n[0]!.body).toContain('5')
})

test('first: lỗi, xong, lỗi thì báo lại', async () => {
  const w = await mk({ mode: 'first', userIds: [] }), e = engine()
  flag.fail = true; tick(); await run(e, w); expect(await fired(w)).toEqual(['u1'])
  flag.fail = false; tick(); expect((await run(e, w)).status).toBe('succeeded')
  flag.fail = true; tick(); await run(e, w); expect(await fired(w)).toEqual(['u1'])
})

test('every: hai lỗi trong 10 phút một tin; ô kế mở tin mới ghi số lần lỗi kể từ tin trước', async () => {
  flag.fail = true
  nextBucket()
  const w = await mk({ mode: 'every', userIds: [] }), e = engine()
  await run(e, w)
  clock = new Date(clock.getTime() + 60_000)
  await run(e, w)
  expect(await notes(w)).toHaveLength(1)
  const first = (await notes(w))[0]!
  expect(first.dedupeKey).toMatch(new RegExp(`^workflow-fail:${w}:\\d+$`))
  expect(first.body).not.toMatch(/\d+ lần/)
  nextBucket()
  await run(e, w)
  const all = await notes(w)
  expect(all).toHaveLength(2)
  const second = all.find((n) => n.id !== first.id)!
  expect(second.dedupeKey).not.toBe(first.dedupeKey)
  expect(second.body).toContain('2 lần')
})

test('every I1: lỗi, xong, lỗi cùng một ô vẫn một tin (tin đã đóng không mở lại); ô kế ghi "2 lần"', async () => {
  nextBucket()
  const w = await mk({ mode: 'every', userIds: [] }), e = engine()
  flag.fail = true; await run(e, w)
  flag.fail = false; tick(); await run(e, w)
  flag.fail = true; tick(); await run(e, w)
  const n = await notes(w)
  expect(n).toHaveLength(1)
  expect(n[0]!.resolvedAt).not.toBeNull()
  nextBucket()
  await run(e, w)
  const all = await notes(w)
  expect(all).toHaveLength(2)
  expect(all.find((x) => x.id !== n[0]!.id)!.body).toContain('2 lần')
})

test('every I2: không ghi số lần khi chưa có tin ở ô vừa trước (lỗi cũ trước khi bật, every -> off -> every)', async () => {
  flag.fail = true
  nextBucket()
  const w = await mk(null), e = engine()
  await run(e, w); await run(e, w); await run(e, w)
  await closeAll(w)
  await setAlert(w, { mode: 'every', userIds: [] })
  nextBucket()
  await run(e, w)
  const key1 = (await notes(w)).filter((n) => n.dedupeKey.startsWith('workflow-fail:'))
  expect(key1).toHaveLength(1)
  expect(key1[0]!.body).not.toMatch(/\d+ lần/)
  await setAlert(w, { mode: 'off', userIds: [] })
  nextBucket(); nextBucket()
  await run(e, w)
  await setAlert(w, { mode: 'every', userIds: [] })
  nextBucket(); nextBucket()
  await run(e, w)
  const last = (await notes(w)).filter((n) => n.dedupeKey.startsWith('workflow-fail:')).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0]!
  expect(last.body).not.toMatch(/\d+ lần/)
  // tin ở ô liền trước thì có đếm
  nextBucket()
  await run(e, w)
  const again = (await notes(w)).filter((n) => n.dedupeKey.startsWith('workflow-fail:')).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0]!
  expect(again.id).not.toBe(last.id)
  expect(again.body).toContain('Lần chạy vừa rồi')
})

test('every: hai lần chạy hỏng đồng thời trong một ô vẫn một tin', async () => {
  flag.fail = true
  nextBucket()
  const w = await mk({ mode: 'every', userIds: [] }), e = engine()
  await Promise.all([run(e, w), run(e, w)])
  expect(await notes(w)).toHaveLength(1)
  expect((await db.select().from(schema.workflow).where(eq(schema.workflow.id, w)))[0]!.failStreak).toBe(2)
})

test('first I3: luôn đóng khoá cũ rồi báo (lỗi 1 khi chuỗi về 0 mà tin cũ chưa đóng); xong thì đóng dù failStreak đã 0', async () => {
  flag.fail = true
  const w = await mk({ mode: 'first', userIds: [] }), e = engine()
  tick(); await run(e, w)
  expect(await fired(w)).toEqual(['u1'])
  await db.update(schema.workflow).set({ failStreak: 0 }).where(eq(schema.workflow.id, w))
  tick(); await run(e, w) // tin cũ chưa đóng, lỗi 1 của chuỗi mới vẫn hiện lại
  expect(await fired(w)).toEqual(['u1'])
  await db.update(schema.workflow).set({ failStreak: 0 }).where(eq(schema.workflow.id, w))
  flag.fail = false; tick(); await run(e, w)
  expect((await notes(w)).filter((n) => !n.resolvedAt)).toHaveLength(0)
})

test('off: không báo gì (kể cả lỗi thứ 5)', async () => {
  flag.fail = true
  const w = await mk({ mode: 'off', userIds: ['u2'] }), e = engine()
  for (let i = 0; i < 6; i++) await run(e, w)
  expect(await notes(w)).toEqual([])
})

test('người nhận: run_as và userIds còn trong space; người rời space hoặc run_as đã rời thì bỏ', async () => {
  flag.fail = true
  const w = await mk({ mode: 'first', userIds: ['u2', 'u3'] }), e = engine()
  tick(); await run(e, w)
  expect(await fired(w)).toEqual(['u1', 'u2'])
  await db.delete(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, 's1'), eq(schema.spaceMember.userId, 'u2')))
  try {
    const w2 = await mk({ mode: 'first', userIds: ['u2'] })
    tick(); await run(e, w2)
    expect(await fired(w2)).toEqual(['u1'])
    const w3 = await mk({ mode: 'first', userIds: ['u1'] }, 'u3')
    tick(); await run(e, w3, 'u3')
    expect(await fired(w3)).toEqual(['u1'])
  } finally {
    await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' })
  }
})

test('nội dung có tên workflow, tên bước, mã lỗi; không có lời lỗi hay dữ liệu khách', async () => {
  flag.fail = true
  const w = await mk({ mode: 'first', userIds: ['u2'] }), e = engine()
  await run(e, w)
  const n = await notes(w)
  expect(n).toHaveLength(2)
  for (const x of n) {
    const text = JSON.stringify([x.title, x.body, x.data, x.link])
    expect(text).toContain('Quy trình báo')
    expect(x.body).toContain('Gửi thư khách')
    expect(x.body).toContain('OTHER_ERROR')
    expect(text).not.toContain(SECRET)
    expect(x.link).toBe(`/app/workflow/${w}`)
  }
})

test('chạy thành công thì đóng thông báo của cả hai chế độ', async () => {
  for (const mode of ['first', 'every'] as const) {
    flag.fail = true
    const w = await mk({ mode, userIds: [] }), e = engine()
    await run(e, w)
    expect((await notes(w)).filter((n) => !n.resolvedAt)).toHaveLength(1)
    flag.fail = false
    await run(e, w)
    expect((await notes(w)).filter((n) => !n.resolvedAt)).toHaveLength(0)
  }
})

test('chạy thử không báo', async () => {
  flag.fail = true
  const w = await mk({ mode: 'every', userIds: [] }), e = engine()
  await e.start({ workflowId: w, mode: 'test', trigger: 'manual', input: {}, tainted: false, runAs: 'u1' })
  expect(await notes(w)).toEqual([])
})
