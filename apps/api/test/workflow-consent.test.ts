// NC24 Task 9: đồng ý cho quy trình tự làm thao tác ghi qua kết nối (publish đang bật, enable, runs.start), danh sách nguồn và thao tác.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import type { Graph } from '@aris/contracts/workflows'
import { parseConsent, schema, writeKeyOf, writeSig } from '@aris/db'
import { RuntimeError } from '../src/runtime-client.ts'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

type Rpc = ReturnType<typeof rpcClient>
let api: TestApi
let a: Rpc, c: Rpc, d: Rpc
let aId: string, cId: string, dId: string, orgId: string, spaceId: string, otherSpace: string
const sys = () => api.deps.systemDb
let n = 0
const S = (id: string, kind: string, name: string, config: unknown) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
const call = (op: string, opKind: 'read' | 'write', connectorId = 'cn-mcp', via: unknown = { kind: 'mine' }, id = 's_call0001') =>
  S(id, 'connector.call', `Gọi ${id.slice(-1)}`, { connectorId, via, op, opKind, args: {} })
const graph = (...steps: unknown[]): Graph => ({
  steps: [S('s_trig0001', 'trigger.manual', 'Bắt đầu', { fields: [] }), ...steps],
  edges: steps.map((st, i) => ({ from: i === 0 ? 's_trig0001' : (steps[i - 1] as { id: string }).id, port: i === 0 ? 'next' : 'done', to: (st as { id: string }).id })),
}) as Graph
const mk = async (client: Rpc, g: Graph) => (await client.workflows.create({ spaceId, name: `Quy trình ${++n}`, graph: g })).id
const consentOf = async (id: string) => parseConsent((await sys().select().from(schema.workflow).where(eq(schema.workflow.id, id)))[0]!.consent)
const key = (op: string, via: unknown = { kind: 'mine' }) => writeKeyOf({ connectorId: 'cn-mcp', via, op })
const item = (op: string, args: Record<string, unknown> = {}, via: unknown = { kind: 'mine' }) => ({ key: key(op, via), sig: writeSig(key(op, via), { config: { args } }) })
let staleVersion = ''
const rt: Array<[string, any]> = []
const starts = () => rt.filter(([k]) => k === 'start')

beforeAll(async () => {
  api = await startTestApi()
  api.deps.runtime.workflows = async (op, body) => {
    rt.push([op, body])
    // Như runtime thật: lần chạy tay với bản không còn hiện hành bị STALE.
    if (op === 'start' && (body as { expectVersionId?: string }).expectVersionId === staleVersion) throw new RuntimeError('STALE', 'Workflow vừa có bản mới, xem lại rồi chạy', 409)
    return { runId: 'run-moi', status: 'running' } as never }
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  const me = await a.me.get(); aId = me.user.id; orgId = me.org.id
  await a.members.invite({ email: 'c@anphat.vn', role: 'member' })
  await a.members.invite({ email: 'd@anphat.vn', role: 'member' })
  c = rpcClient(api, await api.signUp('c@anphat.vn', 'Bảo'))
  d = rpcClient(api, await api.signUp('d@anphat.vn', 'Dũng'))
  cId = (await c.me.get()).user.id; dId = (await d.me.get()).user.id
  spaceId = (await a.spaces.create({ name: 'Phòng Kho', userIds: [cId] })).id
  otherSpace = (await a.spaces.create({ name: 'Phòng Khác' })).id
  await sys().insert(schema.connector).values({ id: 'cn-mcp', orgId, kind: 'mcp', label: 'Máy chủ MCP', url: 'https://mcp.example.test/mcp', createdBy: aId })
  const [mine] = await sys().insert(schema.connection).values({ orgId, connectorId: 'cn-mcp', userId: aId, accountLabel: 'a@x', accessToken: null,
    toolsCache: { tools: [{ name: 'doc', description: 'Đọc', kind: 'read', inputSchema: { type: 'object' } }, { name: 'ghi', description: 'Ghi', kind: 'write', inputSchema: { type: 'object', properties: { x: { type: 'string' } } } }], fetchedAt: new Date().toISOString() }, toolsFetchedAt: new Date() }).returning({ id: schema.connection.id })
  void mine
  await sys().insert(schema.connector).values({ id: 'cn-chung', orgId, kind: 'mcp', label: 'MCP chung', url: 'https://mcp.example.test/chung', createdBy: aId })
  await sys().insert(schema.connection).values({ id: 'conn-chung', orgId, connectorId: 'cn-chung', userId: dId, accountLabel: 'cty@x', shared: true, permissions: ['read'], connectionAll: true, accessToken: null,
    toolsCache: { tools: [{ name: 'doc', description: 'Đọc', kind: 'read', inputSchema: { type: 'object' } }, { name: 'ghi', description: 'Ghi', kind: 'write', inputSchema: { type: 'object' } }], fetchedAt: new Date().toISOString() }, toolsFetchedAt: new Date() })
})
afterAll(async () => { await api?.close() })

test('writesOf: chỉ thao tác ghi, kèm nhãn, nguồn, khoá băm đúng; đọc không tính', async () => {
  const id = await mk(a, graph(call('ghi', 'write'), call('doc', 'read', 'cn-mcp', { kind: 'mine' }, 's_call0002')))
  const w = await a.workflows.writesOf({ id })
  expect(w).toEqual([{ stepId: 's_call0001', stepName: 'Gọi 1', label: 'Máy chủ MCP', op: 'ghi', via: { kind: 'mine' }, key: key('ghi'), args: '', sig: expect.stringMatching(/^[0-9a-f]{64}$/) }])
  // người khác space không thấy: NOT_FOUND
  await expect(d.workflows.writesOf({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('writesOf: kèm tham số rút gọn dạng chữ thuần', async () => {
  const long = 'x'.repeat(300)
  const st = S('s_call0001', 'connector.call', 'Gọi', { connectorId: 'cn-mcp', via: { kind: 'mine' }, op: 'ghi', opKind: 'write', args: { to: 'a@x.vn', n: 5, body: long, obj: { k: 1 }, ref: '{{Bắt đầu.ten}}' } })
  const id = await mk(a, graph(st))
  const [w] = await a.workflows.writesOf({ id })
  expect(w!.args).toContain('to: a@x.vn')
  expect(w!.args).toContain('n: 5')
  expect(w!.args).toContain('ref: {{Bắt đầu.ten}}')
  expect(w!.args).toContain('obj: {"k":1}')
  expect(w!.args).not.toContain(long)
  expect(w!.args.length).toBeLessThanOrEqual(400)
})

test('xuất bản khi đang tắt huỷ đồng ý cũ; chỉ giữ khi người xuất bản gửi đồng ý đúng khoá cho bản này', async () => {
  const id = await mk(a, graph(call('ghi', 'write')))
  await a.workflows.publish({ id })
  await a.workflows.enable({ id, consent: [item('ghi')] })
  await a.workflows.disable({ id })
  expect(await consentOf(id)).toEqual({ userId: aId, items: [item('ghi')] })
  // bản mới do người khác xuất bản: đồng ý của a không còn
  await c.workflows.publish({ id })
  expect(await consentOf(id)).toBeNull()
  await expect(a.workflows.enable({ id })).rejects.toMatchObject({ data: { code: 'NEED_CONSENT' } })
  await expect(a.workflows.runs.start({ id, input: {} })).rejects.toMatchObject({ data: { code: 'NEED_CONSENT' } })
  // chính a xuất bản lại không gửi đồng ý: cũng huỷ
  await a.workflows.enable({ id, consent: [item('ghi')] })
  await a.workflows.disable({ id })
  await a.workflows.publish({ id })
  expect(await consentOf(id)).toBeNull()
  // gửi đồng ý: khoá lạ bị bỏ, khoá đúng giữ, thuộc người xuất bản
  await a.workflows.publish({ id, consent: [item('ghi'), { key: 'khoa-la', sig: 'x' }] })
  expect(await consentOf(id)).toEqual({ userId: aId, items: [item('ghi')] })
  expect((await a.workflows.enable({ id })).ok).toBe(true)
  await a.workflows.disable({ id })
  await expect(c.workflows.enable({ id })).rejects.toMatchObject({ data: { code: 'NEED_CONSENT' } })
})

test('xuất bản khi chưa bật: không cần đồng ý và không lưu đồng ý', async () => {
  const id = await mk(a, graph(call('ghi', 'write')))
  await a.workflows.publish({ id })
  expect(await consentOf(id)).toBeNull()
})

test('writesOf và NEED_CONSENT: tham số hiện tên bước, không lộ mã bước thô {{s_xxx.…}}', async () => {
  const st = S('s_call0001', 'connector.call', 'Gọi', { connectorId: 'cn-mcp', via: { kind: 'mine' }, op: 'ghi', opKind: 'write', args: { to: '{{s_trig0001.email}}', body: 'Chào {{s_trig0001.ten}}' } })
  const id = await mk(a, graph(st))
  const [w] = await a.workflows.writesOf({ id })
  expect(w!.args).toContain('{{Bắt đầu.email}}')
  expect(w!.args).toContain('Chào {{Bắt đầu.ten}}')
  expect(w!.args).not.toMatch(/s_trig0001/)
  await a.workflows.publish({ id })
  const e = await a.workflows.enable({ id }).catch((r) => r)
  expect(e.data.writes[0].args).not.toMatch(/s_trig0001/)
  expect(w!.key).toBe(e.data.writes[0].key)
})

test('NEED_CONSENT (Bật và Chạy tay) trả data.writes kèm args chữ thuần như writesOf', async () => {
  const st = S('s_call0001', 'connector.call', 'Gọi', { connectorId: 'cn-mcp', via: { kind: 'mine' }, op: 'ghi', opKind: 'write', args: { to: 'a@x.vn', n: 5 } })
  const id = await mk(a, graph(st))
  await a.workflows.publish({ id })
  const e1 = await a.workflows.enable({ id }).catch((r) => r)
  expect(e1.data.writes[0].args).toMatch(/^(to: a@x.vn; n: 5|n: 5; to: a@x.vn)$/)
  rt.length = 0
  const e2 = await a.workflows.runs.start({ id, input: {} }).catch((r) => r)
  expect(e2.data.writes[0].args).toMatch(/^(to: a@x.vn; n: 5|n: 5; to: a@x.vn)$/)
})

test('enable: thiếu, giả hay cũ thì NEED_CONSENT kèm danh sách; đủ thì lưu {userId, keys}; cùng người không hỏi lại', async () => {
  const id = await mk(a, graph(call('ghi', 'write')))
  await a.workflows.publish({ id })
  const e1 = await a.workflows.enable({ id }).catch((r) => r)
  expect(e1).toMatchObject({ code: 'BAD_REQUEST', data: { code: 'NEED_CONSENT', writes: [{ stepId: 's_call0001', key: key('ghi'), op: 'ghi' }] } })
  await expect(a.workflows.enable({ id, consent: ['khoa-gia'] })).rejects.toMatchObject({ data: { code: 'NEED_CONSENT' } })
  await expect(a.workflows.enable({ id, consent: [item('ghi'), item('khac')] })).rejects.toMatchObject({ data: { code: 'NEED_CONSENT' } })
  expect((await a.workflows.enable({ id, consent: [item('ghi')] })).ok).toBe(true)
  expect(await consentOf(id)).toEqual({ userId: aId, items: [item('ghi')] })
  await a.workflows.disable({ id })
  expect((await a.workflows.enable({ id })).ok).toBe(true)
})

test('đổi run_as thì phải đồng ý lại: người khác bật thì thiếu, đồng ý xong thì quyền là của họ', async () => {
  const id = await mk(a, graph(call('ghi', 'write')))
  await a.workflows.publish({ id })
  await a.workflows.enable({ id, consent: [item('ghi')] })
  await a.workflows.disable({ id })
  await expect(c.workflows.enable({ id })).rejects.toMatchObject({ data: { code: 'NEED_CONSENT' } })
  await c.workflows.enable({ id, consent: [item('ghi')] })
  expect(await consentOf(id)).toEqual({ userId: cId, items: [item('ghi')] })
})

test('xuất bản khi đang bật: thao tác ghi mới cần đồng ý; đồ không có thao tác ghi thì không hỏi (tương thích)', async () => {
  const id = await mk(a, graph(call('doc', 'read')))
  await a.workflows.publish({ id })
  expect((await a.workflows.enable({ id })).ok).toBe(true)
  expect(await consentOf(id)).toEqual({ userId: aId, items: [] })
  const ws = await a.workflows.get({ id })
  await a.workflows.saveDraft({ id, graph: graph(call('ghi', 'write', 'cn-mcp', { kind: 'mine' }, 's_call0003')), revision: ws.draftRevision })
  await expect(a.workflows.publish({ id })).rejects.toMatchObject({ data: { code: 'NEED_CONSENT' } })
  await a.workflows.publish({ id, consent: [item('ghi')] })
  expect(await consentOf(id)).toEqual({ userId: aId, items: [item('ghi')] })
})

test('runs.start: ghi cần đồng ý trong lời gọi; đủ thì gửi runtime đúng danh sách; không có ghi thì không cần', async () => {
  const id = await mk(a, graph(call('ghi', 'write')))
  await a.workflows.publish({ id })
  await expect(a.workflows.runs.start({ id, input: {} })).rejects.toMatchObject({ data: { code: 'NEED_CONSENT' } })
  await expect(a.workflows.runs.start({ id, input: {}, consent: [{ key: 'giả', sig: 'giả' }] })).rejects.toMatchObject({ data: { code: 'NEED_CONSENT' } })
  expect(starts().length).toBe(0)
  await a.workflows.runs.start({ id, input: {}, consent: [item('ghi')] })
  expect(starts().at(-1)![1]).toMatchObject({ workflowId: id, runAs: aId, consent: [item('ghi')] })
  const rd = await mk(a, graph(call('doc', 'read')))
  await a.workflows.publish({ id: rd })
  await a.workflows.runs.start({ id: rd, input: {} })
  expect(starts().at(-1)![1].workflowId).toBe(rd)
})

test('connectorOptions: kết nối riêng của chính người gọi, dùng chung mở cho space; người ngoài space NOT_FOUND', async () => {
  const mine = await a.workflows.connectorOptions({ spaceId })
  expect(mine.find((o) => o.connectorId === 'cn-mcp')).toMatchObject({ label: 'Máy chủ MCP', kind: 'mcp', mine: true, shared: [] })
  expect(mine.find((o) => o.connectorId === 'cn-chung')).toMatchObject({ mine: false, shared: [{ connectionId: 'conn-chung', account: 'cty@x', permissions: ['read'] }] })
  const theirs = await c.workflows.connectorOptions({ spaceId })
  expect(theirs.find((o) => o.connectorId === 'cn-mcp')).toMatchObject({ mine: false })
  await expect(d.workflows.connectorOptions({ spaceId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  void otherSpace
})

test('connectorOps: thao tác kèm loại, mô tả và schema; kết nối chung chỉ đọc không liệt kê thao tác ghi; kết nối của người khác bị từ chối', async () => {
  const ops = await a.workflows.connectorOps({ spaceId, connectorId: 'cn-mcp', via: { kind: 'mine' } })
  expect(ops.map((o) => [o.op, o.kind]).sort()).toEqual([['doc', 'read'], ['ghi', 'write']])
  expect(ops.find((o) => o.op === 'ghi')!.schema).toMatchObject({ properties: { x: { type: 'string' } } })
  const shared = await a.workflows.connectorOps({ spaceId, connectorId: 'cn-chung', via: { kind: 'shared', connectionId: 'conn-chung' } })
  expect(shared.map((o) => o.op)).toEqual(['doc'])
  await expect(c.workflows.connectorOps({ spaceId, connectorId: 'cn-mcp', via: { kind: 'mine' } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('sig: băm toàn bộ tham số, khác khi chỉ khác phần bị cắt khỏi chuỗi rút gọn; NEED_CONSENT cũng kèm sig', async () => {
  const mkWith = (tail: string) => mk(a, graph(S('s_call0001', 'connector.call', 'Gọi', { connectorId: 'cn-mcp', via: { kind: 'mine' }, op: 'ghi', opKind: 'write', args: { body: `${'x'.repeat(300)}${tail}` } })))
  const [i1, i2, i3] = [await mkWith('A'), await mkWith('B'), await mkWith('A')]
  const [w1] = await a.workflows.writesOf({ id: i1 }); const [w2] = await a.workflows.writesOf({ id: i2 }); const [w3] = await a.workflows.writesOf({ id: i3 })
  expect(w1!.args).toBe(w2!.args)
  expect(w1!.sig).toMatch(/^[0-9a-f]{64}$/)
  expect(w1!.sig).not.toBe(w2!.sig)
  expect(w1!.sig).toBe(w3!.sig)
  await a.workflows.publish({ id: i1 })
  const e = await a.workflows.enable({ id: i1 }).catch((r) => r)
  expect(e.data.writes[0].sig).toBe(w1!.sig)
})

test('danh sách trả currentVersionId; Bật với mã bản cũ → STALE, không bật', async () => {
  const id = await mk(a, graph(call('doc', 'read')))
  const v1 = await a.workflows.publish({ id })
  const row = (await a.workflows.list({ spaceId })).find((x) => x.id === id)!
  expect(row.currentVersionId).toBe(v1.versionId)
  await a.workflows.publish({ id })
  await expect(a.workflows.enable({ id, versionId: v1.versionId })).rejects.toMatchObject({ data: { code: 'STALE' } })
  expect((await a.workflows.list({ spaceId })).find((x) => x.id === id)!.status).not.toBe('on')
})

const par = (a: unknown, b: unknown): Graph => ({ steps: [S('s_trig0001', 'trigger.manual', 'Bắt đầu', { fields: [] }), S('s_if000001', 'logic.if', 'Rẽ', { conditions: [{ left: 'a', op: 'eq', right: 'a' }] }), a, b], edges: [{ from: 's_trig0001', port: 'next', to: 's_if000001' }, { from: 's_if000001', port: 'true', to: (a as { id: string }).id }, { from: 's_if000001', port: 'false', to: (b as { id: string }).id }] }) as Graph
const withArgs = (args: Record<string, unknown>, name = 'Gọi', id = 's_call0001') => S(id, 'connector.call', name, { connectorId: 'cn-mcp', via: { kind: 'mine' }, op: 'ghi', opKind: 'write', args })
const edit = async (id: string, g: Graph) => { const w = await a.workflows.get({ id }); await a.workflows.saveDraft({ id, graph: g, revision: w.draftRevision }) }

test('đổi một tham số rồi xuất bản (đang bật) không kèm đồng ý: NEED_CONSENT đúng thao tác đó; đổi tên bước thì không hỏi lại', async () => {
  const two = (to: string, name = 'Gọi A') => par(withArgs({ to }, name, 's_call0001'), withArgs({ x: 1 }, 'Gọi B', 's_call0002'))
  const id = await mk(a, two('a@x.vn'))
  await a.workflows.publish({ id })
  await a.workflows.enable({ id, consent: [item('ghi', { to: 'a@x.vn' }), item('ghi', { x: 1 })] })
  // đổi tên bước: không hỏi lại
  await edit(id, two('a@x.vn', 'Tên mới'))
  await a.workflows.publish({ id })
  // đổi tham số của bước A: hỏi đúng bước A
  await edit(id, two('khac@x.vn'))
  const e = await a.workflows.publish({ id }).catch((r) => r)
  expect(e).toMatchObject({ data: { code: 'NEED_CONSENT' } })
  expect(e.data.writes.map((w: { stepId: string }) => w.stepId)).toEqual(['s_call0001'])
  expect(e.data.writes[0].sig).toBe(item('ghi', { to: 'khac@x.vn' }).sig)
  await a.workflows.publish({ id, consent: [item('ghi', { to: 'khac@x.vn' })] })
  expect(await consentOf(id)).toEqual({ userId: aId, items: [item('ghi', { to: 'khac@x.vn' }), item('ghi', { x: 1 })] })
})

test('sig giả: từ chối và trả danh sách đầy đủ; chuỗi khoá cũ (không sig) coi là thiếu', async () => {
  const g = par(withArgs({ to: 'a' }, 'A', 's_call0001'), withArgs({ to: 'b' }, 'B', 's_call0002'))
  const id = await mk(a, g)
  await a.workflows.publish({ id })
  const e = await a.workflows.enable({ id, consent: [item('ghi', { to: 'a' }), { key: key('ghi'), sig: 'gia' }] }).catch((r) => r)
  expect(e.data.code).toBe('NEED_CONSENT')
  expect(e.data.writes.map((w: { stepId: string }) => w.stepId)).toEqual(['s_call0001', 's_call0002'])
  const old = await a.workflows.enable({ id, consent: [key('ghi')] }).catch((r) => r)
  expect(old.data.code).toBe('NEED_CONSENT')
  expect(old.data.writes.length).toBe(2)
  expect((await a.workflows.enable({ id, consent: [item('ghi', { to: 'a' }), item('ghi', { to: 'b' })] })).ok).toBe(true)
})

test('đồng ý dạng cũ (keys + versionId) chạy tiếp ở đúng bản; bản mới thì hỏi', async () => {
  const id = await mk(a, graph(call('ghi', 'write')))
  const v1 = await a.workflows.publish({ id })
  await sys().update(schema.workflow).set({ consent: { userId: aId, keys: [key('ghi')], versionId: v1.versionId } }).where(eq(schema.workflow.id, id))
  rt.length = 0
  await a.workflows.runs.start({ id, input: {} }) // không gửi đồng ý: dạng cũ đủ cho đúng bản này
  expect(starts().at(-1)![1].consent).toEqual([item('ghi')])
  expect((await a.workflows.enable({ id })).ok).toBe(true)
  expect(await consentOf(id)).toEqual({ userId: aId, items: [item('ghi')] })
  // bản mới: dạng cũ không phủ
  await a.workflows.disable({ id })
  await sys().update(schema.workflow).set({ consent: { userId: aId, keys: [key('ghi')], versionId: v1.versionId } }).where(eq(schema.workflow.id, id))
  await a.workflows.publish({ id })
  await sys().update(schema.workflow).set({ consent: { userId: aId, keys: [key('ghi')], versionId: v1.versionId } }).where(eq(schema.workflow.id, id))
  await expect(a.workflows.enable({ id })).rejects.toMatchObject({ data: { code: 'NEED_CONSENT' } })
  await expect(a.workflows.runs.start({ id, input: {} })).rejects.toMatchObject({ data: { code: 'NEED_CONSENT' } })
})

test('STALE ở Xuất bản, Bật, Chạy mang data.writes của bản mới', async () => {
  const id = await mk(a, graph(withArgs({ to: 'cu' })))
  const v1 = await a.workflows.publish({ id })
  const w0 = await a.workflows.get({ id })
  await edit(id, graph(withArgs({ to: 'moi' })))
  const stalePub = await a.workflows.publish({ id, revision: w0.draftRevision }).catch((r) => r)
  expect(stalePub).toMatchObject({ data: { code: 'STALE' } })
  expect(stalePub.data.writes).toEqual([expect.objectContaining({ stepId: 's_call0001', sig: item('ghi', { to: 'moi' }).sig })])
  const v2 = await a.workflows.publish({ id })
  const staleOn = await a.workflows.enable({ id, versionId: v1.versionId }).catch((r) => r)
  expect(staleOn).toMatchObject({ data: { code: 'STALE', versionId: v2.versionId } })
  expect(staleOn.data.writes).toEqual([expect.objectContaining({ sig: item('ghi', { to: 'moi' }).sig })])
  staleVersion = v1.versionId
  const staleRun = await a.workflows.runs.start({ id, input: {}, versionId: v1.versionId }).catch((r) => r)
  expect(staleRun).toMatchObject({ data: { code: 'STALE', versionId: v2.versionId } })
  expect(staleRun.data.writes).toEqual([expect.objectContaining({ sig: item('ghi', { to: 'moi' }).sig })])
})
