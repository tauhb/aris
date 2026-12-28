// NC24 Task 9: đồng ý ghi vào lần chạy: chạy tay theo người bấm trong lời gọi; kích hoạt tự động chụp đồng ý đã lưu; so lại run_as lúc dùng.
import { randomBytes, randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { consentCovers, createDb, newWrappedSpaceKey, notifyIn, parseConsent, runMigrations, schema, stableJson, writeSig, writesOf, type Db } from '@aris/db'
import type { Graph } from '@aris/contracts/workflows'
import { WorkflowEngine } from '../src/workflows/engine.ts'
import { canon } from '../src/workflows/approval-binding.ts'
import { workflowRoutes } from '../src/workflows/routes.ts'
import type { StepServices } from '../src/workflows/types.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, engine: WorkflowEngine, app: Hono
const svc = { notify: notifyIn, publicUrl: 'https://aris.test', linkSecret: randomBytes(32) } as unknown as StepServices
const S = (id: string, kind: string, name: string, config: unknown) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
const G = { steps: [S('s_trig0001', 'trigger.manual', 'Bắt đầu', { fields: [] }), S('s_wait0001', 'wait.link', 'Chờ', { hours: 24 }),
  S('s_call0001', 'connector.call', 'Ghi', { connectorId: 'cn1', via: { kind: 'mine' }, op: 'ghi', opKind: 'write', args: {} })],
edges: [{ from: 's_trig0001', port: 'next', to: 's_wait0001' }] } as unknown as Graph
const ITEMS = writesOf(G).map((w) => ({ key: w.key, sig: w.sig }))
const SIG = ITEMS[0]!.sig!
const call = { connectorId: 'cn1', via: { kind: 'mine' }, op: 'ghi' }

async function mkWf(consent: unknown) {
  const id = `w-${randomUUID().slice(0, 6)}`
  await db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId: 's1', name: 'Q', draft: G, createdBy: 'u1', status: 'on', runAs: 'u1', consent: consent as never })
  await db.insert(schema.workflowVersion).values({ id: `v-${id}`, orgId: 'o1', spaceId: 's1', workflowId: id, version: 1, graph: G, publishedBy: 'u1' })
  await db.update(schema.workflow).set({ currentVersionId: `v-${id}` }).where(eq(schema.workflow.id, id))
  return id
}
const post = async (body: unknown) => {
  const res = await app.request('/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const json = await res.json() as { runId: string }
  await engine.idle()
  return { status: res.status, json }
}
const runOf = async (id: string) => (await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, id)))[0]!

beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values(['u1', 'u2'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  engine = new WorkflowEngine({ db, master, svc, handlers: {} })
  app = workflowRoutes(engine, { db, master })
})
afterAll(async () => { vi.restoreAllMocks(); await end?.(); await t?.drop() })

test('chạy tay: đồng ý trong lời gọi ghi vào lần chạy theo người bấm; không gửi thì rỗng', async () => {
  const id = await mkWf(null)
  const a = await post({ workflowId: id, input: {}, runAs: 'u2', mode: 'real', trigger: 'manual', consent: ITEMS })
  expect(parseConsent((await runOf(a.json.runId)).consent)).toEqual({ userId: 'u2', items: ITEMS })
  const b = await post({ workflowId: id, input: {}, runAs: 'u2', mode: 'real', trigger: 'manual' })
  const rb = await runOf(b.json.runId)
  expect(parseConsent(rb.consent)).toEqual({ userId: 'u2', items: [] })
  expect(consentCovers(rb, call, SIG)).toBe(false)
})

test('người khác chạy tay không mượn đồng ý đã lưu của run_as; kích hoạt tự động dùng đồng ý đã lưu của đúng run_as', async () => {
  const id = await mkWf({ userId: 'u1', items: ITEMS })
  const other = await runOf((await post({ workflowId: id, input: {}, runAs: 'u2', mode: 'real', trigger: 'manual' })).json.runId)
  expect(consentCovers(other, call, SIG)).toBe(false)
  const auto = await runOf((await post({ workflowId: id, input: {}, runAs: 'u1', mode: 'real', trigger: 'form' })).json.runId)
  expect(consentCovers(auto, call, SIG)).toBe(true)
  // Đổi run_as sau khi chụp: đồng ý của người cũ không còn hiệu lực.
  expect(consentCovers({ ...auto, runAs: 'u2' }, call, SIG)).toBe(false)
})

test('canon (approval-binding), stable cũ của API và stableJson cho cùng kết quả trên 200 giá trị ngẫu nhiên', () => {
  // Bản `stable` cũ của apps/api/src/workflows/consent.ts, giữ làm chuẩn so sánh.
  const stable = (v: unknown): string => {
    if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`
    if (v && typeof v === 'object') return `{${Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => `${JSON.stringify(k)}:${stable(x)}`).join(',')}}`
    return JSON.stringify(v ?? null)
  }
  let seed = 123456789
  const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 }
  const keys = ['b', 'a', 'z', 'ê', 'k1', 'K', '', 'x y', '1', '10', '2', '0']
  const gen = (d: number): unknown => {
    const r = rnd()
    if (d > 3 || r < 0.35) return [null, true, false, 0, -1.5, 42, 'chữ', '', 'a"b\\c'][Math.floor(rnd() * 9)]
    if (r < 0.65) return Array.from({ length: Math.floor(rnd() * 4) }, () => gen(d + 1))
    return Object.fromEntries(Array.from({ length: Math.floor(rnd() * 4) }, () => [keys[Math.floor(rnd() * keys.length)]!, gen(d + 1)]))
  }
  for (let i = 0; i < 200; i++) {
    const v = gen(0)
    const a = stableJson(v)
    if (!/"\d+":/.test(a)) expect(a).toBe(stable(v)) // khoá giống số nguyên: JS đưa lên đầu, stable cũ không; hai bản mới phải khớp nhau
    expect(a).toBe(JSON.stringify(canon(v)) ?? 'null')
  }
})

test('khoá giống số nguyên xếp như canon (canon không đổi)', () => {
  const v = { b: 1, '10': 2, '2': 3, a: { '1': 1, x: 2, '0': 0 } }
  expect(stableJson(v)).toBe(JSON.stringify(canon(v)))
})

describe('chạy lại với cấu hình mới', () => {
  const call = (args: Record<string, unknown>) => S('s_call0002', 'connector.call', 'Ghi', { connectorId: 'cn1', via: { kind: 'mine' }, op: 'ghi', opKind: 'write', args })
  const H = (args: Record<string, unknown>) => ({ steps: [S('s_trig0001', 'trigger.manual', 'Bắt đầu', { fields: [] }), call(args)], edges: [{ from: 's_trig0001', port: 'next', to: 's_call0002' }] }) as unknown as Graph
  const failing = { kind: 'connector.call', run: async () => ({ error: { code: 'CONNECTOR_MISSING', message: 'chưa có kết nối' } }) } as never
  let eng: WorkflowEngine
  beforeAll(async () => { await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }) })

  async function failedRun(g0: Graph, consent: Array<{ key: string; sig: string | null }>) {
    const id = `w-${randomUUID().slice(0, 6)}`
    await db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId: 's1', name: 'Q', draft: g0, createdBy: 'u1', status: 'on', runAs: 'u1' })
    await db.insert(schema.workflowVersion).values({ id: `v-${id}`, orgId: 'o1', spaceId: 's1', workflowId: id, version: 1, graph: g0, publishedBy: 'u1' })
    await db.update(schema.workflow).set({ currentVersionId: `v-${id}` }).where(eq(schema.workflow.id, id))
    eng ??= new WorkflowEngine({ db, master, svc, handlers: { 'connector.call': failing } })
    const r = await eng.start({ workflowId: id, mode: 'real', trigger: 'manual', input: {}, tainted: false, runAs: 'u1', consent })
    await eng.idle()
    expect((await runOf(r.runId)).status).toBe('failed')
    return { runId: r.runId, id }
  }
  /** Xuất bản bản mới (phiên bản cũ giữ nguyên như thật) và đặt làm hiện hành. */
  const publishNew = async (id: string, g1: Graph) => {
    const vid = `v2-${id}`
    await db.insert(schema.workflowVersion).values({ id: vid, orgId: 'o1', spaceId: 's1', workflowId: id, version: 2, graph: g1, publishedBy: 'u1' })
    await db.update(schema.workflow).set({ currentVersionId: vid, draft: g1 }).where(eq(schema.workflow.id, id))
  }

  test('cấu hình mới có chữ ký chưa đồng ý: retryConsentNeeded trả thao tác kèm bước; chữ ký đã có thì không', async () => {
    const old = H({ to: 'a' })
    const { runId, id } = await failedRun(old, writesOf(old).map((w) => ({ key: w.key, sig: w.sig })))
    expect((await eng.retryConsentNeeded(runId)).writes).toEqual([]) // cấu hình không đổi
    const neu = H({ to: 'b' })
    await publishNew(id, neu)
    const need = await eng.retryConsentNeeded(runId)
    expect(need.writes).toEqual([expect.objectContaining({ stepId: 's_call0002', key: writesOf(neu)[0]!.key, sig: writesOf(neu)[0]!.sig })])
    expect(need.graph?.steps[0]).toMatchObject({ id: 's_call0002', config: { args: { to: 'b' } } })
    // đồng ý dạng cũ không phủ cấu hình mới
    const legacy = await failedRun(old, [])
    await db.update(schema.workflowRun).set({ consent: { userId: 'u1', keys: [writesOf(old)[0]!.key], versionId: `v-${legacy.id}` } }).where(eq(schema.workflowRun.id, legacy.runId))
    await publishNew(legacy.id, neu)
    expect((await eng.retryConsentNeeded(legacy.runId)).writes).toHaveLength(1)
  })

  test('đồng ý dạng cũ + đổi cấu hình + gọi thẳng engine.retry bị từ chối (INVALID kèm writes), cấu hình không đổi thì qua và dạng cũ thành mục có chữ ký', async () => {
    const old = H({ to: 'a' }), neu = H({ to: 'b' })
    const o = writesOf(old)[0]!, n2 = writesOf(neu)[0]!
    const legacyRun = async (g0: Graph) => {
      const r = await failedRun(g0, [])
      await db.update(schema.workflowRun).set({ consent: { userId: 'u1', keys: [o.key], versionId: `v-${r.id}` } }).where(eq(schema.workflowRun.id, r.runId))
      return r
    }
    const a = await legacyRun(old)
    await publishNew(a.id, neu)
    await expect(eng.retry(a.runId, { useCurrentConfig: true })).rejects.toMatchObject({ code: 'INVALID', data: { code: 'NEED_CONSENT', writes: [expect.objectContaining({ stepId: 's_call0002', sig: n2.sig })] } })
    expect((await runOf(a.runId)).status).toBe('failed') // không đổi gì
    const b = await legacyRun(old)
    await eng.retry(b.runId, { useCurrentConfig: true })
    await eng.idle()
    expect(parseConsent((await runOf(b.runId)).consent)?.items).toEqual([{ key: o.key, sig: o.sig }])
  })

  test('retry kèm đồng ý: thêm vào đồng ý của lần chạy, giữ mục cũ', async () => {
    const old = H({ to: 'a' }), neu = H({ to: 'b' })
    const o = writesOf(old)[0]!, n2 = writesOf(neu)[0]!
    const { runId, id } = await failedRun(old, [{ key: o.key, sig: o.sig }])
    await publishNew(id, neu)
    await eng.retry(runId, { useCurrentConfig: true, consent: [{ key: n2.key, sig: n2.sig }] })
    await eng.idle()
    expect(parseConsent((await runOf(runId)).consent)).toEqual({ userId: 'u1', items: [{ key: o.key, sig: o.sig }, { key: n2.key, sig: n2.sig }] })
    expect((await eng.retryConsentNeeded(runId)).writes).toEqual([])
  })
})
