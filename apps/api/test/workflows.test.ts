// NC19 Task 18: RPC workflows.* (workflow, nháp, ghim, phiên bản, bật tắt) và các chỗ liên quan routine ẩn, gỡ người.
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { and, eq, isNull, sql } from 'drizzle-orm'
import type { Graph } from '@aris/contracts/workflows'
import { columnUsage, createApproval, disableWorkflowsOfPerson, getWorkflow, insertRun, insertStepRun, schema } from '@aris/db'
import { retryDeadlock } from '../src/workflows/rpc.ts'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

type Rpc = ReturnType<typeof rpcClient>
let api: TestApi
let a: Rpc, c: Rpc, e: Rpc, d: Rpc, x: Rpc
let aId: string, cId: string, eId: string, orgId: string, spaceId: string, otherSpaceId: string, botId: string
const sys = () => api.deps.systemDb
const master = () => api.deps.env.masterKey
let n = 0

const S = (id: string, kind: string, name: string, config: unknown) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
const sched = (extra: unknown[] = [], edges: unknown[] = []): Graph => ({
  steps: [S('s_trig0001', 'trigger.schedule', 'Lịch', { schedule: { kind: 'schedule', every: 'day', at: '07:00' }, timezone: 'Asia/Ho_Chi_Minh' }),
    S('s_send0001', 'send.message', 'Báo', { to: 'member', userIds: [aId], text: 'Chào' }), ...extra],
  edges: [{ from: 's_trig0001', port: 'next', to: 's_send0001' }, ...edges],
}) as Graph
const manual = (extra: unknown[] = [], edges: unknown[] = []): Graph => ({
  steps: [S('s_trig0001', 'trigger.manual', 'Bắt đầu', { fields: [] }), ...extra],
  edges: [...edges],
}) as Graph
const after = (id: string, port = 'next') => ({ from: 's_trig0001', port, to: id })

/** Tạo workflow (nháp theo đồ) và xuất bản. */
async function mk(client: Rpc, graph: Graph, o: { publish?: boolean; name?: string } = {}) {
  const name = o.name ?? `Quy trình ${++n}`
  const { id } = await client.workflows.create({ spaceId, name, graph })
  if (o.publish !== false) await client.workflows.publish({ id })
  return { id, name }
}
const hidden = async (workflowId: string) => (await sys().select().from(schema.routine).where(and(eq(schema.routine.workflowId, workflowId), isNull(schema.routine.archivedAt))))[0]
const audits = async (targetId: string) => (await sys().select().from(schema.auditEvent).where(and(eq(schema.auditEvent.orgId, orgId), eq(schema.auditEvent.targetId, targetId)))).map((r) => r.action).sort()
const mkRun = (workflowId: string, runAs: string, status: 'queued' | 'running') => sys().transaction(async (tx) => insertRun(tx, master(), {
  workflow: await getWorkflow(tx, workflowId), versionId: null, graphSnapshot: sched(), mode: 'real', trigger: 'manual', input: {}, tainted: false, runAs, status }))
const callsOf = (op: string) => runtimeCalls(api).filter(([k]) => k === `workflows.${op}`)

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  const me = await a.me.get(); aId = me.user.id; orgId = me.org.id
  await a.members.invite({ email: 'c@anphat.vn', role: 'member' })
  await a.members.invite({ email: 'e@anphat.vn', role: 'member' })
  await a.members.invite({ email: 'd@anphat.vn', role: 'member' })
  c = rpcClient(api, await api.signUp('c@anphat.vn', 'Bảo'))
  e = rpcClient(api, await api.signUp('e@anphat.vn', 'Chị Lan'))
  d = rpcClient(api, await api.signUp('d@anphat.vn', 'Dũng'))
  x = rpcClient(api, await api.signUp('x@khac.vn', 'Người ngoài'))
  cId = (await c.me.get()).user.id; eId = (await e.me.get()).user.id
  spaceId = (await a.spaces.create({ name: 'Phòng Kho', userIds: [cId, eId] })).id
  otherSpaceId = (await a.spaces.create({ name: 'Phòng Khác' })).id
  await sys().update(schema.spaceMember).set({ role: 'admin' }).where(and(eq(schema.spaceMember.spaceId, spaceId), eq(schema.spaceMember.userId, eId)))
  botId = (await a.bots.create({ spaceId, name: 'Kho nhập' })).id
})
afterAll(async () => { await api?.close() })

test('tạo, liệt kê, lấy; nháp mặc định có kích hoạt thủ công; audit workflows.create', async () => {
  const { id } = await a.workflows.create({ spaceId, name: '  Nhắc hàng  ' })
  const list = await a.workflows.list({ spaceId })
  expect(list.find((w) => w.id === id)).toMatchObject({ name: 'Nhắc hàng', status: 'draft', triggerKind: 'trigger.manual', lastRun: null, runs7d: 0, archivedAt: null })
  const w = await a.workflows.get({ id })
  expect(w).toMatchObject({ id, spaceId, name: 'Nhắc hàng', description: null, status: 'draft', draftRevision: 1, pins: {}, currentVersion: null, runAs: null, createdBy: aId, canDelete: true, trigger: { webhookUrl: null, formUrl: null, routineId: null } })
  expect(w.draft.steps).toHaveLength(1)
  expect(w.draft.steps[0]!.kind).toBe('trigger.manual')
  // thành viên thường thấy nhưng không xoá được
  expect((await c.workflows.get({ id })).canDelete).toBe(false)
  expect((await e.workflows.get({ id })).canDelete).toBe(true)
  expect(await audits(id)).toEqual(['workflows.create'])
  await a.workflows.rename({ id, name: 'Nhắc hàng 2', description: 'Mỗi sáng' })
  expect(await a.workflows.get({ id })).toMatchObject({ name: 'Nhắc hàng 2', description: 'Mỗi sáng' })
  await expect(a.workflows.create({ spaceId, name: 'Quá dài'.repeat(40) })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('người không thuộc space nhận NOT_FOUND y hệt id không tồn tại', async () => {
  const { id } = await a.workflows.create({ spaceId, name: 'Riêng Phòng Kho' })
  // d cùng công ty nhưng ngoài space; x khác công ty
  for (const who of [d, x]) {
    await expect(who.workflows.get({ id })).rejects.toMatchObject({ code: 'NOT_FOUND', message: expect.stringMatching(/Không tìm thấy/) })
    await expect(who.workflows.saveDraft({ id, graph: manual(), revision: 1 })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(who.workflows.savePins({ id, pins: {} })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(who.workflows.publish({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(who.workflows.enable({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(who.workflows.disable({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(who.workflows.archive({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(who.workflows.rename({ id, name: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(who.workflows.rotateKey({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(who.workflows.rotateForm({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(who.workflows.delete({ id, confirmName: 'Riêng Phòng Kho' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(who.workflows.versions.list({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(who.workflows.list({ spaceId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(who.workflows.create({ spaceId, name: 'Lén' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  }
  const missing = await d.workflows.get({ id: 'khong-co' }).catch((err) => err)
  const hidden_ = await d.workflows.get({ id }).catch((err) => err)
  expect([hidden_.code, hidden_.message]).toEqual([missing.code, missing.message])
  // còn nguyên cho người trong space
  await expect(a.workflows.get({ id })).resolves.toMatchObject({ id })
})

test('saveDraft: revision lệch → CONFLICT data.code STALE; revision tăng; savePins giải mã và giới hạn', async () => {
  const { id } = await a.workflows.create({ spaceId, name: 'Nháp' })
  const g = sched()
  expect(await a.workflows.saveDraft({ id, graph: g, revision: 1 })).toEqual({ revision: 2 })
  await expect(c.workflows.saveDraft({ id, graph: g, revision: 1 })).rejects.toMatchObject({ code: 'CONFLICT', data: { code: 'STALE' } })
  expect(await c.workflows.saveDraft({ id, graph: g, revision: 2 })).toEqual({ revision: 3 })
  // Nháp được phép dở dang nhưng phải là đồ hợp lệ về dạng
  await expect(a.workflows.saveDraft({ id, graph: { steps: [{ id: 'sai' }], edges: [] } as never, revision: 3 })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await a.workflows.savePins({ id, pins: { s_trig0001: { a: 1 }, s_khong_co: { b: 2 } } })
  const w = await a.workflows.get({ id })
  expect(w.pins).toEqual({ s_trig0001: { a: 1 } })
  expect(w.draftRevision).toBe(3)
  // ghim lưu dạng mã hoá, không lộ chữ rõ trong cột
  const [row] = await sys().select({ p: schema.workflow.draftPins }).from(schema.workflow).where(eq(schema.workflow.id, id))
  expect(row!.p).not.toContain('"a"')
  // 64 KB mỗi bước
  await expect(a.workflows.savePins({ id, pins: { s_trig0001: { big: 'x'.repeat(70 * 1024) } } })).rejects.toMatchObject({ code: 'BAD_REQUEST', data: { code: 'LIMIT' } })
  // quá nhiều khoá
  const many = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`s_${String(i).padStart(8, '0')}`, 1]))
  await expect(a.workflows.savePins({ id, pins: many })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('publish đồ lỗi → BAD_REQUEST data.issues; đồ tốt → phiên bản 1, 2; versions list/get/restoreToDraft', async () => {
  const bad = await a.workflows.create({ spaceId, name: 'Đồ lỗi', graph: { steps: [S('s_send0001', 'send.message', 'Báo', { to: 'member', userIds: [aId], text: 'x' })], edges: [] } as Graph })
  const err = await a.workflows.publish({ id: bad.id }).catch((r) => r)
  expect(err).toMatchObject({ code: 'BAD_REQUEST', data: { code: 'INVALID', issues: expect.arrayContaining([expect.objectContaining({ code: 'MISSING_TRIGGER' })]) } })
  const { id } = await mk(a, sched(), { publish: false })
  const p1 = await a.workflows.publish({ id, note: 'Bản đầu' })
  expect(p1).toMatchObject({ version: 1, webhookKey: null })
  const p2 = await c.workflows.publish({ id })
  expect(p2.version).toBe(2)
  const vs = await a.workflows.versions.list({ id })
  expect(vs.map((v) => [v.version, v.note, v.publishedBy.name])).toEqual([[2, null, 'Bảo'], [1, 'Bản đầu', 'Minh Anh']])
  const v1 = await a.workflows.versions.get({ versionId: p1.versionId })
  expect(v1).toMatchObject({ version: 1, note: 'Bản đầu' })
  expect(v1.graph.steps.length).toBe(2)
  const w = await a.workflows.get({ id })
  expect(w.currentVersion).toMatchObject({ id: p2.versionId, version: 2 })
  // khôi phục bản 1 vào nháp
  await a.workflows.saveDraft({ id, graph: manual(), revision: w.draftRevision })
  const rev = (await a.workflows.get({ id })).draftRevision
  await expect(a.workflows.versions.restoreToDraft({ id, versionId: p1.versionId, revision: rev - 1 })).rejects.toMatchObject({ code: 'CONFLICT', data: { code: 'STALE' } })
  expect(await a.workflows.versions.restoreToDraft({ id, versionId: p1.versionId, revision: rev })).toEqual({ revision: rev + 1 })
  expect((await a.workflows.get({ id })).draft.steps.map((s) => s.kind)).toEqual(['trigger.schedule', 'send.message'])
  // phiên bản của workflow khác không khôi phục vào đây được; ngoài space không đọc được
  const other = await mk(a, sched())
  await expect(a.workflows.versions.restoreToDraft({ id: other.id, versionId: p1.versionId, revision: 1 })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(d.workflows.versions.get({ versionId: p1.versionId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await audits(id)).toEqual(['workflows.create', 'workflows.publish', 'workflows.publish'])
})

test('enable lịch: có routine ẩn; không hiện trong routines.list và mọi API routine thường; disable tắt routine', async () => {
  const { id } = await mk(a, sched())
  const off = await a.workflows.get({ id })
  expect(off.status).toBe('draft')
  expect(await a.workflows.enable({ id })).toEqual({ ok: true, webhookKey: null })
  const r = (await hidden(id))!
  expect(r).toMatchObject({ kind: 'workflow', enabled: true, createdBy: `user:${aId}` })
  const w = await a.workflows.get({ id })
  expect(w).toMatchObject({ status: 'on', runAs: { id: aId, name: 'Minh Anh' }, trigger: { routineId: r.id, webhookUrl: null, formUrl: null } })
  expect((await a.routines.list({ botId })).items.map((i) => i.id)).not.toContain(r.id)
  expect((await a.routines.list({ spaceId })).items.map((i) => i.id)).not.toContain(r.id)
  await expect(a.routines.get({ id: r.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(a.routines.update({ id: r.id, name: 'đổi' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(a.routines.setEnabled({ id: r.id, enabled: false })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(a.routines.runNow({ id: r.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(a.routines.rotateKey({ id: r.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(a.routines.runs({ id: r.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(a.routines.delete({ id: r.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect((await hidden(id))!.archivedAt).toBeNull()
  // người bật khác thì runAs đổi theo người bật
  await c.workflows.enable({ id })
  expect((await a.workflows.get({ id })).runAs).toMatchObject({ id: cId })
  expect(await a.workflows.disable({ id })).toEqual({ ok: true })
  expect((await a.workflows.get({ id })).status).toBe('off')
  expect((await hidden(id))!.enabled).toBe(false)
  expect(await audits(id)).toEqual(['workflows.create', 'workflows.disable', 'workflows.enable', 'workflows.enable', 'workflows.publish'])
})

test('routine ẩn không tính vào số lịch của bot (bot lưu trữ, chuyển chủ bot) và không hiện ở cột dùng của bảng', async () => {
  const { id: tableId } = await a.tables.create({ spaceId, name: 'Đơn hàng', columns: [{ id: 'c_ten', name: 'Tên', type: 'text' }] })
  const g = manual([S('s_send0001', 'send.message', 'Báo', { to: 'member', userIds: [aId], text: 'x' })], [after('s_send0001')])
  g.steps[0] = S('s_trig0001', 'trigger.table_row', 'Dòng mới', { tableId, filters: [{ column: 'c_ten', op: 'contains', value: 'a' }] }) as never
  const { id } = await mk(a, g)
  await a.workflows.enable({ id })
  const r = (await hidden(id))!
  expect(r.trigger).toMatchObject({ kind: 'table_row', tableId })
  const usage = await columnUsage(sys(), tableId)
  expect(usage.routines.map((u) => u.name)).not.toContain(r.name)
  // bot đang gắn routine ẩn: lưu trữ bot không đếm, không tắt routine ẩn
  const bots = await sys().select({ id: schema.bot.id }).from(schema.bot).where(eq(schema.bot.id, r.botId))
  expect(bots).toHaveLength(1)
  const fresh = (await a.bots.create({ spaceId, name: 'Bot lưu trữ thử' })).id
  await sys().update(schema.routine).set({ botId: fresh }).where(eq(schema.routine.id, r.id))
  // xem trước chuyển chủ bot: routine ẩn không tính vào số lịch giữ lại
  expect((await a.admin.bots.transferPreview({ botId: fresh, newOwnerId: cId })).keep.routines).toBe(0)
  await a.bots.archive({ id: fresh })
  const row = (await a.bots.listArchived({ spaceId })).find((b) => b.id === fresh)
  expect(row?.pausedRoutines).toBe(0)
  expect((await hidden(id))!.enabled).toBe(true)
  await sys().update(schema.routine).set({ botId: r.botId }).where(eq(schema.routine.id, r.id))
})

test('webhook: enable trả khoá một lần, get có webhookUrl theo routine, rotateKey trả khoá mới; biểu mẫu: rotateForm', async () => {
  const hook = manual([S('s_send0001', 'send.message', 'Báo', { to: 'member', userIds: [aId], text: 'x' })], [after('s_send0001')])
  hook.steps[0] = S('s_trig0001', 'trigger.webhook', 'Webhook', {}) as never
  const { id } = await mk(a, hook)
  const en = await a.workflows.enable({ id })
  expect(en.webhookKey).toEqual(expect.any(String))
  const r = (await hidden(id))!
  const w = await a.workflows.get({ id })
  expect(w.trigger.webhookUrl).toBe(`http://localhost:3100/hooks/routines/${r.id}`)
  expect(w.trigger.webhookUrl).not.toContain(en.webhookKey!)
  expect((await a.workflows.enable({ id })).webhookKey).toBeNull()
  const rk = await a.workflows.rotateKey({ id })
  expect(rk.key).toEqual(expect.any(String))
  expect(rk.key).not.toBe(en.webhookKey)
  // biểu mẫu
  const form = manual([S('s_send0001', 'send.message', 'Báo', { to: 'member', userIds: [aId], text: 'x' })], [after('s_send0001')])
  form.steps[0] = S('s_trig0001', 'trigger.form', 'Biểu mẫu', { title: 'Đăng ký', fields: [{ key: 'ten', label: 'Tên', type: 'text', required: true }] }) as never
  const f = await mk(a, form)
  await a.workflows.enable({ id: f.id })
  const fw = await a.workflows.get({ id: f.id })
  const code = (await getWorkflow(sys() as never, f.id)).formCode!
  expect(fw.trigger.formUrl).toBe(`http://localhost:3100/f/${code}`)
  const rf = await a.workflows.rotateForm({ id: f.id })
  expect(rf.formUrl).toMatch(/^http:\/\/localhost:3100\/f\/[A-Za-z0-9_-]{22}$/)
  expect(rf.formUrl).not.toBe(fw.trigger.formUrl)
  // workflow không phải biểu mẫu thì rotateForm báo lỗi lời nhắn tiếng Việt
  const plain = await mk(a, sched())
  await expect(a.workflows.rotateForm({ id: plain.id })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringMatching(/biểu mẫu/) })
  expect(await audits(f.id)).toEqual(expect.arrayContaining(['workflows.rotate_form']))
  expect(await audits(id)).toEqual(expect.arrayContaining(['workflows.rotate_key']))
})

test('enable kiểm Gmail: chỉ wait.email cần Google (send.message email đi SMTP); có kết nối thì bật được', async () => {
  const mail = manual([S('s_mail0001', 'wait.email', 'Hỏi', { to: 'a@x.vn', subject: 'Chào', body: 'Nội dung', hours: 24 })], [after('s_mail0001')])
  const { id } = await mk(a, mail)
  const err = await a.workflows.enable({ id }).catch((r) => r)
  expect(err).toMatchObject({ code: 'BAD_REQUEST', message: 'Cần nối Google trước khi bật' })
  expect((await a.workflows.get({ id })).status).toBe('draft')
  const em = manual([S('s_send0001', 'send.message', 'Gửi thư', { to: 'email', address: 'a@x.vn', subject: 'Chào', text: 'Nội dung' })], [after('s_send0001')])
  // R46: gửi thư thường (send.message email) không cần Gmail, hệ thống gửi qua SMTP
  const { id: id2 } = await mk(a, em)
  await expect(c.workflows.enable({ id: id2 })).resolves.toMatchObject({ ok: true })
  // kết nối hỏng (cần nối lại) không tính
  const [cr] = await sys().insert(schema.connector).values({ orgId, kind: 'google_gmail', label: 'Gmail', createdBy: aId }).returning({ id: schema.connector.id })
  const [cn] = await sys().insert(schema.connection).values({ orgId, connectorId: cr!.id, userId: aId, accountLabel: 'a@gmail.com', status: 'needs_reauth' as never }).returning({ id: schema.connection.id })
  await expect(a.workflows.enable({ id })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Cần nối Google trước khi bật' })
  await sys().update(schema.connection).set({ status: 'ok' }).where(eq(schema.connection.id, cn!.id))
  // chỉ kết nối của chính người bật: người khác vẫn thiếu
  await expect(c.workflows.enable({ id })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Cần nối Google trước khi bật' })
  expect(await a.workflows.enable({ id })).toMatchObject({ ok: true })
  expect(callsOf('start')).toEqual([])
})

test('enable kiểm bot, người duyệt, kênh: bot ngoài space, đã xoá hay lưu trữ; người duyệt ngoài space; kênh space khác', async () => {
  const botStep = (bid: string) => S('s_bot00001', 'bot.task', 'Việc', { botId: bid, instruction: 'Làm đi', fields: [], timeoutMin: 30 })
  const ok = await mk(a, manual([botStep(botId)], [after('s_bot00001')]))
  expect(await a.workflows.enable({ id: ok.id })).toMatchObject({ ok: true })
  // bot của space khác
  const foreignBot = (await a.bots.create({ spaceId: otherSpaceId, name: 'Bot Khác' })).id
  const w1 = await mk(a, manual([botStep(foreignBot)], [after('s_bot00001')]))
  await expect(a.workflows.enable({ id: w1.id })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringMatching(/^Bot ở bước/) })
  // bot không có
  const w2 = await mk(a, manual([botStep('khong-co')], [after('s_bot00001')]))
  await expect(a.workflows.enable({ id: w2.id })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  // bot đã xoá/lưu trữ
  const gone = (await a.bots.create({ spaceId, name: 'Bot sắp xoá' })).id
  const w3 = await mk(a, manual([botStep(gone)], [after('s_bot00001')]))
  await sys().update(schema.bot).set({ archivedAt: new Date() }).where(eq(schema.bot.id, gone))
  await expect(a.workflows.enable({ id: w3.id })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringMatching(/^Bot ở bước/) })
  await sys().update(schema.bot).set({ archivedAt: null, deletedAt: new Date() }).where(eq(schema.bot.id, gone))
  await expect(a.workflows.enable({ id: w3.id })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  // người duyệt phải là thành viên space
  const dId = (await d.me.get()).user.id
  const apr = (ids: string[]) => S('s_apr00001', 'wait.approval', 'Duyệt', { approvers: ids, proposal: 'Duyệt không?', hours: 24 })
  const w4 = await mk(a, manual([apr([cId, dId])], [after('s_apr00001')]))
  await expect(a.workflows.enable({ id: w4.id })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('Người duyệt') })
  const w5 = await mk(a, manual([apr([cId, eId])], [after('s_apr00001')]))
  expect(await a.workflows.enable({ id: w5.id })).toMatchObject({ ok: true })
  // kênh khác space
  const chan = async (sp: string, id: string) => sys().insert(schema.channel).values({ id, orgId, spaceId: sp, ownerId: aId, kind: 'telegram', name: id, autoReplyStrangers: true, credential: 'x', externalRef: id } as never)
  await chan(otherSpaceId, 'ch-khac'); await chan(spaceId, 'ch-nay')
  const trig = (cid: string) => { const g = sched(); g.steps[0] = S('s_trig0001', 'trigger.channel', 'Tin', { channelId: cid, roomId: null, match: { mode: 'any', value: '' }, guestsOnly: true }) as never; return g }
  const w6 = await mk(a, trig('ch-khac'))
  await expect(a.workflows.enable({ id: w6.id })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('Kênh') })
  const w7 = await mk(a, trig('ch-nay'))
  expect(await a.workflows.enable({ id: w7.id })).toMatchObject({ ok: true })
  // chưa xuất bản thì không bật được
  const draft = await mk(a, sched(), { publish: false })
  await expect(a.workflows.enable({ id: draft.id })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringMatching(/xuất bản/) })
})

test('C1: bật/xuất bản (khi đang bật) với kênh: người bấm phải nối hoặc trực kênh (aris_channel_ids), kể cả bước gửi tin vào kênh', async () => {
  const chan = (id: string) => sys().insert(schema.channel).values({ id, orgId, spaceId, ownerId: aId, kind: 'telegram', name: id, autoReplyStrangers: true, credential: 'x', externalRef: id } as never)
  await chan('ch-c1-a'); await chan('ch-c1-b')
  const trig = (cid: string) => { const g = sched(); g.steps[0] = S('s_trig0001', 'trigger.channel', 'Tin', { channelId: cid, roomId: null, match: { mode: 'any', value: '' }, guestsOnly: true }) as never; return g }
  const sendTo = (cid: string) => manual([S('s_send0002', 'send.message', 'Gửi kênh', { to: 'channel', channelId: cid, threadId: 'thr1', text: 'chào' })], [after('s_send0002')])
  // thành viên thường c (không nối, không trực) không bật được
  const w1 = await mk(c, trig('ch-c1-a'))
  await expect(c.workflows.enable({ id: w1.id })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('người nối hoặc trực kênh') })
  const w2 = await mk(c, sendTo('ch-c1-a'))
  await expect(c.workflows.enable({ id: w2.id })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('người nối hoặc trực kênh') })
  // người nối kênh (a) bật được; c xuất bản bản mới của workflow đang bật (chuyển run_as sang c) thì cũng bị chặn
  const w3 = await mk(a, trig('ch-c1-a'))
  await a.workflows.enable({ id: w3.id })
  await sys().update(schema.workflow).set({ draft: trig('ch-c1-a') }).where(eq(schema.workflow.id, w3.id))
  await expect(c.workflows.publish({ id: w3.id })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('người nối hoặc trực kênh') })
  expect((await a.workflows.get({ id: w3.id })).runAs?.id).toBe(aId)
  // thêm c vào người trực: bật được, kênh khác thì vẫn không
  await sys().insert(schema.channelMember).values({ channelId: 'ch-c1-a', userId: cId, orgId, addedBy: aId })
  expect(await c.workflows.enable({ id: w1.id })).toMatchObject({ ok: true })
  expect(await c.workflows.enable({ id: w2.id })).toMatchObject({ ok: true })
  const w4 = await mk(c, trig('ch-c1-b'))
  await expect(c.workflows.enable({ id: w4.id })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('W1: publish nhận revision (so với draftRevision trong giao dịch đã khoá, lệch → CONFLICT STALE); enable nhận versionId; không gửi thì như cũ', async () => {
  // hai máy: A (a) sạch ở revision r, B (c) lưu bản mới, A xuất bản bằng revision cũ → STALE, không xuất bản
  const { id } = await a.workflows.create({ spaceId, name: 'Hai máy', graph: sched() })
  const r0 = (await a.workflows.get({ id })).draftRevision
  const saved = await c.workflows.saveDraft({ id, graph: sched(), revision: r0 })
  expect(saved.revision).toBe(r0 + 1)
  await expect(a.workflows.publish({ id, revision: r0 })).rejects.toMatchObject({ code: 'CONFLICT', data: { code: 'STALE' } })
  expect((await a.workflows.get({ id })).currentVersion).toBeNull()
  const p1 = await a.workflows.publish({ id, revision: r0 + 1 })
  expect(p1.version).toBe(1)
  const p2 = await a.workflows.publish({ id }) // không gửi revision: như cũ
  expect(p2.version).toBe(2)
  // enable: versionId là bản người bấm đang thấy; bản hiện hành đã đổi → STALE
  await expect(a.workflows.enable({ id, versionId: p1.versionId })).rejects.toMatchObject({ code: 'CONFLICT', data: { code: 'STALE' } })
  expect((await a.workflows.get({ id })).status).toBe('draft')
  expect(await a.workflows.enable({ id, versionId: p2.versionId })).toMatchObject({ ok: true })
  // publish khi đang bật cũng kiểm revision
  const r2 = (await a.workflows.get({ id })).draftRevision
  await expect(a.workflows.publish({ id, revision: r2 - 1 })).rejects.toMatchObject({ code: 'CONFLICT', data: { code: 'STALE' } })
})

test('delete: chỉ người tạo hoặc admin; confirmName khớp tên; huỷ lần chạy dở rồi xoá kèm routine ẩn, phiên bản, lần chạy', async () => {
  const { id, name } = await mk(c, sched())
  await expect(a.workflows.delete({ id, confirmName: name })).resolves.toEqual({ ok: true }) // owner space xoá được
  await expect(a.workflows.get({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  // thành viên thường không phải người tạo
  const mine = await mk(a, sched())
  await expect(c.workflows.delete({ id: mine.id, confirmName: mine.name })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(a.workflows.delete({ id: mine.id, confirmName: 'sai tên' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(a.workflows.get({ id: mine.id })).resolves.toMatchObject({ id: mine.id })
  // admin space (không phải người tạo) xoá được; kèm lần chạy dở và routine ẩn
  await a.workflows.enable({ id: mine.id })
  const rid = (await hidden(mine.id))!.id
  const run = await sys().transaction(async (tx) => insertRun(tx, master(), { workflow: await getWorkflow(tx, mine.id), versionId: null, graphSnapshot: sched(), mode: 'real', trigger: 'manual', input: {}, tainted: false, runAs: aId, status: 'running' }))
  const done = await sys().transaction(async (tx) => insertRun(tx, master(), { workflow: await getWorkflow(tx, mine.id), versionId: null, graphSnapshot: sched(), mode: 'real', trigger: 'manual', input: {}, tainted: false, runAs: aId, status: 'running' }))
  await sys().update(schema.workflowRun).set({ status: 'succeeded' }).where(eq(schema.workflowRun.id, done.id))
  const before = callsOf('cancel').length
  await expect(e.workflows.delete({ id: mine.id, confirmName: `  ${mine.name.toUpperCase()}  ` })).resolves.toEqual({ ok: true })
  expect(callsOf('cancel').slice(before).map(([, b]) => b.runId)).toEqual([run.id])
  expect(await sys().select().from(schema.routine).where(eq(schema.routine.id, rid))).toEqual([])
  expect(await sys().select().from(schema.workflowRun).where(eq(schema.workflowRun.workflowId, mine.id))).toEqual([])
  expect(await sys().select().from(schema.workflowVersion).where(eq(schema.workflowVersion.workflowId, mine.id))).toEqual([])
  expect(await audits(mine.id)).toEqual(['workflows.create', 'workflows.delete', 'workflows.enable', 'workflows.publish'])
  // runtime chết thì vẫn xoá được
  const w = await mk(a, sched())
  await sys().transaction(async (tx) => insertRun(tx, master(), { workflow: await getWorkflow(tx, w.id), versionId: null, graphSnapshot: sched(), mode: 'real', trigger: 'manual', input: {}, tainted: false, runAs: aId, status: 'running' }))
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const orig = api.deps.runtime.workflows
  api.deps.runtime.workflows = async () => { throw new Error('runtime chết') }
  try { await expect(a.workflows.delete({ id: w.id, confirmName: w.name })).resolves.toEqual({ ok: true }) } finally { api.deps.runtime.workflows = orig }
  expect(log).toHaveBeenCalled()
  log.mockRestore()
  await expect(a.workflows.get({ id: w.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('archive: workflow lưu trữ chỉ đọc, routine ẩn tắt, huỷ lần chạy dở (queued trước); list archived', async () => {
  const { id } = await mk(a, sched())
  await a.workflows.enable({ id })
  const running = await mkRun(id, aId, 'running')
  const queued = await mkRun(id, aId, 'queued')
  const before = callsOf('cancel').length
  expect(await a.workflows.archive({ id })).toEqual({ ok: true })
  expect(callsOf('cancel').slice(before).map(([, b]) => b.runId)).toEqual([queued.id, running.id])
  expect((await a.workflows.list({ spaceId })).some((w) => w.id === id)).toBe(false)
  expect((await a.workflows.list({ spaceId, archived: true })).find((w) => w.id === id)?.archivedAt).toEqual(expect.any(String))
  expect((await hidden(id))!.enabled).toBe(false)
  const w = await a.workflows.get({ id })
  await expect(a.workflows.saveDraft({ id, graph: sched(), revision: w.draftRevision })).rejects.toMatchObject({ code: 'CONFLICT' })
  await expect(a.workflows.enable({ id })).rejects.toMatchObject({ code: 'CONFLICT' })
  expect(await audits(id)).toContain('workflows.archive')
})

test('gỡ người khỏi space: workflow họ chạy thay chuyển off, bỏ run_as, thẻ duyệt bỏ tên họ, huỷ lần chạy dở (R47), đánh thức thẻ hết người, báo người tạo', async () => {
  const sp = (await a.spaces.create({ name: 'Phòng Nhân sự', userIds: [cId, eId] })).id
  await a.bots.create({ spaceId: sp, name: 'Bot nhân sự' })
  const { id: wid } = await a.workflows.create({ spaceId: sp, name: 'Duyệt chi', graph: sched() })
  await a.workflows.publish({ id: wid })
  await c.workflows.enable({ id: wid })               // c chạy thay
  expect((await a.workflows.get({ id: wid })).runAs).toMatchObject({ id: cId })
  // workflow đã tắt nhưng run_as còn tên c, vẫn còn lần chạy dở
  const { id: offId } = await a.workflows.create({ spaceId: sp, name: 'Đã tắt', graph: sched() })
  await a.workflows.publish({ id: offId }); await c.workflows.enable({ id: offId }); await c.workflows.disable({ id: offId })
  // workflow của người khác, c chỉ là người duyệt
  const { id: keepId } = await a.workflows.create({ spaceId: sp, name: 'Giữ nguyên', graph: sched() })
  await a.workflows.publish({ id: keepId }); await a.workflows.enable({ id: keepId })
  const cancelRun = await mkRun(wid, cId, 'running')
  const offRun = await mkRun(offId, aId, 'running')            // workflow đã tắt, run_as là c: huỷ (theo workflow)
  const keepRun = await mkRun(keepId, aId, 'running')          // workflow còn bật của a, run_as a: không đụng
  const leaverRun = await mkRun(keepId, cId, 'running')        // run_as là c trong space này: huỷ dù workflow của người khác
  const card = await sys().transaction(async (tx) => {
    const wf = await getWorkflow(tx, keepId)
    const run = await mkRun(keepId, aId, 'running')
    const step = await insertStepRun(tx, master(), { run, stepId: 's_send0001', input: {} })
    await createApproval(tx, master(), { stepRun: step, workflowId: wf.id, approvers: [cId, aId], proposal: 'Duyệt?', choices: [{ key: 'approve', name: 'Duyệt' }], expiresAt: new Date(Date.now() + 3600_000) })
    const lone = await insertStepRun(tx, master(), { run, stepId: 's_trig0001', input: {} })
    await createApproval(tx, master(), { stepRun: lone, workflowId: wf.id, approvers: [cId], proposal: 'Chỉ c', choices: [{ key: 'approve', name: 'Duyệt' }], expiresAt: new Date(Date.now() + 3600_000) })
    return { shared: step.id, lone: lone.id, runId: run.id }
  })
  const before = callsOf('cancel').length
  const beforeGone = callsOf('approvers-gone').length
  await a.spaces.removeMember({ spaceId: sp, userId: cId })
  const dead = await sys().select().from(schema.workflow).where(eq(schema.workflow.id, wid))
  expect(dead[0]).toMatchObject({ status: 'off', runAs: null })
  expect((await sys().select().from(schema.workflow).where(eq(schema.workflow.id, offId)))[0]).toMatchObject({ status: 'off', runAs: null })
  expect((await sys().select().from(schema.workflow).where(eq(schema.workflow.id, keepId)))[0]).toMatchObject({ status: 'on', runAs: aId })
  expect((await hidden(wid))!.enabled).toBe(false)
  expect((await hidden(keepId))!.enabled).toBe(true)
  const approvers = async (stepRunId: string) => (await sys().select({ a: schema.workflowApproval.approvers }).from(schema.workflowApproval).where(eq(schema.workflowApproval.stepRunId, stepRunId)))[0]!.a
  expect(await approvers(card.shared)).toEqual([aId])
  expect(await approvers(card.lone)).toEqual([])
  // R47: huỷ run dở của workflow vừa bỏ run_as (bật hay tắt) và run có run_as là người rời; không đụng run của người khác
  const cancelled = callsOf('cancel').slice(before).map(([, b]) => b.runId)
  expect(cancelled).toEqual(expect.arrayContaining([cancelRun.id, offRun.id, leaverRun.id]))
  expect(cancelled).not.toContain(keepRun.id)
  expect(cancelled).not.toContain(card.runId)
  // I3: thẻ hết người duyệt được đánh thức để bước báo lỗi
  expect(callsOf('approvers-gone').slice(beforeGone).map(([, b]) => b.stepRunId)).toEqual([card.lone])
  // báo người tạo (a) cả workflow đã tắt, không báo người đã rời
  const notes = await sys().select().from(schema.notification).where(and(eq(schema.notification.type, 'workflow.person_left'), sql`${schema.notification.body} like '%Duyệt chi%' or ${schema.notification.body} like '%Đã tắt%' or ${schema.notification.body} like '%Giữ nguyên%'`))
  expect(notes.every((r) => r.userId === aId)).toBe(true)
  const text = notes.map((r) => r.body).join('\n')
  for (const name of ['Duyệt chi', 'Đã tắt', 'Giữ nguyên']) expect(text).toContain(name)
})

test('gỡ người: người tạo chính là người rời → báo người chạy thay còn lại, không có thì báo admin space', async () => {
  const sp = (await a.spaces.create({ name: 'Phòng Tài chính', userIds: [cId, eId] })).id
  await a.bots.create({ spaceId: sp, name: 'Bot tài chính' })
  await sys().update(schema.spaceMember).set({ role: 'admin' }).where(and(eq(schema.spaceMember.spaceId, sp), eq(schema.spaceMember.userId, eId)))
  const { id } = await c.workflows.create({ spaceId: sp, name: 'Của Bảo', graph: sched() })
  await c.workflows.publish({ id }); await c.workflows.enable({ id })
  await a.spaces.removeMember({ spaceId: sp, userId: cId })
  const notes = await sys().select().from(schema.notification).where(sql`${schema.notification.type} = 'workflow.person_left' and ${schema.notification.body} like '%Của Bảo%'`)
  expect(notes.length).toBeGreaterThan(0)
  expect(notes.every((r) => r.userId !== cId)).toBe(true)
  expect(notes.map((r) => r.userId).sort()).toEqual([aId, eId].sort())
})

test('gỡ người: runtime chết thì việc gỡ vẫn xong', async () => {
  const sp = (await a.spaces.create({ name: 'Phòng Mua', userIds: [cId] })).id
  await a.bots.create({ spaceId: sp, name: 'Bot mua' })
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { id } = await a.workflows.create({ spaceId: sp, name: 'Mua hàng', graph: sched() })
  await a.workflows.publish({ id }); await c.workflows.enable({ id })
  await sys().transaction(async (tx) => insertRun(tx, master(), { workflow: await getWorkflow(tx, id), versionId: null, graphSnapshot: sched(), mode: 'real', trigger: 'manual', input: {}, tainted: false, runAs: cId, status: 'running' }))
  const orig = api.deps.runtime.workflows
  api.deps.runtime.workflows = async () => { throw new Error('runtime chết') }
  try { await a.spaces.removeMember({ spaceId: sp, userId: cId }) } finally { api.deps.runtime.workflows = orig }
  expect(log).toHaveBeenCalled()
  log.mockRestore()
  expect((await sys().select().from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, sp), eq(schema.spaceMember.userId, cId))))).toEqual([])
  expect((await sys().select().from(schema.workflow).where(eq(schema.workflow.id, id)))[0]).toMatchObject({ status: 'off', runAs: null })
})

test('lỗi chỉ bằng lời tiếng Việt, không lộ tên nội bộ', async () => {
  const { id } = await a.workflows.create({ spaceId, name: 'Thử lỗi' })
  const errs = await Promise.all([
    a.workflows.publish({ id: 'x' }), a.workflows.enable({ id }), a.workflows.rotateKey({ id }), a.workflows.delete({ id, confirmName: 'sai' }),
  ].map((p) => p.catch((r) => r)))
  for (const err of errs) {
    expect(err.message).toMatch(/[ạảãàáâấầẩẫậăắằẳẵặẹẻẽèéêếềểễệỉĩìíịọỏõòóôốồổỗộơớờởỡợụủũùúưứừửữựỳỷỹýỵđ]/i)
    expect(err.message).not.toMatch(/WorkflowError|workflow_|routine|undefined|Error:/)
  }
})

test('I4: webhook → thủ công → webhook: routine cũ lưu trữ, get chỉ lấy routine còn sống', async () => {
  const hook = (): Graph => { const g = manual([S('s_send0001', 'send.message', 'Báo', { to: 'member', userIds: [aId], text: 'x' })], [after('s_send0001')]); g.steps[0] = S('s_trig0001', 'trigger.webhook', 'Webhook', {}) as never; return g }
  const { id } = await mk(a, hook())
  await a.workflows.enable({ id })
  const first = (await hidden(id))!.id
  let w = await a.workflows.get({ id })
  expect(w.trigger).toMatchObject({ routineId: first, webhookUrl: `http://localhost:3100/hooks/routines/${first}` })
  // đổi sang thủ công: routine ẩn lưu trữ
  await a.workflows.saveDraft({ id, graph: manual([S('s_send0001', 'send.message', 'Báo', { to: 'member', userIds: [aId], text: 'x' })], [after('s_send0001')]), revision: w.draftRevision })
  await a.workflows.publish({ id })
  w = await a.workflows.get({ id })
  expect(w.trigger).toMatchObject({ routineId: null, webhookUrl: null })
  // đổi lại webhook: routine mới, khoá mới trả một lần; get không trộn với routine đã lưu trữ
  await a.workflows.saveDraft({ id, graph: hook(), revision: w.draftRevision })
  const pub = await a.workflows.publish({ id })
  expect(pub.webhookKey).toEqual(expect.any(String))
  const live = (await hidden(id))!.id
  expect(live).not.toBe(first)
  expect((await a.workflows.get({ id })).trigger).toMatchObject({ routineId: live, webhookUrl: `http://localhost:3100/hooks/routines/${live}` })
})

test('R45: xuất bản khi đang bật → kiểm như enable theo người xuất bản, run_as = người xuất bản, báo người cũ', async () => {
  const { id } = await mk(a, sched())
  await a.workflows.enable({ id })
  expect((await a.workflows.get({ id })).runAs).toMatchObject({ id: aId })
  // c xuất bản đồ cần Gmail nhưng c chưa nối Google: bị chặn, bản cũ còn nguyên
  const mail = sched([S('s_mail0001', 'wait.email', 'Hỏi', { to: 'a@x.vn', subject: 'Chào', body: 'Nội dung', hours: 24 })], [{ from: 's_send0001', port: 'done', to: 's_mail0001' }])
  let rev = (await c.workflows.get({ id })).draftRevision
  rev = (await c.workflows.saveDraft({ id, graph: mail, revision: rev })).revision
  await expect(c.workflows.publish({ id })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Cần nối Google trước khi bật' })
  expect((await c.workflows.get({ id })).currentVersion).toMatchObject({ version: 1 })
  expect((await c.workflows.get({ id })).runAs).toMatchObject({ id: aId })
  // đồ hợp lệ: c xuất bản được, run_as chuyển sang c (cả routine ẩn), a nhận thông báo
  await c.workflows.saveDraft({ id, graph: sched(), revision: rev })
  expect(await c.workflows.publish({ id })).toMatchObject({ version: 2 })
  expect((await a.workflows.get({ id })).runAs).toMatchObject({ id: cId })
  expect(await hidden(id)).toMatchObject({ userId: cId, createdBy: `user:${cId}`, enabled: true })
  const notes = await sys().select().from(schema.notification).where(and(eq(schema.notification.userId, aId), eq(schema.notification.type, 'workflow.person_left')))
  expect(notes.some((r) => r.body.includes('Bảo') && r.title.includes('Quy trình'))).toBe(true)
  // người xuất bản trùng người chạy: không đổi, không báo thêm
  const n0 = (await sys().select().from(schema.notification).where(eq(schema.notification.userId, cId))).length
  const rev2 = (await c.workflows.get({ id })).draftRevision
  await c.workflows.saveDraft({ id, graph: sched(), revision: rev2 })
  await c.workflows.publish({ id })
  expect((await sys().select().from(schema.notification).where(eq(schema.notification.userId, cId))).length).toBe(n0)
  // workflow đang tắt: xuất bản không đổi run_as
  const off = await mk(a, sched())
  await c.workflows.publish({ id: off.id })
  expect((await a.workflows.get({ id: off.id })).runAs).toBeNull()
})

test('I6: đua enable với gỡ người: người đã bị gỡ không bật được, không để lại workflow bật dưới tên họ', async () => {
  const sp = (await a.spaces.create({ name: 'Phòng Đua', userIds: [cId] })).id
  await a.bots.create({ spaceId: sp, name: 'Bot đua' })
  const { id } = await a.workflows.create({ spaceId: sp, name: 'Đua', graph: sched() })
  await a.workflows.publish({ id })
  // "giao dịch gỡ người" đang mở: khoá người, xoá thành viên, chưa commit
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  let locked!: () => void
  const held = new Promise<void>((r) => { locked = r })
  const removal = sys().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`wf-person:${cId}`}, 0))`)
    await tx.delete(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, sp), eq(schema.spaceMember.userId, cId)))
    locked()
    await gate
    await disableWorkflowsOfPerson(tx, { spaceId: sp, userId: cId })
  })
  await held
  const enabling = c.workflows.enable({ id }).then(() => 'ok', (err) => err.code)
  await new Promise((r) => setTimeout(r, 300))
  release()
  await removal
  expect(await enabling).toBe('NOT_FOUND')
  expect((await sys().select().from(schema.workflow).where(eq(schema.workflow.id, id)))[0]).toMatchObject({ status: 'draft', runAs: null })
  expect(await hidden(id)).toBeUndefined()
})

test('M3: disable workflow chưa từng bật giữ nguyên draft, tắt lặp lại không ghi audit thêm', async () => {
  const { id } = await mk(a, sched())
  await a.workflows.disable({ id })
  expect((await a.workflows.get({ id })).status).toBe('draft')
  expect(await audits(id)).not.toContain('workflows.disable')
  await a.workflows.enable({ id })
  await a.workflows.disable({ id })
  await a.workflows.disable({ id })
  expect((await a.workflows.get({ id })).status).toBe('off')
  expect((await audits(id)).filter((x) => x === 'workflows.disable')).toHaveLength(1)
})

test('M2: retryDeadlock thử lại đúng một lần với 40P01, lỗi khác ném ngay', async () => {
  const dead = Object.assign(new Error('deadlock detected'), { code: '40P01' })
  let n = 0
  expect(await retryDeadlock(async () => { if (++n === 1) throw dead; return 'ok' })).toBe('ok')
  expect(n).toBe(2)
  n = 0
  await expect(retryDeadlock(async () => { n++; throw Object.assign(new Error('x'), { cause: dead }) })).rejects.toThrow('x')
  expect(n).toBe(2)
  n = 0
  await expect(retryDeadlock(async () => { n++; throw new Error('khác') })).rejects.toThrow('khác')
  expect(n).toBe(1)
})

test('M4: get chỉ tính lần chạy của chính workflow (lastRun, runs7d)', async () => {
  const { id } = await mk(a, sched())
  const other = await mk(a, sched())
  await mkRun(other.id, aId, 'running')
  expect(await a.workflows.get({ id })).toMatchObject({ lastRun: null, runs7d: 0 })
  const r = await mkRun(id, aId, 'running')
  expect(await a.workflows.get({ id })).toMatchObject({ lastRun: { id: r.id, status: 'running' }, runs7d: 1 })
})

test('NC25a I1: get không tính lần chạy con vào lastRun và runs7d', async () => {
  const { id } = await mk(a, sched())
  const r = await mkRun(id, aId, 'running')
  await sys().update(schema.workflowRun).set({ createdAt: new Date(Date.now() - 60_000) }).where(eq(schema.workflowRun.id, r.id))
  await sys().insert(schema.workflowRun).values({ id: `kid-${id}`, orgId: r.orgId, spaceId: r.spaceId, workflowId: id, mode: 'real', trigger: 'call', status: 'running',
    parentRunId: r.id, parentStepId: 's_a', childKind: 'item', childIndex: 0, rootRunId: r.id })
  expect(await a.workflows.get({ id })).toMatchObject({ lastRun: { id: r.id }, runs7d: 1 })
})

// ---- Task 19 (sửa N1, N4, N5 và bổ sung) ----

test('N1: xuất bản khi đang bật mà nháp lỗi → BAD_REQUEST kèm data.issues (kiểm đồ trước kiểm điều kiện bật)', async () => {
  const { id } = await mk(a, sched())
  await a.workflows.enable({ id })
  const w = await a.workflows.get({ id })
  // Nháp: mất kích hoạt VÀ có bot không thuộc space. Kiểm bật mà chạy trước sẽ nói "Bot ở bước…" và không có issues.
  const broken = { steps: [S('s_bot00001', 'bot.task', 'Bot lạ', { botId: 'khong-co', prompt: 'x', timeoutMin: 60 })], edges: [] } as Graph
  await a.workflows.saveDraft({ id, graph: broken, revision: w.draftRevision })
  const err = await a.workflows.publish({ id }).catch((r) => r)
  expect(err).toMatchObject({ code: 'BAD_REQUEST', data: { code: 'INVALID', issues: expect.arrayContaining([expect.objectContaining({ code: 'MISSING_TRIGGER' })]) } })
})

test('N4: lưu trữ lặp lại không ghi audit thêm; huỷ lần chạy lỗi (db) không làm mất audit lần đầu', async () => {
  const { id } = await mk(a, sched())
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  // Chỉ truy vấn chọn lần chạy dở (cột `status`) của cancelRuns hỏng; phần xác thực và các truy vấn khác chạy thật.
  const real = api.deps.systemDb.select.bind(api.deps.systemDb) as (...a: unknown[]) => unknown
  const spy = vi.spyOn(api.deps.systemDb, 'select').mockImplementation(((...a: unknown[]) => {
    if (a[0] && typeof a[0] === 'object' && 'status' in (a[0] as object)) throw new Error('db chập chờn')
    return real(...a)
  }) as never)
  try { expect(await a.workflows.archive({ id })).toEqual({ ok: true }) } finally { spy.mockRestore(); log.mockRestore() }
  expect((await audits(id)).filter((x) => x === 'workflows.archive')).toHaveLength(1)
  expect(await a.workflows.archive({ id })).toEqual({ ok: true })
  expect((await audits(id)).filter((x) => x === 'workflows.archive')).toHaveLength(1)
})

test('N5: người rời hai lần (vào lại, bật lại) đều có thông báo riêng, không bị gộp vì khoá cũ', async () => {
  const sp = (await a.spaces.create({ name: 'Phòng Xoay', userIds: [cId] })).id
  await a.bots.create({ spaceId: sp, name: 'Bot xoay' })
  const { id } = await c.workflows.create({ spaceId: sp, name: 'Xoay vòng', graph: sched() })
  await c.workflows.publish({ id })
  for (let i = 0; i < 2; i++) {
    await c.workflows.enable({ id })
    await a.spaces.removeMember({ spaceId: sp, userId: cId })
    await a.spaces.addMembers({ spaceId: sp, userIds: [cId], role: 'member' })
  }
  const notes = await sys().select().from(schema.notification).where(sql`${schema.notification.type} = 'workflow.person_left' and ${schema.notification.body} like '%Xoay vòng%'`)
  expect(notes.filter((r) => r.userId === aId)).toHaveLength(2)
})

test('restoreToDraft: người ngoài space hoặc ngoài công ty → NOT_FOUND và nháp không đổi', async () => {
  const { id } = await mk(a, sched(), { publish: false })
  const p1 = await a.workflows.publish({ id })
  const before = await a.workflows.get({ id })
  for (const who of [d, x]) await expect(who.workflows.versions.restoreToDraft({ id, versionId: p1.versionId, revision: before.draftRevision })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect((await a.workflows.get({ id })).draftRevision).toBe(before.draftRevision)
})

test('M1: lưu trữ lặp vẫn huỷ lần chạy dở còn sót (không ghi audit thêm)', async () => {
  const { id } = await mk(a, sched())
  await a.workflows.archive({ id })
  await mkRun(id, aId, 'running')
  const before = callsOf('cancel').length
  await a.workflows.archive({ id })
  expect(callsOf('cancel').length).toBe(before + 1)
  expect((await audits(id)).filter((x) => x === 'workflows.archive')).toHaveLength(1)
})

test('NC24 báo lỗi: get trả mặc định first; setAlert kiểm thành viên space, tối đa 10, ghi audit; người ngoài space NOT_FOUND', async () => {
  const { id } = await mk(a, sched(), { publish: false })
  expect((await a.workflows.get({ id })).alert).toEqual({ mode: 'first', userIds: [] })
  expect(await a.workflows.setAlert({ id, alert: { mode: 'every', userIds: [cId, cId, eId] } })).toEqual({ ok: true })
  expect((await a.workflows.get({ id })).alert).toEqual({ mode: 'every', userIds: [cId, eId] })
  expect(await audits(id)).toEqual(expect.arrayContaining(['workflows.set_alert']))
  // người nhận ngoài space (d cùng công ty nhưng không vào space): NOT_FOUND, không ghi
  const dId = (await d.me.get()).user.id
  await expect(a.workflows.setAlert({ id, alert: { mode: 'first', userIds: [dId] } })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect((await a.workflows.get({ id })).alert).toEqual({ mode: 'every', userIds: [cId, eId] })
  // quá 10 người: lỗi schema
  await expect(a.workflows.setAlert({ id, alert: { mode: 'first', userIds: Array.from({ length: 11 }, (_, i) => `u${i}`) } })).rejects.toBeTruthy()
  // mode off giữ được danh sách rỗng
  await a.workflows.setAlert({ id, alert: { mode: 'off', userIds: [] } })
  expect((await a.workflows.get({ id })).alert).toEqual({ mode: 'off', userIds: [] })
  // người ngoài space và người khác công ty
  for (const who of [d, x]) await expect(who.workflows.setAlert({ id, alert: { mode: 'first', userIds: [] } })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('NC24 báo lỗi I5/M2/M6: workflow lưu trữ CONFLICT và không ghi audit; get lọc người đã rời space; từ chối thì không audit', async () => {
  const { id } = await mk(a, sched(), { publish: false })
  await a.workflows.setAlert({ id, alert: { mode: 'first', userIds: [cId, eId] } })
  await sys().delete(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, spaceId), eq(schema.spaceMember.userId, cId)))
  try {
    expect((await a.workflows.get({ id })).alert.userIds).toEqual([eId])
  } finally {
    await sys().insert(schema.spaceMember).values({ spaceId, userId: cId, orgId, role: 'member' })
  }
  const before = (await audits(id)).filter((x) => x === 'workflows.set_alert').length
  const dId = (await d.me.get()).user.id
  await expect(a.workflows.setAlert({ id, alert: { mode: 'first', userIds: [dId] } })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect((await audits(id)).filter((x) => x === 'workflows.set_alert').length).toBe(before)
  await a.workflows.archive({ id })
  await expect(a.workflows.setAlert({ id, alert: { mode: 'off', userIds: [] } })).rejects.toMatchObject({ code: 'CONFLICT' })
  expect((await audits(id)).filter((x) => x === 'workflows.set_alert').length).toBe(before)
})

test('NC25b Email tới: bật cần Gmail của người bật; bật đặt mốc nhận thư (mail_since), tắt rồi bật lại đặt mốc mới', async () => {
  const g = { steps: [S('s_trig0001', 'trigger.email', 'Thư tới', { from: '', subject: 'Hoá đơn', label: '' }), S('s_sw000001', 'logic.switch', 'Tiếp', { value: 'x', cases: [{ key: 'a', equals: 'x' }] })],
    edges: [after('s_sw000001')] } as Graph
  const { id } = await mk(e, g)
  await expect(e.workflows.enable({ id })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Cần nối Google trước khi bật' })
  const [cr] = await sys().insert(schema.connector).values({ orgId, kind: 'google_gmail', label: 'Gmail', createdBy: eId }).returning({ id: schema.connector.id })
  await sys().insert(schema.connection).values({ orgId, connectorId: cr!.id, userId: eId, accountLabel: 'e@gmail.com', status: 'ok' })
  const t0 = Date.now() - 1000
  expect(await e.workflows.enable({ id })).toMatchObject({ ok: true })
  const since1 = (await getWorkflow(sys() as never, id)).mailSince!
  expect(since1.getTime()).toBeGreaterThanOrEqual(t0)
  await e.workflows.disable({ id })
  await new Promise((r) => setTimeout(r, 20))
  await e.workflows.enable({ id })
  expect((await getWorkflow(sys() as never, id)).mailSince!.getTime()).toBeGreaterThan(since1.getTime())
  expect(callsOf('start')).toEqual([])
})
