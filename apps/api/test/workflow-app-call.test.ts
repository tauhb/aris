// NC25b Task 6: trang App gọi workflow, phần API (apps.runWorkflow, apps.workflows.*, workflows.setAppOutput). Runtime giả ghi lại lời gọi;
// lần chạy và kết quả dựng thẳng trong db. Phần runtime (ép nhiễm, chặn vòng, NEEDS_APPROVAL, chống trùng) ở apps/runtime/test/workflow-app-trigger.test.ts.
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { and, eq } from 'drizzle-orm'
import type { Graph } from '@aris/contracts/workflows'
import { getWorkflow, insertRun, insertStepRun, finishStepRun, publishVersion, schema } from '@aris/db'
import { RuntimeError } from '../src/runtime-client.ts'
import { appCallLimiters, appCallTiming } from '../src/workflows/app-call.ts'
import { createORPCClient } from '@orpc/client'
import { RPCLink } from '@orpc/client/fetch'
import type { ContractRouterClient } from '@orpc/contract'
import type { Contract } from '@aris/contracts'
import { startTestApi, type TestApi } from './helpers.ts'

type Rpc = ContractRouterClient<Contract>
/** Như trình duyệt gọi từ chính Aris: fetch cùng origin luôn kèm sec-fetch-site: same-origin. `site` null: không có header (công cụ ngoài trình duyệt). */
const rpcClient = (api: TestApi, cookie: string, site: string | null = 'same-origin'): Rpc => createORPCClient(new RPCLink({
  url: 'http://localhost:3100/rpc',
  headers: site ? { cookie, 'sec-fetch-site': site } : { cookie },
  fetch: (req) => api.request(new URL(req.url).pathname, { method: req.method, headers: req.headers, body: req.body, duplex: 'half' } as RequestInit),
}))
const cookies: Record<string, string> = {}
let api: TestApi
let a: Rpc, c: Rpc, d: Rpc, e: Rpc, x: Rpc
let aId: string, cId: string, eId: string, orgId: string, spaceId: string, botId: string, otherSpace: string
const sys = () => api.deps.systemDb
const master = () => api.deps.env.masterKey
const S = (id: string, kind: string, name: string, config: unknown) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
const CT = 's_ctrig001', RET = 's_ret00001'
const FIELDS = [{ key: 'khach', name: 'Khách', type: 'text', required: true }, { key: 'tien', name: 'Số tiền', type: 'number', required: false }]
const called = (): Graph => ({ steps: [S(CT, 'trigger.call', 'Được gọi', { fields: FIELDS }), S(RET, 'flow.return', 'Trả', { fields: [{ key: 'ma', name: 'Mã', value: 'BG-1' }] })], edges: [{ from: CT, port: 'next', to: RET }] }) as Graph
const manual = (): Graph => ({ steps: [S('s_trig0001', 'trigger.manual', 'Bấm', { fields: [] })], edges: [] }) as Graph

const rt: Array<[string, any]> = []
let reply: (op: string, body: any) => Promise<unknown> = async () => ({ runId: 'r-x', status: 'running' })
let n = 0
async function mkWorkflow(o: { graph?: Graph; on?: boolean; space?: string } = {}) {
  const { id } = await a.workflows.create({ spaceId: o.space ?? spaceId, name: `Báo giá ${++n}`, graph: o.graph ?? called() })
  await a.workflows.publish({ id })
  await sys().update(schema.workflow).set({ status: o.on === false ? 'off' : 'on', runAs: aId }).where(eq(schema.workflow.id, id))
  return id
}
let nP = 0
async function mkPage(bot = botId) {
  const p = await sys().transaction((tx) => publishVersion(tx, master(), { botId: bot, slug: `bao-gia-${++nP}`, title: 'Báo giá nhanh', html: '<p>x</p>', assets: [], runId: null, userId: null }))
  const [row] = await sys().select().from(schema.appPage).where(eq(schema.appPage.id, p.pageId))
  return { pageId: p.pageId, versionId: row!.latestVersionId! }
}
/** Trang có bản v1 và v2; gắn workflow với mã. */
async function linked(o: { graph?: Graph; on?: boolean } = {}) {
  const wid = await mkWorkflow(o)
  const pg = await mkPage()
  await a.apps.workflows.link({ pageId: pg.pageId, workflowId: wid, key: 'gui-bao-gia' })
  return { wid, ...pg }
}
let rq = 0
const reqId = () => `req-${Date.now()}-${++rq}`
const run = (client: Rpc, p: { pageId: string; versionId: string }, o: { key?: string; inputs?: Record<string, string | number | boolean>; requestId?: string } = {}) =>
  client.apps.runWorkflow({ pageId: p.pageId, versionId: p.versionId, key: o.key ?? 'gui-bao-gia', inputs: o.inputs ?? { khach: 'Nội thất An Cư', tien: 12500000 }, requestId: o.requestId ?? reqId() })
const codeOf = (p: Promise<unknown>) => p.then(() => 'OK', (e: { code?: string; data?: { code?: string } }) => `${e.code}:${e.data?.code}`)
const starts = () => rt.filter(([op]) => op === 'start')
const audits = async (id: string) => (await sys().select().from(schema.auditEvent).where(and(eq(schema.auditEvent.orgId, orgId), eq(schema.auditEvent.targetId, id)))).map((r) => [r.action, r.detail])
/** Lần chạy thật của workflow trong db (runtime giả trả mã này), có bước Trả kết quả xong khi `done`. */
async function realRun(wid: string, o: { done?: boolean } = {}) {
  return sys().transaction(async (tx) => {
    const w = await getWorkflow(tx, wid)
    const r = await insertRun(tx, master(), { workflow: w, versionId: w.currentVersionId, graphSnapshot: null, mode: 'real', trigger: 'app', input: {}, tainted: true, runAs: aId, status: 'running', triggeredBy: cId })
    if (o.done) {
      const s = await insertStepRun(tx, master(), { run: r, stepId: RET, input: {} })
      await finishStepRun(tx, master(), { stepRun: s, status: 'succeeded', output: { ma: 'BG-1' }, now: new Date() })
      await tx.update(schema.workflowRun).set({ status: 'succeeded' }).where(eq(schema.workflowRun.id, r.id))
    }
    return r.id
  })
}

beforeAll(async () => {
  api = await startTestApi()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  api.deps.runtime.workflows = async (op, body) => { rt.push([op, body]); return reply(op, body) as never }
  cookies.a = await api.signUp('a@anphat.vn', 'Thu Hà'); a = rpcClient(api, cookies.a)
  const me = await a.me.get(); aId = me.user.id; orgId = me.org.id
  await a.members.invite({ email: 'c@anphat.vn', role: 'member' })
  await a.members.invite({ email: 'd@anphat.vn', role: 'member' })
  await a.members.invite({ email: 'e@anphat.vn', role: 'member' })
  cookies.c = await api.signUp('c@anphat.vn', 'Bảo'); c = rpcClient(api, cookies.c)
  d = rpcClient(api, await api.signUp('d@anphat.vn', 'Dũng'))
  e = rpcClient(api, await api.signUp('e@anphat.vn', 'Lan'))
  x = rpcClient(api, await api.signUp('x@khac.vn', 'Người ngoài'))
  cId = (await c.me.get()).user.id; eId = (await e.me.get()).user.id
  spaceId = (await a.spaces.create({ name: 'Kinh doanh', userIds: [cId, eId] })).id
  otherSpace = (await a.spaces.create({ name: 'Kế toán' })).id
  botId = (await a.bots.create({ spaceId, name: 'Tín' })).id
})
afterAll(async () => { vi.restoreAllMocks(); await api?.close() })
beforeEach(() => { rt.length = 0; reply = async () => ({ runId: 'r-x', status: 'running' }) })

test('gắn: chỉ người điều khiển bot của trang; chỉ quy trình Được gọi cùng space; danh sách cho thành viên kèm trường và người bật; bỏ gắn; nhật ký', async () => {
  const wid = await mkWorkflow()
  const man = await mkWorkflow({ graph: manual() })
  const foreign = await mkWorkflow({ space: otherSpace })
  const pg = await mkPage()
  // Thành viên space không điều khiển bot (Bảo) không gắn được; người ngoài space không thấy trang.
  expect(await codeOf(c.apps.workflows.link({ pageId: pg.pageId, workflowId: wid, key: 'gui-bao-gia' }))).toBe('FORBIDDEN:undefined')
  expect(await codeOf(d.apps.workflows.link({ pageId: pg.pageId, workflowId: wid, key: 'gui-bao-gia' }))).toBe('NOT_FOUND:undefined')
  expect(await codeOf(a.apps.workflows.link({ pageId: pg.pageId, workflowId: man, key: 'tay' }))).toMatch(/^BAD_REQUEST/)
  expect(await codeOf(a.apps.workflows.link({ pageId: pg.pageId, workflowId: foreign, key: 'khac' }))).toMatch(/^NOT_FOUND/)
  await expect(a.apps.workflows.link({ pageId: pg.pageId, workflowId: wid, key: 'Sai Ma' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await a.apps.workflows.link({ pageId: pg.pageId, workflowId: wid, key: 'gui-bao-gia' })
  const seen = await c.apps.workflows.list({ pageId: pg.pageId })
  expect(seen).toMatchObject({ canLink: false, candidates: [] })
  expect(seen.items).toEqual([{ workflowId: wid, key: 'gui-bao-gia', name: expect.stringMatching(/^Báo giá/), callable: true, runAsName: 'Thu Hà', output: false,
    fields: [{ key: 'khach', name: 'Khách', type: 'text', required: true }, { key: 'tien', name: 'Số tiền', type: 'number', required: false }] }])
  const mine = await a.apps.workflows.list({ pageId: pg.pageId })
  expect(mine.canLink).toBe(true)
  expect(mine.candidates.map((w) => w.id)).not.toContain(man)
  expect(mine.candidates.map((w) => w.id)).not.toContain(wid)
  await expect(d.apps.workflows.list({ pageId: pg.pageId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  // Chi tiết workflow thấy trang đang gắn.
  expect((await a.workflows.get({ id: wid })).appPages).toEqual([{ pageId: pg.pageId, title: 'Báo giá nhanh', key: 'gui-bao-gia' }])
  await a.apps.workflows.unlink({ pageId: pg.pageId, workflowId: wid })
  expect((await a.apps.workflows.list({ pageId: pg.pageId })).items).toEqual([])
  expect((await audits(wid)).map(([k]) => k)).toEqual(expect.arrayContaining(['workflows.app_link', 'workflows.app_unlink']))
})

test('chạy: dưới người bật, ghi người bấm, nhiễm, mã chống trùng theo người và requestId; nhật ký có trang; output tắt thì không trả', async () => {
  const p = await linked()
  const id = reqId()
  expect(await run(c, p, { requestId: id })).toEqual({ runId: 'r-x', status: 'running' })
  expect(starts()).toEqual([['start', { workflowId: p.wid, mode: 'real', trigger: 'app', input: { khach: 'Nội thất An Cư', tien: 12500000 }, runAs: aId, triggeredBy: cId, tainted: true, dedupeKey: `app:${cId}:${id}` }]])
  expect(await audits(p.wid)).toContainEqual(['workflows.run', { runId: 'r-x', via: 'app', pageId: p.pageId }])
  // Bấm hai lần: cùng requestId đi cùng mã chống trùng (runtime trả lần chạy cũ, không ghi nhật ký lần hai).
  reply = async () => ({ runId: 'r-x', status: 'running', dup: true })
  await run(c, p, { requestId: id })
  expect(starts()[1]![1].dedupeKey).toBe(`app:${cId}:${id}`)
  expect((await audits(p.wid)).filter(([k]) => k === 'workflows.run')).toHaveLength(1)
  // Lần chạy đã xong và có kết quả, nhưng workflow chưa bật "Cho trang đọc kết quả": không trả output.
  const rid = await realRun(p.wid, { done: true })
  reply = async () => ({ runId: rid, status: 'succeeded' })
  expect(await run(c, p)).toEqual({ runId: rid, status: 'succeeded' })
})

test('output: bật "Cho trang đọc kết quả" thì trả kết quả của Trả kết quả khi xong trong thời gian chờ; quá thời gian thì chỉ mã và trạng thái', async () => {
  const p = await linked()
  await a.workflows.setAppOutput({ id: p.wid, on: true })
  expect((await a.workflows.get({ id: p.wid })).appOutput).toBe(true)
  expect(await audits(p.wid)).toContainEqual(['workflows.app_output', { on: true }])
  const done = await realRun(p.wid, { done: true })
  reply = async () => ({ runId: done, status: 'running' })
  expect(await run(c, p)).toEqual({ runId: done, status: 'succeeded', output: { ma: 'BG-1' } })
  const slow = await realRun(p.wid)
  reply = async () => ({ runId: slow, status: 'running' })
  const old = { ...appCallTiming }
  Object.assign(appCallTiming, { waitMs: 300, pollMs: 50 })
  try { expect(await run(c, p)).toEqual({ runId: slow, status: 'running' }) } finally { Object.assign(appCallTiming, old) }
  // Người ngoài space không tắt/bật được.
  await expect(d.workflows.setAppOutput({ id: p.wid, on: false })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('từ chối bằng mã, không gọi runtime: người ngoài space hay công ty → NOT_FOUND; mã chưa gắn; bản cũ; trang lưu trữ; workflow tắt hay không còn Được gọi', async () => {
  const p = await linked()
  expect(await codeOf(run(d, p))).toBe('NOT_FOUND:KHONG_THAY')
  expect(await codeOf(run(x, p))).toBe('NOT_FOUND:KHONG_THAY')
  expect(await codeOf(run(c, p, { key: 'chua-gan' }))).toBe('NOT_FOUND:KHONG_GAN')
  // Bot viết bản mới: bản đang xem (v1) thành bản cũ; ghim v1 lên link thì gọi lại được.
  await sys().transaction((tx) => publishVersion(tx, master(), { botId, slug: `bao-gia-${nP}`, title: 'Báo giá nhanh', html: '<p>v2</p>', assets: [], runId: null, userId: null }))
  expect(await codeOf(run(c, p))).toBe('CONFLICT:BAN_CU')
  await a.apps.pin({ pageId: p.pageId, n: 1 })
  expect(await codeOf(run(c, p))).toBe('OK')
  rt.length = 0
  await sys().update(schema.workflow).set({ status: 'off' }).where(eq(schema.workflow.id, p.wid))
  expect(await codeOf(run(c, p))).toBe('CONFLICT:DANG_TAT')
  await sys().update(schema.workflow).set({ status: 'on' }).where(eq(schema.workflow.id, p.wid))
  // Bản mới của workflow đổi sang chạy tay: không còn gọi được.
  const [w] = await sys().select().from(schema.workflow).where(eq(schema.workflow.id, p.wid))
  await a.workflows.saveDraft({ id: p.wid, graph: manual(), revision: w!.draftRevision })
  await a.workflows.publish({ id: p.wid })
  await sys().update(schema.workflow).set({ status: 'on' }).where(eq(schema.workflow.id, p.wid))
  expect(await codeOf(run(c, p))).toBe('CONFLICT:DANG_TAT')
  const q = await linked()
  await a.apps.archive({ pageId: q.pageId })
  expect(await codeOf(run(a, q))).toBe('NOT_FOUND:KHONG_THAY')
  expect(starts()).toEqual([])
})

test('người bật rời space: từ chối rõ NGUOI_BAT_ROI, không gọi runtime', async () => {
  const p = await linked()
  await sys().update(schema.workflow).set({ runAs: cId }).where(eq(schema.workflow.id, p.wid))
  await sys().delete(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, spaceId), eq(schema.spaceMember.userId, cId)))
  try {
    expect(await codeOf(run(a, p))).toBe('FORBIDDEN:NGUOI_BAT_ROI')
    expect((await a.apps.workflows.list({ pageId: p.pageId })).items[0]).toMatchObject({ callable: false, runAsName: null })
  } finally {
    await sys().insert(schema.spaceMember).values({ spaceId, userId: cId, orgId, role: 'member' })
  }
  expect(starts()).toEqual([])
})

test('lỗi runtime thành mã: đầu vào sai → DAU_VAO_SAI, quá trần giờ của workflow → QUA_TRAN, lỗi lạ → LOI không lộ chi tiết', async () => {
  const p = await linked()
  // Đầu vào sai nhận bằng trường riêng của runtime (reason 'input'), không theo lời.
  reply = async () => { throw new RuntimeError('INVALID', 'lời bất kỳ', 400, 'input') }
  expect(await codeOf(run(c, p, { inputs: { la: 'x' } }))).toBe('BAD_REQUEST:DAU_VAO_SAI')
  reply = async () => { throw new RuntimeError('INVALID', 'Dữ liệu trang gửi không khớp các trường của quy trình', 400) }
  expect(await codeOf(run(c, p))).toBe('CONFLICT:DANG_TAT')
  reply = async () => { throw new RuntimeError('LIMIT', 'Quy trình đã chạy 200 lần trong một giờ', 400) }
  expect(await codeOf(run(c, p))).toBe('TOO_MANY_REQUESTS:QUA_TRAN')
  reply = async () => { throw new Error('ECONNREFUSED 10.0.0.7') }
  const e = await run(c, p).catch((err: { message: string; data?: { code?: string } }) => err)
  expect(e).toMatchObject({ data: { code: 'LOI' } })
  expect(String((e as { message: string }).message)).not.toContain('10.0.0.7')
  // Đầu vào quá 16 KB: từ chối trước khi gọi runtime.
  rt.length = 0
  expect(await codeOf(run(c, p, { inputs: { khach: 'x'.repeat(17 * 1024) } }))).toBe('BAD_REQUEST:DAU_VAO_SAI')
  expect(starts()).toEqual([])
})

test('trần: 10 lần/phút/người, 60 lần/giờ/trang (bộ đếm sẵn có)', async () => {
  const p = await linked()
  for (let i = 0; i < 10; i++) expect(await codeOf(run(a, p))).toBe('OK')
  expect(await codeOf(run(a, p))).toBe('TOO_MANY_REQUESTS:QUA_TRAN')
  expect(starts()).toHaveLength(10)
  // Người khác vẫn gọi được tới khi trang hết trần giờ.
  const q = await linked()
  const lim = appCallLimiters(api.deps)
  for (let i = 0; i < 60; i++) lim.page(q.pageId)
  expect(await codeOf(run(e, q))).toBe('TOO_MANY_REQUESTS:QUA_TRAN')
  expect(await codeOf(run(e, p))).toBe('OK')
})

test('CSRF: gọi quy trình, gắn, bỏ gắn, bật đọc kết quả: sec-fetch-site có mặt mà khác same-origin → FORBIDDEN, không gọi runtime, không đổi gì; thiếu header (http trên IP LAN, Safari cũ) thì cho qua như kb-upload', async () => {
  const p = await linked()
  const q = await mkWorkflow()
  for (const site of ['same-site', 'cross-site', 'none']) {
    const ca = rpcClient(api, cookies.a!, site), cc = rpcClient(api, cookies.c!, site)
    expect(await codeOf(run(cc, p))).toBe('FORBIDDEN:LOI')
    expect(await codeOf(ca.apps.workflows.link({ pageId: p.pageId, workflowId: q, key: 'khac' }))).toMatch(/^FORBIDDEN:/)
    expect(await codeOf(ca.apps.workflows.unlink({ pageId: p.pageId, workflowId: p.wid }))).toMatch(/^FORBIDDEN:/)
    expect(await codeOf(ca.workflows.setAppOutput({ id: p.wid, on: true }))).toMatch(/^FORBIDDEN:/)
    // Đọc danh sách không ghi gì: không chặn.
    expect((await ca.apps.workflows.list({ pageId: p.pageId })).items).toHaveLength(1)
  }
  expect(starts()).toEqual([])
  expect((await a.apps.workflows.list({ pageId: p.pageId })).items.map((l) => l.key)).toEqual(['gui-bao-gia'])
  expect((await a.workflows.get({ id: p.wid })).appOutput).toBe(false)
  expect(await codeOf(run(e, p))).toBe('OK')
  // Không có header: cho qua (không phân biệt được với trình duyệt không gửi header).
  const bare = rpcClient(api, cookies.a!, null)
  expect(await codeOf(bare.workflows.setAppOutput({ id: p.wid, on: true }))).toBe('OK')
  expect(await codeOf(bare.apps.workflows.link({ pageId: p.pageId, workflowId: q, key: 'khac' }))).toBe('OK')
})

test('"Cho trang đọc kết quả": chỉ người bật hoặc chủ, quản trị space bật được; tắt thì thành viên nào cũng được', async () => {
  const p = await linked()
  // Người bật là a (chủ space). Thành viên c không phải người bật: không bật được.
  await expect(c.workflows.setAppOutput({ id: p.wid, on: true })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect((await a.workflows.get({ id: p.wid })).appOutput).toBe(false)
  await a.workflows.setAppOutput({ id: p.wid, on: true })
  // Tắt: c được.
  await c.workflows.setAppOutput({ id: p.wid, on: false })
  expect((await a.workflows.get({ id: p.wid })).appOutput).toBe(false)
  // c là người bật: c bật được; e (thành viên thường) thì không; quản trị space thì được.
  await sys().update(schema.workflow).set({ runAs: cId }).where(eq(schema.workflow.id, p.wid))
  await c.workflows.setAppOutput({ id: p.wid, on: true })
  await e.workflows.setAppOutput({ id: p.wid, on: false })
  await expect(e.workflows.setAppOutput({ id: p.wid, on: true })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await sys().update(schema.spaceMember).set({ role: 'admin' }).where(and(eq(schema.spaceMember.spaceId, spaceId), eq(schema.spaceMember.userId, eId)))
  try { await e.workflows.setAppOutput({ id: p.wid, on: true }) } finally {
    await sys().update(schema.spaceMember).set({ role: 'member' }).where(and(eq(schema.spaceMember.spaceId, spaceId), eq(schema.spaceMember.userId, eId)))
  }
  expect((await a.workflows.get({ id: p.wid })).appOutput).toBe(true)
})

test('xuất bản làm đổi người bật (run_as) thì tắt "Cho trang đọc kết quả"; cùng người bật xuất bản lại thì giữ', async () => {
  const p = await linked()
  await a.workflows.setAppOutput({ id: p.wid, on: true })
  // a (người bật) xuất bản lại: vẫn bật.
  await a.workflows.publish({ id: p.wid })
  expect((await a.workflows.get({ id: p.wid })).appOutput).toBe(true)
  // c xuất bản bản mới khi đang bật: c thành người bật, chưa chọn cho trang đọc kết quả chạy bằng kết nối của mình.
  const [w] = await sys().select().from(schema.workflow).where(eq(schema.workflow.id, p.wid))
  await c.workflows.saveDraft({ id: p.wid, graph: called(), revision: w!.draftRevision })
  await c.workflows.publish({ id: p.wid })
  const [after] = await sys().select().from(schema.workflow).where(eq(schema.workflow.id, p.wid))
  expect(after!.runAs).toBe(cId)
  expect(after!.appOutput).toBe(false)
})

test('người khác bật lại workflow (thành người bật) thì tắt "Cho trang đọc kết quả"; người bật cũ bật lại thì giữ', async () => {
  const p = await linked()
  await a.workflows.setAppOutput({ id: p.wid, on: true })
  await a.workflows.disable({ id: p.wid })
  await a.workflows.enable({ id: p.wid })
  expect((await a.workflows.get({ id: p.wid })).appOutput).toBe(true)
  await a.workflows.disable({ id: p.wid })
  await c.workflows.enable({ id: p.wid })
  const [w] = await sys().select().from(schema.workflow).where(eq(schema.workflow.id, p.wid))
  expect(w!.runAs).toBe(cId)
  expect(w!.appOutput).toBe(false)
})
