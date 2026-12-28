// NC24 Task 13: xuất/nhập tệp workflow, mẫu, bản sao nháp (liệt kê, hoàn tác).
import { afterAll, beforeAll, expect, test } from 'vitest'
import { and, eq } from 'drizzle-orm'
import type { Graph } from '@aris/contracts/workflows'
import { saveBackup, getWorkflow, schema } from '@aris/db'
import { WORKFLOW_TEMPLATES } from '@aris/contracts/workflow-templates'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

type Rpc = ReturnType<typeof rpcClient>
let api: TestApi
let a: Rpc, c: Rpc, d: Rpc, x: Rpc
let aId: string, cId: string, orgId: string, spaceId: string, otherSpace: string
let botId: string, otherBot: string, tableId: string, otherTable: string
const sys = () => api.deps.systemDb
let n = 0

const S = (id: string, kind: string, name: string, config: unknown) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
const COL = { ten: 'c_ten', han: 'c_due', tt: 'c_tt' }
const OPT = 'o_moi'
const graphOf = (): Graph => ({
  steps: [
    S('s_trig0001', 'trigger.channel', 'Tin kênh', { channelId: 'ch-zalo', roomId: null, match: { mode: 'any', value: '' }, guestsOnly: true }),
    S('s_read0001', 'table.read', 'Tìm khách', { tableId, match: 'all', filters: [{ column: COL.tt, op: 'eq', value: OPT }], sort: [{ column: COL.han, dir: 'desc' }], limit: 20, columns: [COL.ten] }),
    S('s_bot00001', 'bot.task', 'Soạn', { botId, instruction: `Khách {{s_read0001.first.values.${COL.ten}}}`, fields: [], timeoutMin: 60 }),
    S('s_appr0001', 'wait.approval', 'Duyệt', { approvers: [cId], proposal: 'Gửi {{s_bot00001.text}}', choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }], hours: 72 }),
    S('s_call0001', 'connector.call', 'Gọi', { connectorId: 'cn-mcp', via: { kind: 'mine' }, op: 'ghi', opKind: 'write', args: { ten: `{{s_read0001.first.values.${COL.ten}}}` } }),
  ],
  edges: [{ from: 's_trig0001', port: 'next', to: 's_read0001' }, { from: 's_read0001', port: 'found', to: 's_bot00001' }, { from: 's_bot00001', port: 'done', to: 's_appr0001' }, { from: 's_appr0001', port: 'approve', to: 's_call0001' }],
}) as Graph
const originals = () => [botId, tableId, 'ch-zalo', 'cn-mcp', cId, COL.ten, COL.han, COL.tt, OPT]
const mk = async (client: Rpc, g: Graph = graphOf(), name = `Quy trình ${++n}`) => (await client.workflows.create({ spaceId, name, graph: g })).id
const countIn = async (sp = spaceId) => (await a.workflows.list({ spaceId: sp })).length

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  const me = await a.me.get(); aId = me.user.id; orgId = me.org.id
  await a.members.invite({ email: 'c@anphat.vn', role: 'member' })
  await a.members.invite({ email: 'd@anphat.vn', role: 'member' })
  c = rpcClient(api, await api.signUp('c@anphat.vn', 'Bảo'))
  d = rpcClient(api, await api.signUp('d@anphat.vn', 'Dũng'))
  x = rpcClient(api, await api.signUp('x@khac.vn', 'Người ngoài'))
  cId = (await c.me.get()).user.id
  spaceId = (await a.spaces.create({ name: 'Phòng Kho', userIds: [cId] })).id
  otherSpace = (await a.spaces.create({ name: 'Phòng Khác' })).id
  botId = (await a.bots.create({ spaceId, name: 'Bot chăm khách' })).id
  otherBot = (await a.bots.create({ spaceId: otherSpace, name: 'Bot space khác' })).id
  const cols = [{ id: COL.ten, name: 'Tên khách', type: 'text' as const }, { id: COL.han, name: 'Hạn', type: 'date' as const, date: { withTime: false } },
    { id: COL.tt, name: 'Trạng thái', type: 'select' as const, select: { multi: false, options: [{ id: OPT, label: 'Mới', color: 'blue' as const }] } }]
  tableId = (await a.tables.create({ spaceId, name: 'Khách hàng', columns: cols })).id
  otherTable = (await a.tables.create({ spaceId: otherSpace, name: 'Bảng space khác', columns: cols })).id
  await sys().insert(schema.channel).values({ id: 'ch-zalo', orgId, spaceId, ownerId: aId, kind: 'telegram', name: 'Zalo cửa hàng', autoReplyStrangers: true, credential: 'x', externalRef: 'ch-zalo' } as never)
  for (const i of [1, 2]) await sys().insert(schema.channel).values({ id: `ch-doi${i}`, orgId, spaceId, ownerId: aId, kind: 'telegram', name: 'Zalo đôi', autoReplyStrangers: true, credential: 'x', externalRef: `ch-doi${i}` } as never)
  await sys().insert(schema.connector).values({ id: 'cn-mcp', orgId, kind: 'mcp', label: 'Máy chủ MCP', url: 'https://mcp.example.test/mcp', createdBy: aId })
  await sys().insert(schema.connection).values({ orgId, connectorId: 'cn-mcp', userId: aId, accountLabel: 'a@x', accessToken: null,
    toolsCache: { tools: [{ name: 'ghi', description: 'Ghi', kind: 'write', inputSchema: { type: 'object' } }], fetchedAt: new Date().toISOString() } } as never)
})
afterAll(async () => { await api?.close() })

test('export: không còn mã gốc nào, có nhãn ở needs; bản xuất bản và nháp; người ngoài NOT_FOUND', async () => {
  const id = await mk(a)
  const out = await a.workflows.export({ id })
  expect(out.filename).toMatch(/\.aris-workflow\.json$/)
  const json = JSON.stringify(out.file)
  for (const o of originals()) expect(json, o).not.toContain(o)
  expect(out.file).toMatchObject({ format: 'aris-workflow', version: 1 })
  const names = out.file.needs.map((x) => `${x.kind}:${x.name}`)
  expect(names).toEqual(expect.arrayContaining(['bot:Bot chăm khách', 'table:Khách hàng', 'channel:Zalo cửa hàng', 'connector:Máy chủ MCP', 'person:Bảo', 'column:Trạng thái']))
  expect(json).toContain('{{s_read0001.first.values.Tên khách}}')
  // phiên bản hiện hành khác nháp
  const pub = await a.workflows.publish({ id })
  const g = graphOf()
  await a.workflows.saveDraft({ id, graph: { ...g, steps: g.steps.slice(0, 3), edges: g.edges.slice(0, 2) } as Graph, revision: 1 })
  expect((await a.workflows.export({ id })).file.graph.steps).toHaveLength(3)
  const v = await a.workflows.versions.list({ id })
  expect(v[0]!.id).toBe(pub.versionId)
  expect((await a.workflows.export({ id, versionId: pub.versionId })).file.graph.steps).toHaveLength(5)
  await expect(d.workflows.export({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(x.workflows.export({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  const other = await mk(a, graphOf(), 'Khác')
  await expect(a.workflows.export({ id: other, versionId: pub.versionId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('importFile dryRun: không tạo gì; gợi ý chỉ khi trùng tên duy nhất', async () => {
  const id = await mk(a)
  const { file } = await a.workflows.export({ id })
  // thêm bước gọi theo tên kênh trùng hai kênh trong space
  file.graph.steps.push(S('s_dup00001', 'send.message', 'Gửi kênh', { to: 'channel', channelId: '', threadId: '', text: 'x' }) as never)
  file.needs.push({ stepId: 's_dup00001', path: '/channelId', kind: 'channel', name: 'Zalo đôi' })
  file.graph.steps.push(S('s_bot00002', 'bot.task', 'Bot lạ', { botId: '', instruction: 'x', fields: [], timeoutMin: 60 }) as never)
  file.needs.push({ stepId: 's_bot00002', path: '/botId', kind: 'bot', name: 'Không có bot này' })
  const before = await countIn()
  const r = await a.workflows.importFile({ spaceId, file: JSON.stringify(file), dryRun: true })
  expect(await countIn()).toBe(before)
  expect(r.id).toBeNull()
  const nameOf = (i: number) => `${r.needs[i]!.kind}:${r.needs[i]!.name}`
  const sug = r.suggestions.map((s) => nameOf(s.need))
  expect(sug).toEqual(expect.arrayContaining(['bot:Bot chăm khách', 'table:Khách hàng', 'channel:Zalo cửa hàng', 'connector:Máy chủ MCP', 'person:Bảo']))
  expect(sug).not.toContain('channel:Zalo đôi')
  expect(sug).not.toContain('bot:Không có bot này')
  expect(r.suggestions.find((s) => nameOf(s.need) === 'bot:Bot chăm khách')!.id).toBe(botId)
})

test('importFile: luôn nháp mới, mã bước mới, báo lỗi/đồng ý/ghim/chạy dưới tên trống, người nhập thành người tạo', async () => {
  const src = await mk(a)
  const { file } = await a.workflows.export({ id: src })
  file.name = 'Bản nhập'
  file.description = 'Từ tệp'
  const r = await c.workflows.importFile({ spaceId, file: JSON.stringify(file) })
  expect(r.id).toBeTruthy()
  const w = await c.workflows.get({ id: r.id! })
  expect(w).toMatchObject({ name: 'Bản nhập', description: 'Từ tệp', status: 'draft', draftRevision: 1, currentVersion: null, runAs: null, createdBy: cId, pins: {}, alert: { mode: 'first', userIds: [] } })
  const row = await sys().select().from(schema.workflow).where(eq(schema.workflow.id, r.id!))
  expect(row[0]!.consent).toBeNull()
  expect(w.draft.steps.map((s) => s.id).some((i) => graphOf().steps.some((o) => o.id === i))).toBe(false)
  const bot = w.draft.steps.find((s) => s.kind === 'bot.task')!
  expect(bot.config).toMatchObject({ botId: '' })
  expect(JSON.stringify(w.draft)).not.toContain(botId)
  expect(r.applied).toEqual([])
  // người ngoài space
  await expect(d.workflows.importFile({ spaceId, file: JSON.stringify(file) })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  const audit = await sys().select().from(schema.auditEvent).where(and(eq(schema.auditEvent.orgId, orgId), eq(schema.auditEvent.targetId, r.id!)))
  expect(audit.map((e) => e.action)).toEqual(['workflows.create'])
})

test('importFile với picks: điền mã hợp lệ, bỏ mã ngoài space, nối cột theo tên và cảnh báo cột không thấy', async () => {
  const { file } = await a.workflows.export({ id: await mk(a) })
  const dry = await a.workflows.importFile({ spaceId, file: JSON.stringify(file), dryRun: true })
  const idx = (kind: string, name: string) => dry.needs.findIndex((x) => x.kind === kind && x.name === name)
  const picks = [
    { need: idx('bot', 'Bot chăm khách'), id: botId }, { need: idx('table', 'Khách hàng'), id: tableId },
    { need: idx('channel', 'Zalo cửa hàng'), id: 'ch-zalo' }, { need: idx('person', 'Bảo'), id: cId },
  ]
  const r = await a.workflows.importFile({ spaceId, file: JSON.stringify(file), picks })
  expect(r.applied.sort()).toEqual(picks.map((p) => p.need).sort())
  const w = await a.workflows.get({ id: r.id! })
  const by = (k: string) => w.draft.steps.find((s) => s.kind === k)!
  expect(by('bot.task').config).toMatchObject({ botId, instruction: `Khách {{${by('table.read').id}.first.values.${COL.ten}}}` })
  expect(by('table.read').config).toMatchObject({ tableId, filters: [{ column: COL.tt, value: OPT }], sort: [{ column: COL.han }], columns: [COL.ten] })
  expect(by('wait.approval').config).toMatchObject({ approvers: [cId] })
  expect(r.warnings).toEqual([])
  // bot space khác, bảng space khác, người ngoài space: bỏ qua có cảnh báo
  const bad = await a.workflows.importFile({ spaceId, file: JSON.stringify(file), picks: [{ need: idx('bot', 'Bot chăm khách'), id: otherBot }, { need: idx('table', 'Khách hàng'), id: otherTable }, { need: idx('person', 'Bảo'), id: (await d.me.get()).user.id }] })
  expect(bad.applied).toEqual([])
  expect(bad.warnings.length).toBe(3)
  const w2 = await a.workflows.get({ id: bad.id! })
  expect(JSON.stringify(w2.draft)).not.toContain(otherBot)
  expect(JSON.stringify(w2.draft)).not.toContain(otherTable)
  // một chỗ trống không phải của loại đó: bỏ qua
  const wrong = await a.workflows.importFile({ spaceId, file: JSON.stringify(file), dryRun: true, picks: [{ need: idx('bot', 'Bot chăm khách'), id: tableId }] })
  expect(wrong.applied).toEqual([])
  // cột đổi tên ở bảng: không nối được thì giữ tên và cảnh báo
  await a.tables.columns.save({ tableId, expectedRev: (await a.tables.get({ tableId })).schemaRev, columns: (await a.tables.get({ tableId })).columns.map((col) => (col.id === COL.ten ? { ...col, name: 'Họ tên' } : col)) })
  const miss = await a.workflows.importFile({ spaceId, file: JSON.stringify(file), picks: [{ need: idx('table', 'Khách hàng'), id: tableId }] })
  expect(miss.warnings.some((m) => m.includes('Tên khách'))).toBe(true)
  const w3 = await a.workflows.get({ id: miss.id! })
  expect(JSON.stringify(w3.draft)).toContain('Tên khách')
})

test('importFile từ chối tệp hỏng bằng BAD_REQUEST tiếng Việt, không tạo gì', async () => {
  const { file } = await a.workflows.export({ id: await mk(a) })
  const before = await countIn()
  const msg = (f: string) => a.workflows.importFile({ spaceId, file: f }).then(() => '', (e: { code: string; message: string }) => `${e.code}:${e.message}`)
  expect(await msg('không phải json')).toMatch(/^BAD_REQUEST:.*JSON/)
  expect(await msg(JSON.stringify({ ...file, format: 'khac' }))).toMatch(/^BAD_REQUEST:.*tệp quy trình/)
  expect(await msg(JSON.stringify({ ...file, version: 2 }))).toMatch(/^BAD_REQUEST:.*phiên bản/)
  expect(await msg('x'.repeat(1024 * 1024 + 10))).toMatch(/^BAD_REQUEST:.*1 MB/)
  expect(await msg(JSON.stringify(file).replace('"graph":{', '"graph":{"__proto__":{"a":1},'))).toMatch(/^BAD_REQUEST:.*không được phép/)
  const many = { ...file, graph: { steps: Array.from({ length: 61 }, (_, i) => ({ ...file.graph.steps[0]!, id: `s_${String(i).padStart(8, '0')}`, name: `B${i}` })), edges: [] } }
  expect(await msg(JSON.stringify(many))).toMatch(/^BAD_REQUEST:.*60/)
  expect(await countIn()).toBe(before)
  await expect(a.workflows.importFile({ spaceId })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(a.workflows.importFile({ spaceId, file: 'x', template: 'customer-request' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('templates: 5 mẫu có nhãn chỗ trống; mẫu nào cũng nhập được thành nháp', async () => {
  const list = await a.workflows.templates()
  expect(list.map((t) => t.id)).toEqual(WORKFLOW_TEMPLATES.map((t) => t.id))
  expect(list).toHaveLength(5)
  for (const t of list) {
    expect(t.needs.length).toBeGreaterThan(0)
    const r = await a.workflows.importFile({ spaceId, template: t.id })
    const w = await a.workflows.get({ id: r.id! })
    expect(w).toMatchObject({ status: 'draft', name: t.name })
    expect(w.draft.steps.length).toBe(t.stepCount)
  }
  await expect(a.workflows.importFile({ spaceId, template: 'khong-co' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(d.workflows.importFile({ spaceId, template: 'customer-request' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

const backup = (workflowId: string, graph: Graph) => sys().transaction(async (tx) => saveBackup(tx, { workflow: await getWorkflow(tx, workflowId), botId, byUserId: aId }).then(async (b) => {
  await tx.update(schema.workflowDraftBackup).set({ graph }).where(eq(schema.workflowDraftBackup.id, b.id))
  return b.id
}))

test('backups.list: thành viên thấy bản sao kèm đồ và người; người ngoài NOT_FOUND', async () => {
  const id = await mk(a)
  const old = graphOf()
  const b = await backup(id, old)
  const list = await c.workflows.backups.list({ id })
  expect(list).toHaveLength(1)
  expect(list[0]).toMatchObject({ id: b, revision: 1, botId, by: { id: aId, name: 'Minh Anh' }, restoredAt: null })
  expect(list[0]!.graph.steps).toHaveLength(old.steps.length)
  await expect(d.workflows.backups.list({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(x.workflows.backups.list({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('backups.restore: chép vào nháp, đúng workflow và revision; STALE, lưu trữ, người ngoài, bản của quy trình khác', async () => {
  const id = await mk(a)
  const old = graphOf()
  const b = await backup(id, old)
  await a.workflows.saveDraft({ id, graph: { steps: [old.steps[0]!], edges: [] } as Graph, revision: 1 })
  const rev = (await a.workflows.get({ id })).draftRevision
  await expect(a.workflows.backups.restore({ id, backupId: b, revision: rev - 1 })).rejects.toMatchObject({ code: 'CONFLICT', data: { code: 'STALE' } })
  expect((await a.workflows.get({ id })).draft.steps).toHaveLength(1)
  await expect(d.workflows.backups.restore({ id, backupId: b, revision: rev })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(x.workflows.backups.restore({ id, backupId: b, revision: rev })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  // bản sao của quy trình khác không dùng được cho quy trình này
  const other = await mk(a, graphOf(), 'Quy trình kia')
  const ob = await backup(other, old)
  await expect(a.workflows.backups.restore({ id, backupId: ob, revision: rev })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  const r = await c.workflows.backups.restore({ id, backupId: b, revision: rev })
  expect(r.revision).toBe(rev + 1)
  const w = await a.workflows.get({ id })
  expect(w.draft.steps).toHaveLength(old.steps.length)
  expect(w.draftRevision).toBe(rev + 1)
  expect((await a.workflows.backups.list({ id }))[0]!.restoredAt).not.toBeNull()
  const acts = (await sys().select().from(schema.auditEvent).where(and(eq(schema.auditEvent.orgId, orgId), eq(schema.auditEvent.targetId, id)))).map((e) => e.action)
  expect(acts).toContain('workflows.restore_draft')
  // đã lưu trữ: không sửa được
  await a.workflows.archive({ id })
  await expect(a.workflows.backups.restore({ id, backupId: b, revision: rev + 1 })).rejects.toMatchObject({ code: 'CONFLICT' })
})

test('export: bảng đã lưu trữ vẫn ra tên cột; cột Người bỏ trống; cảnh báo kết nối chung và phòng', async () => {
  const arch = (await a.tables.create({ spaceId, name: 'Bảng cũ', columns: [{ id: 'c_cu_a', name: 'Cột cũ A', type: 'text' as const }, { id: 'c_person_a', name: 'Phụ trách', type: 'person' as const, person: { multi: false } }] })).id
  const g = graphOf()
  g.steps[0]!.config = { channelId: 'ch-zalo', roomId: 'room-1', match: { mode: 'any', value: '' }, guestsOnly: true }
  g.steps.push(S('s_read0002', 'table.read', 'Đọc cũ', { tableId: arch, match: 'all', filters: [{ column: 'c_person_a', op: 'is', value: cId }], sort: [], limit: 5, columns: ['c_cu_a'] }) as never)
  const id = await mk(a, g)
  await a.tables.archive({ tableId: arch })
  const out = await a.workflows.export({ id })
  const json = JSON.stringify(out.file)
  for (const o of ['c_cu_a', 'c_person_a', cId, arch, 'room-1']) expect(json, o).not.toContain(o)
  expect(json).toContain('Cột cũ A')
  expect(out.file.needs.some((n) => n.kind === 'person' && n.path === '/filters/0/value' && n.name === 'Bảo')).toBe(true)
  expect(out.warnings.some((w) => w.includes('phòng'))).toBe(true)
})
