// NC24 Task 5: bước "Tìm dòng" (table.read).
import { randomBytes, randomUUID } from 'node:crypto'
import { asc, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { archiveTable, restoreTable, createDb, createRows, createTable, newWrappedSpaceKey, notifyIn, runMigrations, schema, stepRunsOf, type Db } from '@aris/db'
import { newColumnId, newOptionId, type Column } from '@aris/contracts/tables'
import type { Graph } from '@aris/contracts/workflows'
import { WorkflowEngine, testTaint } from '../src/workflows/engine.ts'
import type { StepServices } from '../src/workflows/types.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const svc = { notify: notifyIn, publicUrl: 'https://aris.test', linkSecret: randomBytes(32) } as unknown as StepServices
let engine: WorkflowEngine

const cName = newColumnId(), cTotal = newColumnId(), cStatus = newColumnId(), cDay = newColumnId(), cOwner = newColumnId(), cFile = newColumnId(), cNote = newColumnId()
const oNew = newOptionId(), oDone = newOptionId()
let tableId = '', otherSpaceTable = '', wideTable = '', longTable = '', fullTable = ''
const cRate = newColumnId(), cTags = newColumnId(), cTeam = newColumnId(), cWhen = newColumnId(), cFull = newColumnId()
const oA = newOptionId(), oB = newOptionId()
const wideCols = Array.from({ length: 5 }, () => newColumnId())
const cLong = newColumnId()

const S = (id: string, kind: string, name: string, config: unknown) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
const edge = (from: string, port: string, to: string) => ({ from, port, to })
const TRIG = 's_trig0001', RD = 's_read0001', RD2 = 's_read0002', WR = 's_write001'

let n = 0
interface GoOpts { mode?: 'real' | 'test'; tainted?: boolean; graph?: Graph; input?: unknown }
async function go(cfg: Record<string, unknown>, o: GoOpts = {}) {
  const id = `w${++n}-${randomUUID().slice(0, 6)}`
  const g = o.graph ?? ({
    steps: [S(TRIG, 'trigger.manual', 'Kích hoạt', { fields: [] }), S(RD, 'table.read', 'Tìm', cfg)],
    edges: [edge(TRIG, 'next', RD)],
  } as Graph)
  await db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId: 's1', name: 'Tìm đơn', draft: g, createdBy: 'u1', status: 'on', runAs: 'u1' })
  await db.insert(schema.workflowVersion).values({ id: `v-${id}`, orgId: 'o1', spaceId: 's1', workflowId: id, version: 1, graph: g, publishedBy: 'u1' })
  await db.update(schema.workflow).set({ currentVersionId: `v-${id}` }).where(eq(schema.workflow.id, id))
  const r = await engine.start({ workflowId: id, mode: o.mode ?? 'real', trigger: 'manual', input: o.input ?? {}, tainted: o.tainted ?? false, runAs: 'u1' })
  const [run] = await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, r.runId))
  const steps = await db.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.runId, r.runId)).orderBy(asc(schema.workflowStepRun.seq))
  const outs = await db.transaction((tx) => stepRunsOf(tx, master, run!))
  const step = (sid: string) => steps.find((s) => s.stepId === sid)
  const out = (sid: string) => outs.find((x) => x.stepId === sid)?.outputData as any
  return { rd: step(RD)!, out: out(RD), run: run!, step, outOf: out, steps }
}
const full = (v: Record<string, unknown>) => ({ [cName]: '', [cTotal]: '', [cStatus]: '', [cDay]: '', [cOwner]: '', [cFile]: [], [cNote]: '', ...v })
const seed = async (vals: Record<string, unknown>[], tid = tableId) => db.transaction((tx) => createRows(tx, { tableId: tid, rows: vals, actor: 'user:u1' }))
const clear = async (tid = tableId) => { await db.delete(schema.dataTableRow).where(eq(schema.dataTableRow.tableId, tid)) }

beforeAll(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'lan@x.vn' }, { id: 'u2', name: 'Minh', email: 'minh@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'o1' })
  await db.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 's2', ownerId: 'u1' }])
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }, { spaceId: 's2', userId: 'u1', orgId: 'o1', role: 'owner' }])
  await db.insert(schema.spaceKey).values(['s1', 's2'].map((s) => ({ spaceId: s, orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, s) })))
  const columns: Column[] = [
    { id: cName, name: 'Khách', type: 'text' },
    { id: cTotal, name: 'Tổng', type: 'number', number: { decimals: 0 } },
    { id: cStatus, name: 'Trạng thái', type: 'select', select: { multi: false, options: [{ id: oNew, label: 'Mới', color: 'blue' }, { id: oDone, label: 'Xong', color: 'green' }] } },
    { id: cDay, name: 'Ngày giao', type: 'date', date: { withTime: false } },
    { id: cOwner, name: 'Phụ trách', type: 'person', person: { multi: false } },
    { id: cFile, name: 'Hoá đơn', type: 'file' },
    { id: cNote, name: 'Ghi chú', type: 'text' },
  ]
  const mk = async (spaceId: string, name: string, cols: Column[]) => (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId, name, columns: cols, actor: 'user:u1' }))).id
  tableId = await mk('s1', 'Đơn hàng', columns)
  otherSpaceTable = await mk('s2', 'Bảng space khác', columns)
  wideTable = await mk('s1', 'Bảng rộng', wideCols.map((id, i) => ({ id, name: `Cột ${i}`, type: 'text' as const })))
  fullTable = await mk('s1', 'Bảng đủ kiểu', [
    { id: cFull, name: 'Tên', type: 'text' }, { id: cRate, name: 'Tỉ lệ', type: 'number', number: { decimals: 3 } },
    { id: cTags, name: 'Nhãn', type: 'select', select: { multi: true, options: [{ id: oA, label: 'Gấp', color: 'red' }, { id: oB, label: 'Thường', color: 'blue' }] } },
    { id: cTeam, name: 'Nhóm', type: 'person', person: { multi: true } }, { id: cWhen, name: 'Hẹn', type: 'date', date: { withTime: true } },
    { id: cDay, name: 'Ngày giao', type: 'date', date: { withTime: false } }, { id: cOwner, name: 'Phụ trách', type: 'person', person: { multi: false } },
    { id: cStatus, name: 'Trạng thái', type: 'select', select: { multi: false, options: [{ id: oNew, label: 'Mới', color: 'blue' }, { id: oDone, label: 'Xong', color: 'green' }] } },
  ])
  longTable = await mk('s1', 'Bảng dài', [{ id: cLong, name: 'Nội dung', type: 'text' }])
  engine = new WorkflowEngine({ db, master, svc })
})
afterAll(async () => { vi.restoreAllMocks(); await end?.(); await t?.drop() })

test('thấy / không thấy: đầu ra {count, hasMore, first, rows}, values theo mã cột, cổng đúng', async () => {
  await clear()
  const [a] = await seed([{ [cName]: 'An', [cTotal]: 5 }, { [cName]: 'Bình', [cTotal]: 9 }])
  const hit = await go({ tableId, filters: [{ column: cName, op: 'eq', value: 'An' }] })
  expect(hit.rd.status).toBe('succeeded')
  expect(hit.rd.port).toBe('found')
  expect(hit.out).toEqual({ count: 1, hasMore: false, first: { id: a, values: full({ [cName]: 'An', [cTotal]: 5 }) }, rows: [{ id: a, values: full({ [cName]: 'An', [cTotal]: 5 }) }] })
  const miss = await go({ tableId, filters: [{ column: cName, op: 'eq', value: 'Không ai' }] })
  expect(miss.rd.port).toBe('not_found')
  expect(miss.out).toEqual({ count: 0, hasMore: false, first: null, rows: [] })
})

test('any / all: hợp "hoặc" hay "và", giới hạn và hasMore theo phân trang', async () => {
  await clear()
  await seed([{ [cName]: 'An', [cTotal]: 5 }, { [cName]: 'Bình', [cTotal]: 9 }, { [cName]: 'An', [cTotal]: 9 }])
  const f = [{ column: cName, op: 'eq', value: 'An' }, { column: cTotal, op: 'eq', value: 9 }]
  expect((await go({ tableId, match: 'all', filters: f })).out.count).toBe(1)
  expect((await go({ tableId, match: 'any', filters: f })).out.count).toBe(3)
  const page = await go({ tableId, match: 'any', filters: f, limit: 2 })
  expect(page.out).toMatchObject({ count: 2, hasMore: true })
})

test('sắp xếp theo cột (mã), hướng giảm dần', async () => {
  await clear()
  await seed([{ [cName]: 'a', [cTotal]: 1 }, { [cName]: 'b', [cTotal]: 3 }, { [cName]: 'c', [cTotal]: 2 }])
  const r = await go({ tableId, sort: [{ column: cTotal, dir: 'desc' }] })
  expect(r.out.rows.map((x: any) => x.values[cName])).toEqual(['b', 'c', 'a'])
  expect(r.out.first.values[cName]).toBe('b')
})

test('columns giới hạn các cột trả về (cột không nêu bị bỏ)', async () => {
  await clear()
  await seed([{ [cName]: 'An', [cTotal]: 5, [cNote]: 'x' }])
  const r = await go({ tableId, columns: [cName] })
  expect(r.out.rows[0].values).toEqual({ [cName]: 'An' })  // chỉ cột được chọn, đủ khoá
  const bad = await go({ tableId, columns: ['c_khong_co'] })
  expect(bad.rd).toMatchObject({ status: 'failed', errorCode: 'TABLE_CHANGED' })
})

test('nhãn chọn và người hiện bằng chữ, ngày ISO, tệp chỉ trả tên', async () => {
  await clear()
  const fid = randomUUID()
  await db.insert(schema.file).values({ id: fid, orgId: 'o1', spaceId: 's1', name: 'hd-01.pdf', mime: 'application/pdf', size: 12, data: 'x', folder: 'table', tableId })
  await seed([{ [cName]: 'Có đủ', [cStatus]: oDone, [cOwner]: 'u1', [cDay]: '2026-12-01', [cFile]: [fid] }])
  const r = await go({ tableId })
  expect(r.out.first.values).toEqual(full({ [cName]: 'Có đủ', [cStatus]: 'Xong', [cOwner]: 'Lan', [cDay]: '2026-12-01', [cFile]: ['hd-01.pdf'] }))
  // lọc theo nhãn (chữ) và theo người (tên)
  expect((await go({ tableId, filters: [{ column: cStatus, op: 'is', value: 'Xong' }] })).out.count).toBe(1)
  expect((await go({ tableId, filters: [{ column: cStatus, op: 'is', value: 'Mới' }] })).out.count).toBe(0)
  expect((await go({ tableId, filters: [{ column: cOwner, op: 'is', value: 'Lan' }] })).out.count).toBe(1)
})

test('bảng khác space, đã lưu trữ, không có, cột lọc hoặc sắp xếp không còn → TABLE_CHANGED', async () => {
  const arch = await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Sắp lưu trữ', columns: [{ id: cName, name: 'Khách', type: 'text' }], actor: 'user:u1' }))
  await db.transaction((tx) => archiveTable(tx, { tableId: arch.id, actor: 'user:u1' }))
  for (const tid of [arch.id, otherSpaceTable, 'khong-co-bang']) {
    expect((await go({ tableId: tid })).rd, tid).toMatchObject({ status: 'failed', errorCode: 'TABLE_CHANGED' })
  }
  expect((await go({ tableId, filters: [{ column: 'c_da_xoa', op: 'eq', value: 'x' }] })).rd).toMatchObject({ status: 'failed', errorCode: 'TABLE_CHANGED' })
  expect((await go({ tableId, sort: [{ column: 'c_da_xoa', dir: 'asc' }] })).rd).toMatchObject({ status: 'failed', errorCode: 'TABLE_CHANGED' })
})

test('lọc rỗng sau khi giải biến → INVALID_VALUE, không trả mọi dòng; empty/not_empty thì được', async () => {
  await clear()
  await seed([{ [cName]: 'An' }, { [cNote]: 'chỉ ghi chú' }])
  // Giá trị rỗng sau giải biến (ở đây truyền thẳng chuỗi rỗng/khoảng trắng, mảng có phần tử rỗng).
  for (const value of ['', '   ']) {
    const r = await go({ tableId, filters: [{ column: cName, op: 'eq', value }] })
    expect(r.rd, JSON.stringify(value)).toMatchObject({ status: 'failed', errorCode: 'INVALID_VALUE' })
    expect(r.rd.error).toContain('Khách')
    expect(r.out).toBeNull()
  }
  expect((await go({ tableId, filters: [{ column: cStatus, op: 'any_of', value: [] }] })).rd).toMatchObject({ errorCode: 'INVALID_VALUE' })
  expect((await go({ tableId, filters: [{ column: cStatus, op: 'any_of', value: ['Mới', ''] }] })).rd).toMatchObject({ errorCode: 'INVALID_VALUE' })
  expect((await go({ tableId, filters: [{ column: cName, op: 'empty' }] })).out.count).toBe(1)
  expect((await go({ tableId, filters: [{ column: cName, op: 'not_empty' }] })).out.count).toBe(1)
})

test('sai kiểu (nhãn lạ, số không đọc được, người lạ) → INVALID_VALUE, lời lỗi không lộ giá trị', async () => {
  await clear()
  for (const [col, op, value, secret] of [
    [cStatus, 'is', 'Nhãn bí mật lạ', 'bí mật'], [cTotal, 'gt', 'nhiều "tiền" lắm', 'tiền'], [cOwner, 'is', 'Ai đó không có', 'không có'],
    [cDay, 'after', 'hôm nào đó xa', 'hôm nào'],
  ] as const) {
    const r = await go({ tableId, filters: [{ column: col, op, value }] })
    expect(r.rd, String(secret)).toMatchObject({ status: 'failed', errorCode: 'INVALID_VALUE' })
    expect(r.rd.error).not.toContain(secret)
    expect(r.rd.error).not.toContain(String(value))
  }
})

test('trần 64 KB: 100 dòng to bị cắt ở cuối, hasMore, đầu ra ≤ 64 KB', async () => {
  await clear(longTable)
  await seed(Array.from({ length: 100 }, (_, i) => ({ [cLong]: `${String(i).padStart(3, '0')}${'ạ'.repeat(9000)}` })), longTable)
  const r = await go({ tableId: longTable, limit: 100, sort: [{ column: cLong, dir: 'asc' }] })
  expect(r.rd.status).toBe('succeeded')
  expect(Buffer.byteLength(JSON.stringify(r.out))).toBeLessThanOrEqual(64 * 1024)
  expect(r.out.hasMore).toBe(true)
  expect(r.out.count).toBe(r.out.rows.length)
  expect(r.out.rows.length).toBeGreaterThan(0)
  expect(r.out.rows.length).toBeLessThan(100)
  expect(r.out.rows[0].values[cLong].startsWith('000')).toBe(true)
})

test('một dòng quá cỡ đầu ra → lỗi, không lộ nội dung', async () => {
  await clear(wideTable)
  await seed([Object.fromEntries(wideCols.map((c) => [c, 'bí mật '.repeat(1300)]))], wideTable)
  const r = await go({ tableId: wideTable })
  expect(r.rd).toMatchObject({ status: 'failed', errorCode: 'OTHER_ERROR' })
  expect(r.rd.error).not.toContain('bí mật')
})

test('lần chạy thành nhiễm, taint_seq = seq của bước; nhiễm lần hai cập nhật seq', async () => {
  await clear()
  await seed([{ [cName]: 'An' }])
  const g = {
    steps: [S(TRIG, 'trigger.manual', 'Kích hoạt', { fields: [] }), S(RD, 'table.read', 'Tìm', { tableId }), S(RD2, 'table.read', 'Tìm lại', { tableId })],
    edges: [edge(TRIG, 'next', RD), edge(RD, 'found', RD2)],
  } as Graph
  const r = await go({}, { graph: g })
  expect(r.run.tainted).toBe(true)
  expect(r.step(RD2)!.seq).toBeGreaterThan(r.step(RD)!.seq)
  expect(r.run.taintSeq).toBe(r.step(RD2)!.seq)
  const one = await go({ tableId })
  expect(one.run.taintSeq).toBe(one.rd.seq)
})

test('lần chạy nhiễm sẵn từ kích hoạt: taint_seq = 0, bước lỗi không đổi, bước đọc thành công đẩy lên seq của nó', async () => {
  await clear()
  await seed([{ [cName]: 'An' }])
  const failed = await go({ tableId: 'khong-co-bang' }, { tainted: true })
  expect(failed.run.tainted).toBe(true)
  expect(failed.run.taintSeq).toBe(0)
  const ok = await go({ tableId }, { tainted: true })
  expect(ok.run.taintSeq).toBe(ok.rd.seq)
  expect(ok.run.taintSeq).toBeGreaterThan(0)
  const clean = await go({ tableId: 'khong-co-bang' })
  expect(clean.run.tainted).toBe(false)
  expect(clean.run.taintSeq).toBeNull()
})

test('nhánh sau dùng được {{Tìm.first.values.<mã cột>}}', async () => {
  await clear()
  await seed([{ [cName]: 'Khách Nối', [cTotal]: 1 }])
  const g = {
    steps: [S(TRIG, 'trigger.manual', 'Kích hoạt', { fields: [] }), S(RD, 'table.read', 'Tìm', { tableId, filters: [{ column: cName, op: 'eq', value: 'Khách Nối' }] }),
      S(WR, 'table.write', 'Ghi', { tableId, mode: 'add', values: { [cNote]: `Gặp {{${RD}.first.values.${cName}}}` } })],
    edges: [edge(TRIG, 'next', RD), edge(RD, 'found', WR)],
  } as Graph
  const r = await go({}, { graph: g })
  expect(r.step(WR)!.status).toBe('succeeded')
  const [row] = (await db.select().from(schema.dataTableRow).where(eq(schema.dataTableRow.tableId, tableId))).filter((x) => (x.values as any)[cNote])
  expect((row!.values as any)[cNote]).toBe('Gặp Khách Nối')
})

test('testTaint: table.read và connector.call đứng trước bước được thử làm nhiễm; sau hoặc nhánh khác thì không', () => {
  const g = {
    steps: [S(TRIG, 'trigger.manual', 'Kích hoạt', {}), S(RD, 'table.read', 'Tìm', {}), S('s_conn0001', 'connector.call', 'Gọi', {}), S('s_send0001', 'send.message', 'Gửi', {}), S('s_send0002', 'send.message', 'Gửi 2', {})],
    edges: [edge(TRIG, 'next', RD), edge(RD, 'found', 's_send0001'), edge(TRIG, 'next', 's_conn0001'), edge('s_conn0001', 'done', 's_send0002')],
  } as Graph
  expect(testTaint(g, 's_send0001')).toBe(true)
  expect(testTaint(g, 's_send0002')).toBe(true)
  expect(testTaint(g, RD)).toBe(false)
  const only = { steps: g.steps.filter((x) => x.id !== 's_conn0001' && x.id !== 's_send0002'), edges: [edge(TRIG, 'next', RD), edge(RD, 'found', 's_send0001')] } as Graph
  expect(testTaint(only, RD)).toBe(false)
  expect(testTaint({ steps: [S(TRIG, 'trigger.manual', 'K', {}), S('s_send0001', 'send.message', 'G', {}), S(RD, 'table.read', 'T', {})], edges: [edge(TRIG, 'next', 's_send0001'), edge('s_send0001', 'done', RD)] } as Graph, 's_send0001')).toBe(false)
})

// ---- vòng sửa 1: biến thật qua engine.start input ----
const TRIGV = `{{${TRIG}.q}}`
const fq = (op: string, value: unknown = TRIGV, column = cName) => ({ tableId, filters: [{ column, op, value }] })

test('I1/I4: biến lọc rỗng qua đầu vào thật → INVALID_VALUE; thiếu khoá hoặc null → VAR_MISSING; neq/not_contains không trả mọi dòng', async () => {
  await clear(); await seed([{ [cName]: 'An' }, { [cName]: 'Bình' }])
  for (const q of ['', '   ', [], [''], [[]], {}]) {
    for (const op of ['eq', 'neq', 'contains', 'not_contains']) {
      const value = Array.isArray(q) ? [TRIGV] : TRIGV
      const r = await go(fq(op, value), { input: { q } })
      expect(r.rd, `${op} ${JSON.stringify(q)}`).toMatchObject({ status: 'failed', errorCode: 'INVALID_VALUE' })
      expect(r.out).toBeNull()
    }
  }
  expect((await go(fq('eq'), { input: {} })).rd).toMatchObject({ errorCode: 'VAR_MISSING' })
  expect((await go(fq('eq'), { input: { q: null } })).rd).toMatchObject({ errorCode: 'VAR_MISSING' })
  // ghép với chữ: biến rỗng cũng lỗi, không thành "KH-"
  expect((await go(fq('starts_with', `KH-${TRIGV}`), { input: { q: '' } })).rd).toMatchObject({ errorCode: 'INVALID_VALUE' })
  expect((await go(fq('contains', `${TRIGV}`), { input: { q: 'An' } })).out.count).toBe(1)
})

test('N1/N2: lá đơn là biến [] (neq, not_contains, none_of) và biến mảng/đối tượng ghép với chữ đều lỗi, không trả mọi dòng', async () => {
  await clear(); await seed([{ [cName]: 'An', [cStatus]: oNew }, { [cName]: 'Bình', [cStatus]: oDone }])
  for (const op of ['eq', 'neq', 'contains', 'not_contains']) {
    expect((await go(fq(op), { input: { q: [] } })).rd, op).toMatchObject({ status: 'failed', errorCode: 'INVALID_VALUE' })
  }
  for (const q of [[], '', [''], null]) {
    const r = await go(fq('none_of', TRIGV, cStatus), { input: { q } })
    expect(r.rd, JSON.stringify(q)).toMatchObject({ status: 'failed', errorCode: q === null ? 'VAR_MISSING' : 'INVALID_VALUE' })
  }
  expect((await go(fq('none_of', TRIGV, cStatus), { input: { q: ['Mới'] } })).out.count).toBe(1)
  for (const q of [[], {}, [1, 2]]) {
    expect((await go(fq('starts_with', `KH-${TRIGV}`), { input: { q } })).rd, JSON.stringify(q)).toMatchObject({ errorCode: 'INVALID_VALUE' })
  }
})

test('M1/M4: lời lỗi dòng quá lớn nêu 32 KB; TABLE_CHANGED nêu tên cột', async () => {
  await clear(wideTable)
  await seed([Object.fromEntries(wideCols.map((c) => [c, 'x'.repeat(9000)]))], wideTable)
  expect((await go({ tableId: wideTable })).rd.error).toContain('tối đa khoảng 32 KB')
  const g = await go({ tableId: wideTable, filters: [{ column: 'c_da_xoa', op: 'eq', value: 'x' }] })
  expect(g.rd.error).toContain('c_da_xoa')
  // cột đã xoá mềm: nêu tên cột, không nêu mã
  const dead = newColumnId()
  const tid = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Có cột xoá', columns: [{ id: cName, name: 'Khách', type: 'text' }, { id: dead, name: 'Cột cũ', type: 'text', archived: true }], actor: 'user:u1' }))).id
  const r = await go({ tableId: tid, filters: [{ column: dead, op: 'eq', value: 'x' }] })
  expect(r.rd).toMatchObject({ errorCode: 'TABLE_CHANGED' })
  expect(r.rd.error).toContain('Cột cũ')
  expect(r.rd.error).not.toContain(dead)
})

test('I1: biến giữ kiểu gốc: số vào cột số (kể cả lẻ 3 chữ số), số vào cột chữ thành chữ, danh sách trải phẳng, đối tượng và NUL lỗi', async () => {
  await clear(fullTable); await clear()
  await seed([{ [cFull]: '5', [cRate]: 1.234 }, { [cFull]: 'b', [cRate]: 2 }], fullTable)
  const onFull = (op: string, value: unknown, column: string) => ({ tableId: fullTable, filters: [{ column, op, value }] })
  expect((await go(onFull('eq', TRIGV, cRate), { input: { q: 1.234 } })).out.count).toBe(1)
  expect((await go(onFull('gt', TRIGV, cRate), { input: { q: 1.5 } })).out.count).toBe(1)
  expect((await go(onFull('eq', TRIGV, cFull), { input: { q: 5 } })).out.count).toBe(1)
  expect((await go(onFull('eq', TRIGV, cRate), { input: { q: '1,234' } })).out.count).toBe(1)
  const ids = await seed([{ [cStatus]: oNew }, { [cStatus]: oDone }])
  expect(ids).toHaveLength(2)
  expect((await go({ tableId, filters: [{ column: cStatus, op: 'any_of', value: [TRIGV, 'Xong'] }] }, { input: { q: ['Mới'] } })).out.count).toBe(2)
  for (const q of [{ a: 1 }, ['x', { a: 1 }], true]) {
    expect((await go(onFull('eq', TRIGV, cFull), { input: { q } })).rd, JSON.stringify(q)).toMatchObject({ errorCode: 'INVALID_VALUE' })
  }
  expect((await go(onFull('eq', TRIGV, cFull), { input: { q: 'a\u0000b' } })).rd).toMatchObject({ errorCode: 'INVALID_VALUE' })
})

test('I2: bộ lọc chọn nhận mã nhãn lẫn nhãn, chọn một và chọn nhiều', async () => {
  await clear(fullTable); await clear()
  await seed([{ [cStatus]: oDone }, { [cStatus]: oNew }])
  await seed([{ [cTags]: [oA] }, { [cTags]: [oB] }, { [cTags]: [oA, oB] }], fullTable)
  for (const v of [oDone, 'Xong', 'xong']) expect((await go({ tableId, filters: [{ column: cStatus, op: 'is', value: v }] })).out.count, v).toBe(1)
  expect((await go({ tableId, filters: [{ column: cStatus, op: 'any_of', value: [oDone, 'Mới'] }] })).out.count).toBe(2)
  for (const v of [[oA], ['Gấp'], [oA, 'Thường']]) {
    const r = await go({ tableId: fullTable, filters: [{ column: cTags, op: 'has_any', value: v }] })
    expect(r.out.count, JSON.stringify(v)).toBe(v.length === 2 ? 3 : 2)
  }
  expect((await go({ tableId: fullTable, filters: [{ column: cTags, op: 'has_all', value: [oA, 'Thường'] }] })).out.count).toBe(1)
})

test('I3: sắp xếp theo _created và _updated chạy được', async () => {
  await clear()
  await seed([{ [cName]: 'trước' }]); await seed([{ [cName]: 'sau' }])
  for (const col of ['_created', '_updated']) {
    const r = await go({ tableId, sort: [{ column: col, dir: 'desc' }] })
    expect(r.rd.status, col).toBe('succeeded')
    expect(r.out.rows.map((x: any) => x.values[cName])).toEqual(['sau', 'trước'])
  }
})

test('ô trống: mỗi dòng đủ khoá mọi cột, trống là chữ rỗng, cột danh sách là []; người nhiều, chọn nhiều, ngày giờ', async () => {
  await clear(fullTable)
  const [a] = await seed([{ [cFull]: 'đủ', [cRate]: 0.5, [cTags]: [oA, oB], [cTeam]: ['u1', 'u2'], [cWhen]: '2026-12-03T09:30' }, { [cFull]: 'trống' }], fullTable)
  const r = await go({ tableId: fullTable, sort: [{ column: cFull, dir: 'asc' }] })
  const byId = Object.fromEntries(r.out.rows.map((x: any) => [x.id, x.values]))
  expect(byId[a!]).toEqual({ [cFull]: 'đủ', [cRate]: 0.5, [cTags]: ['Gấp', 'Thường'], [cTeam]: ['Lan', 'Minh'], [cWhen]: '2026-12-03T02:30:00.000Z', [cDay]: '', [cOwner]: '', [cStatus]: '' }) // giờ Việt Nam lưu dạng ISO UTC
  const empty = r.out.rows.find((x: any) => x.id !== a).values
  expect(empty).toEqual({ [cFull]: 'trống', [cRate]: '', [cTags]: [], [cTeam]: [], [cWhen]: '', [cDay]: '', [cOwner]: '', [cStatus]: '' })
})

test('M6: me/today chỉ hiểu khi viết thẳng trong cấu hình; từ biến thì lỗi', async () => {
  await clear(fullTable)
  await seed([{ [cFull]: 'x', [cOwner]: 'u1', [cDay]: '2026-12-03' }], fullTable)
  const on = (column: string, op: string, value: unknown) => ({ tableId: fullTable, filters: [{ column, op, value }] })
  expect((await go(on(cOwner, 'is', 'me'))).out.count).toBe(1)
  expect((await go(on(cDay, 'on_or_before', 'today+3650'))).out.count).toBe(1)
  expect((await go(on(cOwner, 'is', TRIGV), { input: { q: 'me' } })).rd).toMatchObject({ errorCode: 'INVALID_VALUE' })
  expect((await go(on(cDay, 'eq', TRIGV), { input: { q: 'today' } })).rd).toMatchObject({ errorCode: 'INVALID_VALUE' })
  expect((await go(on(cDay, 'eq', TRIGV), { input: { q: 'today-1' } })).rd).toMatchObject({ errorCode: 'INVALID_VALUE' })
})

test('M5: bộ lọc ngày nhận ISO có giờ và dd/mm/yyyy', async () => {
  await clear(fullTable)
  await seed([{ [cFull]: 'x', [cDay]: '2026-12-03' }], fullTable)
  for (const v of ['2026-12-03', '2026-12-03T09:30', '2026-12-03T23:30:00+07:00', '03/12/2026', '3/12/2026']) {
    expect((await go({ tableId: fullTable, filters: [{ column: cDay, op: 'eq', value: v }] })).out?.count, v).toBe(1)
  }
  expect((await go({ tableId: fullTable, filters: [{ column: cDay, op: 'eq', value: 'khi nào đó' }] })).rd).toMatchObject({ errorCode: 'INVALID_VALUE' })
})

test('I4: chạy lại bước lỗi thì taint_seq = seq của bước mới', async () => {
  await clear()
  const arch = await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Tạm lưu trữ', columns: [{ id: cName, name: 'Khách', type: 'text' }], actor: 'user:u1' }))
  await db.transaction((tx) => archiveTable(tx, { tableId: arch.id, actor: 'user:u1' }))
  const r = await go({ tableId: arch.id }, { tainted: true })
  expect(r.run).toMatchObject({ status: 'failed', taintSeq: 0 })
  await db.transaction((tx) => restoreTable(tx, { tableId: arch.id, actor: 'user:u1' }))
  await engine.retry(r.run.id, { useCurrentConfig: false })
  const [run] = await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, r.run.id))
  const steps = await db.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.runId, r.run.id)).orderBy(asc(schema.workflowStepRun.seq))
  const last = steps.filter((x) => x.stepId === RD).at(-1)!
  expect(last.status).toBe('succeeded')
  expect(last.seq).toBeGreaterThan(r.rd.seq)
  expect(run!.taintSeq).toBe(last.seq)
})

test('M2: đầu ra không vượt 64 KB kể cả khi không còn hasMore (đo với hasMore false)', async () => {
  await clear(longTable)
  // Cỡ dòng sao cho n dòng + first vừa sát trần: quét vài cỡ quanh ngưỡng.
  for (const len of [8000, 8100, 8200, 9000, 9500]) {
    await clear(longTable)
    await seed(Array.from({ length: 4 }, (_, i) => ({ [cLong]: `${i}${'a'.repeat(len)}` })), longTable)
    const r = await go({ tableId: longTable, limit: 100 })
    expect(Buffer.byteLength(JSON.stringify(r.out)), String(len)).toBeLessThanOrEqual(64 * 1024)
  }
})
