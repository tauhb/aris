// NC25a Task 7: workflow con ở API: ghim bản con khi xuất bản, đồng ý cho thao tác của con, MISSING_APPROVAL qua con, bật cha, xoá con đang được gọi.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import type { Graph } from '@aris/contracts/workflows'
import { parseConsent, schema, writeKeyOf, writeSig } from '@aris/db'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

type Rpc = ReturnType<typeof rpcClient>
let api: TestApi
let a: Rpc
let aId: string, orgId: string, spaceId: string
const sys = () => api.deps.systemDb
let n = 0
const S = (id: string, kind: string, name: string, config: unknown) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
const TRIG = 's_trig0001', CALL = 's_call0001', WR = 's_writ0001', APR = 's_apr00001'
const ghi = (op = 'ghi') => S(WR, 'connector.call', 'Ghi CRM', { connectorId: 'cn-mcp', via: { kind: 'mine' }, op, opKind: 'write', args: { x: op } })
const line = (...steps: Array<ReturnType<typeof S>>): Graph => ({
  steps, edges: steps.slice(1).map((st, i) => ({ from: steps[i]!.id, port: i === 0 ? 'next' : steps[i]!.kind === 'wait.approval' ? 'approve' : 'done', to: st.id })),
}) as Graph
const callee = (...more: Array<ReturnType<typeof S>>) => line(S(TRIG, 'trigger.call', 'Được gọi', { fields: [{ key: 'ten', name: 'Tên', type: 'text' }] }), ...more)
const caller = (childId: string, trigger: 'manual' | 'form' = 'manual') => line(
  trigger === 'form' ? S(TRIG, 'trigger.form', 'Biểu mẫu', { title: 'Đăng ký', fields: [{ key: 'ten', label: 'Tên', type: 'text', required: true }] }) : S(TRIG, 'trigger.manual', 'Bắt đầu', { fields: [] }),
  S(CALL, 'flow.call', 'Gọi con', { workflowId: childId, inputs: { ten: `{{${TRIG}.ten}}` } }),
)
const key = (op: string) => writeKeyOf({ connectorId: 'cn-mcp', via: { kind: 'mine' }, op })
const item = (op: string) => ({ key: key(op), sig: writeSig(key(op), { config: { args: { x: op } } }) })
const mk = async (g: Graph, name = `Quy trình ${++n}`) => (await a.workflows.create({ spaceId, name, graph: g })).id
const wfRow = async (id: string) => (await sys().select().from(schema.workflow).where(eq(schema.workflow.id, id)))[0]!
const versionRow = async (id: string) => (await sys().select().from(schema.workflowVersion).where(eq(schema.workflowVersion.id, id)))[0]!
/** Con đã xuất bản và bật (đồng ý cho thao tác ghi của chính nó). */
async function liveChild(g: Graph, name?: string) {
  const id = await mk(g, name)
  await a.workflows.publish({ id })
  await a.workflows.enable({ id, consent: g.steps.some((s) => s.kind === 'connector.call' && (s.config as { opKind?: string }).opKind === 'write') ? [item('ghi')] : [] })
  return id
}

beforeAll(async () => {
  api = await startTestApi()
  api.deps.runtime.workflows = async () => ({ runId: 'run-moi', status: 'running' }) as never
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  const me = await a.me.get(); aId = me.user.id; orgId = me.org.id
  spaceId = (await a.spaces.create({ name: 'Phòng Kho' })).id
  await sys().insert(schema.connector).values({ id: 'cn-mcp', orgId, kind: 'mcp', label: 'Máy chủ MCP', url: 'https://mcp.example.test/mcp', createdBy: aId })
  await sys().insert(schema.connection).values({ orgId, connectorId: 'cn-mcp', userId: aId, accountLabel: 'a@x', accessToken: null,
    toolsCache: { tools: [{ name: 'ghi', description: 'Ghi', kind: 'write', inputSchema: { type: 'object' } }], fetchedAt: new Date().toISOString() }, toolsFetchedAt: new Date() })
})
afterAll(async () => { await api?.close() })

test('xuất bản cha ghim bản hiện hành của con; con xuất bản bản mới thì bản của cha vẫn ghim bản cũ', async () => {
  const child = await liveChild(callee())
  const v1 = (await wfRow(child)).currentVersionId!
  const parent = await mk(caller(child))
  const r = await a.workflows.publish({ id: parent })
  expect((await versionRow(r.versionId)).children).toEqual({ [CALL]: v1 })
  await a.workflows.publish({ id: child })
  expect((await wfRow(child)).currentVersionId).not.toBe(v1)
  expect((await versionRow(r.versionId)).children).toEqual({ [CALL]: v1 })
})

test('xuất bản cha khi con tắt: CHILD_INVALID, không có phiên bản mới', async () => {
  const child = await liveChild(callee())
  await a.workflows.disable({ id: child })
  const parent = await mk(caller(child))
  const e = await a.workflows.publish({ id: parent }).catch((x) => x)
  expect(e).toMatchObject({ code: 'BAD_REQUEST', data: { code: 'INVALID' } })
  expect(e.data.issues[0]).toMatchObject({ code: 'CHILD_INVALID', stepId: CALL })
  expect((await wfRow(parent)).currentVersionId).toBeNull()
})

test('đồng ý thiếu thao tác ghi của con: NEED_CONSENT có childName; đồng ý đủ thì bật được và lưu cả mục của con', async () => {
  const child = await liveChild(callee(ghi()), 'Ghi khách vào CRM')
  const parent = await mk(caller(child))
  const w = await a.workflows.writesOf({ id: parent })
  expect(w).toEqual([expect.objectContaining({ stepId: WR, stepName: 'Ghi CRM', op: 'ghi', key: key('ghi'), childName: 'Ghi khách vào CRM', args: 'x: ghi' })])
  // NC25 T14: kèm mã workflow con và số phiên bản (web so khớp theo mã con, hiện "Con: <tên> v<n>")
  expect(w[0]).toMatchObject({ childId: child, childVersion: (await versionRow((await wfRow(child)).currentVersionId!)).version })
  await a.workflows.publish({ id: parent })
  const e = await a.workflows.enable({ id: parent }).catch((x) => x)
  expect(e).toMatchObject({ data: { code: 'NEED_CONSENT' } })
  expect(e.data.writes).toEqual([expect.objectContaining({ op: 'ghi', childName: 'Ghi khách vào CRM', sig: item('ghi').sig })])
  await expect(a.workflows.runs.start({ id: parent, input: {} })).rejects.toMatchObject({ data: { code: 'NEED_CONSENT' } })
  expect((await a.workflows.enable({ id: parent, consent: [item('ghi')] })).ok).toBe(true)
  expect(parseConsent((await wfRow(parent)).consent)).toEqual({ userId: aId, items: [item('ghi')] })
  // Xuất bản lại khi đang bật: đồng ý của con vẫn phải có.
  await expect(a.workflows.publish({ id: parent })).resolves.toMatchObject({ version: 2 })
})

test('MISSING_APPROVAL qua con: nguồn ngoài ở cha, ghi ở con, không thẻ → không xuất bản được; con tự có Chờ duyệt thì được', async () => {
  const child = await liveChild(callee(ghi()))
  const parent = await mk(caller(child, 'form'))
  const e = await a.workflows.publish({ id: parent }).catch((x) => x)
  expect(e).toMatchObject({ code: 'BAD_REQUEST', data: { code: 'INVALID' } })
  expect(e.data.issues).toEqual([expect.objectContaining({ code: 'MISSING_APPROVAL', stepId: CALL })])
  expect(e.data.issues[0].message).toContain('Ghi CRM')

  const gated = await liveChild(callee(S(APR, 'wait.approval', 'Duyệt', { approvers: [aId], proposal: 'Ghi?', choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }] }), ghi()))
  const ok = await mk(caller(gated, 'form'))
  await expect(a.workflows.publish({ id: ok })).resolves.toMatchObject({ version: 1 })
})

test('bật cha khi con đã tắt sau lúc xuất bản: từ chối, nêu bước gọi', async () => {
  const child = await liveChild(callee())
  const parent = await mk(caller(child))
  await a.workflows.publish({ id: parent })
  await a.workflows.disable({ id: child })
  const e = await a.workflows.enable({ id: parent }).catch((x) => x)
  expect(e).toMatchObject({ code: 'BAD_REQUEST' })
  expect(e.message).toContain('Gọi con')
})

test('xoá workflow con đang được gọi: trả danh sách nơi gọi (callers); xác nhận thì xoá', async () => {
  const child = await liveChild(callee(), 'Con bị gọi')
  const parent = await mk(caller(child), 'Cha gọi con')
  await a.workflows.publish({ id: parent })
  const e = await a.workflows.delete({ id: child, confirmName: 'Con bị gọi' }).catch((x) => x)
  expect(e).toMatchObject({ code: 'CONFLICT', data: { code: 'CALLERS', callers: [{ id: parent, name: 'Cha gọi con' }] } })
  expect(await wfRow(child)).toBeDefined()
  await expect(a.workflows.delete({ id: child, confirmName: 'Con bị gọi', force: true })).resolves.toEqual({ ok: true })
  expect(await wfRow(child)).toBeUndefined()
})

// ---------- Vòng sửa 1 ----------
const RD = 's_read0001', RET = 's_ret00001'
const readsOutside = () => callee(S(RD, 'connector.call', 'Đọc ngoài', { connectorId: 'cn-mcp', via: { kind: 'mine' }, op: 'doc', opKind: 'read', args: {} }),
  S(RET, 'flow.return', 'Trả', { fields: [{ key: 'kq', name: 'Kết quả', value: `{{${RD}.text}}` }] }))

test('MISSING_APPROVAL chiều ngược: con mang dữ liệu ngoài về (theo bản ghim) thì bước Gọi là nguồn ngoài ở cha; cha ghi sau đó không thẻ → không xuất bản được', async () => {
  const child = await liveChild(readsOutside())
  const after = (gate: boolean) => {
    const g = caller(child)
    const tail = [...(gate ? [S(APR, 'wait.approval', 'Duyệt', { approvers: [aId], proposal: 'Ghi?', choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }] })] : []), ghi()]
    return line(...(g.steps as never as Array<ReturnType<typeof S>>), ...tail)
  }
  const bad = await mk(after(false))
  const e = await a.workflows.publish({ id: bad }).catch((x) => x)
  expect(e).toMatchObject({ code: 'BAD_REQUEST', data: { code: 'INVALID' } })
  expect(e.data.issues).toEqual([expect.objectContaining({ code: 'MISSING_APPROVAL', stepId: WR })])
  expect(e.data.issues[0].message).toContain('Gọi con')
  const ok = await mk(after(true))
  await expect(a.workflows.publish({ id: ok })).resolves.toMatchObject({ version: 1 })
  // Con không mang dữ liệu ngoài về: không bị bắt.
  const clean = await liveChild(callee())
  const g = caller(clean)
  const fine = await mk(line(...(g.steps as never as Array<ReturnType<typeof S>>), ghi()))
  await expect(a.workflows.publish({ id: fine })).resolves.toMatchObject({ version: 1 })
})

test('xuất bản quy trình đã lưu trữ mà nháp lỗi: báo lưu trữ trước khi kiểm đồ', async () => {
  const id = await mk(line(S(TRIG, 'trigger.manual', 'Bắt đầu', { fields: [] }), S(CALL, 'flow.call', 'Gọi con', { workflowId: '', inputs: {} })))
  await a.workflows.archive({ id })
  await expect(a.workflows.publish({ id })).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringMatching(/lưu trữ/) })
})

test('STALE khi xuất bản: data.writes gồm thao tác ghi của con (theo bản ghim của nháp)', async () => {
  const child = await liveChild(callee(ghi()), 'Con ghi')
  const parent = await mk(caller(child))
  const rev = (await a.workflows.get({ id: parent })).draftRevision
  const e = await a.workflows.publish({ id: parent, revision: rev - 1 }).catch((x) => x)
  expect(e).toMatchObject({ code: 'CONFLICT', data: { code: 'STALE' } })
  expect(e.data.writes).toEqual([expect.objectContaining({ op: 'ghi', childName: 'Con ghi' })])
})

// ---------- NC25a Task 9: thẻ ở cha là cửa (giấy phép) ----------
const EACH = 's_each0001'
const form = () => S(TRIG, 'trigger.form', 'Biểu mẫu', { title: 'Đăng ký', fields: [{ key: 'ten', label: 'Tên', type: 'text', required: true }] })
const cardOf = (list?: string) => S(APR, 'wait.approval', 'Duyệt', { approvers: [aId], proposal: 'Gửi?', choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }], ...(list ? { list, columns: [{ label: 'Tên', path: 'ten' }] } : {}) })
const eachOf = (childId: string) => S(EACH, 'flow.each', 'Lặp khách', { list: `{{${APR}.items}}`, workflowId: childId, inputs: { ten: '{{item.ten}}' }, parallel: 1, onError: 'continue', maxItems: 100 })

test('MISSING_APPROVAL: thẻ duyệt lô trước Lặp ({{Thẻ.items}}) là cửa cho thao tác ghi trong thân; thẻ thường trước Gọi là cửa cho con', async () => {
  const child = await liveChild(callee(ghi()))
  await expect(a.workflows.publish({ id: await mk(line(form(), cardOf(`{{${TRIG}.ten}}`), eachOf(child))) })).resolves.toMatchObject({ version: 1 })
  await expect(a.workflows.publish({ id: await mk(line(form(), cardOf(), S(CALL, 'flow.call', 'Gọi con', { workflowId: child, inputs: { ten: `{{${TRIG}.ten}}` } }))) })).resolves.toMatchObject({ version: 1 })
  // Thẻ thường trước Lặp không phải cửa cho từng phần tử.
  const e = await a.workflows.publish({ id: await mk(line(form(), cardOf(), S(EACH, 'flow.each', 'Lặp khách', { list: `{{${TRIG}.ten}}`, workflowId: child, inputs: { ten: '{{item.ten}}' }, parallel: 1, onError: 'continue', maxItems: 100 }))) }).catch((x) => x)
  expect(e.data.issues).toEqual([expect.objectContaining({ code: 'MISSING_APPROVAL', stepId: EACH })])
})

test('MISSING_APPROVAL: tham số trong con chưa có lúc duyệt (biến run) hay bot trước khi ghi → báo, gợi ý đặt Chờ duyệt trong con', async () => {
  const runVar = await mk(callee(S(WR, 'connector.call', 'Ghi CRM', { connectorId: 'cn-mcp', via: { kind: 'mine' }, op: 'ghi', opKind: 'write', args: { x: '{{run.id}}' } })), 'Ghi theo mã')
  await a.workflows.publish({ id: runVar })
  await a.workflows.enable({ id: runVar, consent: [{ key: key('ghi'), sig: writeSig(key('ghi'), { config: { args: { x: '{{run.id}}' } } }) }] })
  const e = await a.workflows.publish({ id: await mk(line(form(), cardOf(`{{${TRIG}.ten}}`), eachOf(runVar))) }).catch((x) => x)
  expect(e.data.issues).toEqual([expect.objectContaining({ code: 'MISSING_APPROVAL', stepId: EACH })])
  expect(e.data.issues[0].message).toMatch(/Ghi CRM.*Ghi theo mã.*chưa có lúc duyệt.*Chờ duyệt trong workflow đó/)
  // Con có bot trước bước ghi (con tự xuất bản được vì bot không phải nguồn ngoài của MISSING_APPROVAL): giấy phép không khoá được.
  const bot = (await a.bots.create({ spaceId, name: 'Bot soạn' })).id
  const reads = await liveChild(callee(S(RD, 'bot.task', 'Bot soạn', { botId: bot, instruction: 'Soạn lời chào', timeoutMin: 60 }), ghi()), 'Bot rồi ghi')
  const e2 = await a.workflows.publish({ id: await mk(line(form(), cardOf(`{{${TRIG}.ten}}`), eachOf(reads))) }).catch((x) => x)
  expect(e2.data.issues).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'MISSING_APPROVAL', stepId: EACH, message: expect.stringContaining('nhận dữ liệu từ ngoài') })]))
})

// ---------- NC25a Task 12: bản con đang ghim và bản mới nhất ----------
test('childUpdates: bước Gọi/Lặp của bản hiện hành, số phiên bản con đang ghim và mới nhất; chưa xuất bản thì rỗng; người ngoài space NOT_FOUND', async () => {
  const child = await liveChild(callee(), 'Con có bản mới')
  const parent = await mk(caller(child))
  expect(await a.workflows.childUpdates({ id: parent })).toEqual([])
  await a.workflows.publish({ id: parent })
  expect(await a.workflows.childUpdates({ id: parent })).toEqual([{ stepId: CALL, workflowId: child, name: 'Con có bản mới', pinned: 1, latest: 1 }])
  await a.workflows.publish({ id: child })
  await a.workflows.publish({ id: child })
  expect(await a.workflows.childUpdates({ id: parent })).toEqual([{ stepId: CALL, workflowId: child, name: 'Con có bản mới', pinned: 1, latest: 3 }])
  const out = rpcClient(api, await api.signUp('ngoai@khac.vn', 'Người ngoài'))
  await expect(out.workflows.childUpdates({ id: parent })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})
