// NC25b Task 2: dòng sửa phát sự kiện row_updated (gộp 10 giây, niêm giá trị cũ, chỉ khi có kích hoạt nghe sửa) và đường lấy sự kiện sửa tới hạn.
import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import type { Column } from '@aris/contracts/tables'
import {
  claimRowEvents, createDb, createRows, createTable, deleteRows, moveRow, newWrappedSpaceKey, openRowUpdateBefore, restoreRow, runMigrations, schema,
  updateRow, wfKey, withTenant, type Db, type Tx,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }
const A = 'user:u1'
const COLS: Column[] = [
  { id: 'c_ten', name: 'Tên', type: 'text' },
  { id: 'c_tien', name: 'Tiền', type: 'number', number: { decimals: 0 } },
  { id: 'c_tt', name: 'Trạng thái', type: 'select', select: { multi: false, options: [{ id: 'o_moi', label: 'Mới', color: 'gray' }, { id: 'o_xong', label: 'Xong', color: 'green' }] } },
]

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), a = createDb(t.appUrl); sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'u1@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' }, { id: 's9', orgId: 'o1', name: 'Khác', ownerId: 'u1' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }])
  await sys.insert(schema.spaceKey).values([{ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') }, { spaceId: 's9', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's9') }])
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bot A' })
})
afterAll(async () => { for (const e of ends) await e(); await t.drop() })
afterEach(() => { vi.useRealTimers() })

const run = <T>(fn: (tx: Tx) => Promise<T>) => withTenant(app, u1, fn)
let seq = 0
/** Bảng mới (một dòng) và, tuỳ chọn, routine nghe bảng đó. */
async function setup(on: 'created' | 'updated' | 'both' | null = 'updated', extra: Partial<typeof schema.routine.$inferInsert> = {}) {
  const { id } = await run((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: `Bảng ${++seq}`, columns: COLS, actor: A }))
  const [rowId] = await run((tx) => createRows(tx, { tableId: id, actor: A, rows: [{ c_ten: 'Hoa', c_tien: 100, c_tt: 'o_moi' }] }))
  if (on) await listen(id, on, extra)
  return { id, rowId: rowId! }
}
const listen = (tableId: string, on: string | undefined, extra: Partial<typeof schema.routine.$inferInsert> = {}) =>
  sys.insert(schema.routine).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', name: 'Nghe', instruction: 'x', timezone: 'Asia/Ho_Chi_Minh', createdBy: A,
    trigger: { kind: 'table_row', tableId, filters: [], ...(on ? { on } : {}) }, ...extra })
const updates = (tableId: string) => sys.select().from(schema.dataTableEvent).where(sql`table_id = ${tableId} and kind = 'row_updated'`)
const pending = async (tableId: string) => (await updates(tableId)).filter((e) => !e.dispatchedAt)
const rev = async (rowId: string) => (await sys.select().from(schema.dataTableRow).where(sql`id = ${rowId}`))[0]!.revision
const edit = (tableId: string, rowId: string, values: Record<string, unknown>, more: { chain?: { id: string; depth: number; path: string[] } | null; originRoutineId?: string } = {}) =>
  run((tx) => updateRow(tx, { tableId, rowId, values, actor: A, master, chain: null, originRoutineId: null, ...more }))
const later = (ms: number) => new Date(Date.now() + ms)

test('sửa không đổi giá trị: không sự kiện', async () => {
  const { id, rowId } = await setup()
  await edit(id, rowId, { c_ten: 'Hoa', c_tien: 100 })
  expect(await updates(id)).toHaveLength(0)
})

test('sửa có đổi: một sự kiện row_updated, changed là cột đổi, before niêm phong và mở ra đúng giá trị cũ', async () => {
  const { id, rowId } = await setup()
  await edit(id, rowId, { c_ten: 'Mai', c_tien: 100, c_tt: null })
  const [e] = await updates(id)
  expect(e).toMatchObject({ kind: 'row_updated', rowId, changed: ['c_ten', 'c_tt'], originRoutineId: null, chain: null, dispatchedAt: null, spaceId: 's1', orgId: 'o1' })
  expect(e!.before).not.toMatch(/Hoa|o_moi/)
  expect(openRowUpdateBefore(await wfKey(sys, master, 's1'), e!)).toEqual({ c_ten: 'Hoa', c_tt: 'o_moi' })
})

test('sửa rồi trả lại: bỏ cột đã về giá trị cũ; trả lại hết thì không bắn (claim bỏ và đánh dấu đã giao)', async () => {
  const { id, rowId } = await setup()
  await edit(id, rowId, { c_ten: 'Mai', c_tien: 200 })
  await edit(id, rowId, { c_ten: 'Hoa' })
  let [e] = await pending(id)
  expect(e!.changed).toEqual(['c_tien'])
  await edit(id, rowId, { c_tien: 100 })
  ;[e] = await pending(id)
  expect(e!.changed).toEqual([])
  // lần sửa sau đó (chưa giao) vẫn so với giá trị trước lần sửa đầu
  await edit(id, rowId, { c_ten: 'Lan' })
  await edit(id, rowId, { c_ten: 'Hoa' })
  ;[e] = await pending(id)
  expect(e!.changed).toEqual([])
  expect(openRowUpdateBefore(await wfKey(sys, master, 's1'), e!)).toMatchObject({ c_ten: 'Hoa', c_tien: 100 })
  const got = await sys.transaction((x) => claimRowEvents(x, 100, later(11_000)))
  expect(got.filter((g) => g.tableId === id && g.kind === 'row_updated')).toEqual([])
  expect(await pending(id)).toEqual([])
})

test('moveRow: chỉ đổi vị trí thì không sự kiện; kéo sang nhóm khác (đổi ô) thì có', async () => {
  const { id, rowId } = await setup()
  const [r2] = await run((tx) => createRows(tx, { tableId: id, actor: A, rows: [{ c_ten: 'Bình' }] }))
  await run((tx) => moveRow(tx, { tableId: id, rowId, expectedRevision: 1, after: r2, actor: A, master, chain: null, originRoutineId: null }))
  expect(await updates(id)).toHaveLength(0)
  await run(async (tx) => moveRow(tx, { tableId: id, rowId, expectedRevision: await rev(rowId), before: r2, set: { c_tt: 'o_xong' }, actor: A, master, chain: null, originRoutineId: null }))
  const [e] = await updates(id)
  expect(e!.changed).toEqual(['c_tt'])
  expect(openRowUpdateBefore(await wfKey(sys, master, 's1'), e!)).toEqual({ c_tt: 'o_moi' })
})

test('nhập CSV, khôi phục, xoá: không sự kiện row_updated', async () => {
  const { id, rowId } = await setup('both')
  await run((tx) => createRows(tx, { tableId: id, actor: 'csv:u1', emitEvents: false, historyMode: 'none', rows: [{ c_ten: 'CSV' }] }))
  await run((tx) => deleteRows(tx, { tableId: id, rowIds: [rowId], actor: A }))
  const [h] = await sys.select().from(schema.dataTableHistory).where(sql`table_id = ${id} and op = 'delete'`)
  await run((tx) => restoreRow(tx, { tableId: id, historyId: h!.id, actor: A }))
  expect(await updates(id)).toHaveLength(0)
})

test('không ai nghe dòng sửa thì không ghi: không routine, routine chỉ nghe tạo, không ghi on, đã tắt, đã lưu trữ, bảng khác', async () => {
  const cases = [
    await setup(null), await setup('created'), await setup(null), await setup('updated', { enabled: false }), await setup('both', { archivedAt: new Date() }),
  ]
  await listen(cases[2]!.id, undefined) // routine cũ không có trường on: mặc định nghe tạo
  const other = await setup(null)
  await listen('bang-khac', 'updated')
  for (const c of [...cases, other]) await edit(c.id, c.rowId, { c_ten: 'Đổi' })
  for (const c of [...cases, other]) expect(await updates(c.id)).toHaveLength(0)
  // 'both' và 'updated' đều tính là nghe sửa
  const both = await setup('both')
  await edit(both.id, both.rowId, { c_ten: 'Đổi' })
  expect(await updates(both.id)).toHaveLength(1)
})

test('sửa liên tục 30 giây vẫn bắn sau 10 giây kể từ lần sửa đầu (R3, không trượt)', async () => {
  const { id, rowId } = await setup()
  const t0 = new Date('2026-12-04T10:00:00Z')
  vi.useFakeTimers({ toFake: ['Date'] })
  for (let s = 0; s <= 30; s += 3) {
    vi.setSystemTime(new Date(t0.getTime() + s * 1000))
    await edit(id, rowId, { c_tien: 1000 + s })
    if (s === 9) {
      expect(await sys.transaction((x) => claimRowEvents(x, 100, new Date()))).not.toContainEqual(expect.objectContaining({ tableId: id, kind: 'row_updated' }))
    }
    if (s === 12) {
      // tới hạn ở giây 10: lấy được dù vẫn đang sửa
      const got = (await sys.transaction((x) => claimRowEvents(x, 100, new Date(t0.getTime() + 10_000)))).filter((g) => g.tableId === id && g.kind === 'row_updated')
      expect(got).toHaveLength(1)
      expect(got[0]).toMatchObject({ kind: 'row_updated', changed: ['c_tien'], dueAt: new Date(t0.getTime() + 10_000) })
      await sys.update(schema.dataTableEvent).set({ dispatchedAt: new Date() }).where(sql`id = ${got[0]!.id}`)
    }
  }
  // các lần sửa sau khi giao mở sự kiện mới, hạn tính từ lần sửa đầu sau đó (giây 15)
  const [n] = await pending(id)
  expect(n!.dueAt).toEqual(new Date(t0.getTime() + 25_000))
  expect(openRowUpdateBefore(await wfKey(sys, master, 's1'), n!)).toEqual({ c_tien: 1012 })
})

test('claimRowEvents không có now vẫn chỉ lấy row_created (NC18); có now thì lấy thêm sự kiện sửa tới hạn, cũ nhất trước', async () => {
  const { id, rowId } = await setup()
  await edit(id, rowId, { c_ten: 'X' })
  const plain = await sys.transaction((x) => claimRowEvents(x, 1000))
  expect(plain.every((e) => e.kind === 'row_created')).toBe(true)
  expect((await sys.transaction((x) => claimRowEvents(x, 1000, new Date()))).some((e) => e.tableId === id && e.kind === 'row_updated')).toBe(false)
  const due = await sys.transaction((x) => claimRowEvents(x, 1000, later(10_001)))
  expect(due.some((e) => e.tableId === id && e.kind === 'row_updated')).toBe(true)
  expect(due.map((e) => e.id)).toEqual([...due.map((e) => e.id)].sort((a, b) => a - b))
})

test('dòng bị xoá trước khi giao: claim bỏ sự kiện sửa và đánh dấu đã giao', async () => {
  const { id, rowId } = await setup()
  await edit(id, rowId, { c_ten: 'X' })
  await run((tx) => deleteRows(tx, { tableId: id, rowIds: [rowId], actor: A }))
  const got = await sys.transaction((x) => claimRowEvents(x, 1000, later(11_000)))
  expect(got.some((e) => e.tableId === id && e.kind === 'row_updated')).toBe(false)
  expect(await pending(id)).toEqual([])
})

test('chuỗi: gộp giữ chuỗi sâu nhất (R4); người sửa tay (null) không ghi đè', async () => {
  const { id, rowId } = await setup()
  const ch = (depth: number) => ({ id: `ch${depth}`, depth, path: Array.from({ length: depth + 1 }, (_, i) => `w${i}`) })
  // runtime: giao dịch hệ thống
  await sys.transaction((tx) => updateRow(tx, { tableId: id, rowId, values: { c_tien: 1 }, actor: 'workflow:w1', master, chain: ch(2), originRoutineId: 'rt-w1' }))
  await sys.transaction((tx) => updateRow(tx, { tableId: id, rowId, values: { c_tien: 2 }, actor: 'workflow:w2', master, chain: ch(1), originRoutineId: null }))
  await edit(id, rowId, { c_ten: 'Tay' })
  const [e] = await pending(id)
  expect(e).toMatchObject({ chain: ch(2), originRoutineId: null, changed: ['c_ten', 'c_tien'] }) // nguồn khác nhau khi gộp: origin null
})

test('gộp nguồn (I2): W ghi rồi người sửa trong 10 giây → origin null, chuỗi của W giữ (W nhận lần sửa của người, chuỗi chặn W tự kích hoạt)', async () => {
  const { id, rowId } = await setup()
  const w = { id: 'chw', depth: 0, path: ['W'] }
  await sys.transaction((tx) => updateRow(tx, { tableId: id, rowId, values: { c_tien: 7 }, actor: 'workflow:W', master, chain: w, originRoutineId: 'rt-W' }))
  expect((await pending(id))[0]).toMatchObject({ originRoutineId: 'rt-W', chain: w })
  await edit(id, rowId, { c_ten: 'Người sửa' })
  expect((await pending(id))[0]).toMatchObject({ originRoutineId: null, chain: w, changed: ['c_ten', 'c_tien'] })
})

test('gộp chuỗi (I2): W1 rồi W2 → độ sâu lớn nhất, id của chuỗi sâu nhất, path chứa cả hai', async () => {
  const { id, rowId } = await setup()
  await sys.transaction((tx) => updateRow(tx, { tableId: id, rowId, values: { c_tien: 1 }, actor: 'workflow:W1', master, chain: { id: 'c1', depth: 0, path: ['W1'] }, originRoutineId: 'rt-W1' }))
  await sys.transaction((tx) => updateRow(tx, { tableId: id, rowId, values: { c_tien: 2 }, actor: 'workflow:W2', master, chain: { id: 'c2', depth: 1, path: ['X', 'W2'] }, originRoutineId: 'rt-W2' }))
  const [e] = await pending(id)
  expect(e!.originRoutineId).toBeNull()
  expect(e!.chain).toMatchObject({ id: 'c2', depth: 1 })
  expect([...(e!.chain as { path: string[] }).path].sort()).toEqual(['W1', 'W2', 'X'])
  // cùng một nguồn ghi lại: giữ nguyên
  const { id: id2, rowId: r2 } = await setup()
  const c = { id: 'c3', depth: 0, path: ['W3'] }
  for (const v of [1, 2]) await sys.transaction((tx) => updateRow(tx, { tableId: id2, rowId: r2, values: { c_tien: v }, actor: 'workflow:W3', master, chain: c, originRoutineId: 'rt-W3' }))
  expect((await pending(id2))[0]).toMatchObject({ originRoutineId: 'rt-W3', chain: c })
})

test('aris_app (I1): không tẩy được chuỗi/nguồn của sự kiện sửa chưa giao, không chèn được sự kiện giả', async () => {
  const { id, rowId } = await setup()
  await sys.transaction((tx) => updateRow(tx, { tableId: id, rowId, values: { c_tien: 3 }, actor: 'workflow:W', master, chain: { id: 'k', depth: 2, path: ['a', 'b', 'W'] }, originRoutineId: 'rt-W' }))
  const ev = schema.dataTableEvent
  const where = sql`table_id = ${id} and kind = 'row_updated'`
  const cause = (p: Promise<unknown>) => p.then(() => 'ok', (e) => String((e as { cause?: { message?: string } }).cause?.message ?? e))
  expect(await cause(run((tx) => tx.update(ev).set({ chain: null }).where(where)))).toMatch(/permission denied/)
  expect(await cause(run((tx) => tx.update(ev).set({ originRoutineId: 'rt-gia' }).where(where)))).toMatch(/row-level security/)
  expect(await cause(run((tx) => tx.update(ev).set({ dueAt: new Date('2126-01-01') }).where(where)))).toMatch(/permission denied/)
  expect(await cause(run((tx) => tx.update(ev).set({ dispatchedAt: new Date() }).where(where)))).toMatch(/permission denied/)
  expect((await pending(id))[0]).toMatchObject({ chain: { id: 'k', depth: 2 }, originRoutineId: 'rt-W' })
  const base = { orgId: 'o1', spaceId: 's1', tableId: id, rowId: 'r-gia' }
  const soon = new Date(Date.now() + 10_000)
  for (const bad of [
    { ...base, kind: 'row_updated' as const, dueAt: soon, chain: { id: 'z', depth: 0, path: ['Z'] } },
    { ...base, kind: 'row_updated' as const, dueAt: soon, originRoutineId: 'rt-W' },
    { ...base, kind: 'row_updated' as const, dueAt: soon, dispatchedAt: new Date() },
    { ...base, kind: 'row_updated' as const, dueAt: new Date('2126-01-01') },
    { ...base, kind: 'row_updated' as const },
    { ...base, kind: 'row_created' as const, dueAt: soon },
    { ...base, kind: 'row_created' as const, originRoutineId: 'rt-W' },
  ]) await expect(run((tx) => tx.insert(ev).values(bad)), JSON.stringify(bad)).rejects.toThrow()
  await run((tx) => tx.insert(ev).values({ ...base, kind: 'row_created' }))
  await run((tx) => tx.insert(ev).values({ ...base, rowId: 'r-gia-2', kind: 'row_updated', dueAt: soon }))
})

test('aris_app: không chèn được sự kiện của bảng thuộc space khác (table_id phải thuộc đúng space_id của dòng)', async () => {
  const mine = await setup(null)
  const { id: foreign } = await sys.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's9', name: 'Bảng ngoài', columns: COLS, actor: A }))
  const ev = schema.dataTableEvent
  const soon = new Date(Date.now() + 10_000)
  // u1 là thành viên s1 nhưng không phải s9: space_id s1 nhưng bảng của s9.
  for (const kind of ['row_created', 'row_updated'] as const) {
    await expect(run((tx) => tx.insert(ev).values({ orgId: 'o1', spaceId: 's1', tableId: foreign, rowId: 'r-x', kind, ...(kind === 'row_updated' ? { dueAt: soon } : {}) })), kind).rejects.toThrow()
  }
  await run((tx) => tx.insert(ev).values({ orgId: 'o1', spaceId: 's1', tableId: mine.id, rowId: 'r-y', kind: 'row_created' }))
  await run((tx) => tx.insert(ev).values({ orgId: 'o1', spaceId: 's1', tableId: mine.id, rowId: 'r-y', kind: 'row_updated', dueAt: soon }))
})

test('chỉ mục routine_table_row_idx khớp câu kiểm người nghe', async () => {
  const plan = await sys.transaction(async (tx) => {
    await tx.execute(sql`set local enable_seqscan = off`)
    const r = await tx.execute<{ 'QUERY PLAN': string }>(sql`explain select exists(select 1 from routine where space_id = 's1' and enabled and archived_at is null
      and trigger->>'kind' = 'table_row' and trigger->>'tableId' = 'tb-x' and trigger->>'on' in ('updated', 'both')) as ok`)
    return r.rows.map((x) => x['QUERY PLAN']).join('\n')
  })
  expect(plan).toMatch(/routine_table_row_idx/)
})

test('updateRow khi không ai nghe: thêm đúng một truy vấn (kiểm routine), không đụng data_table_event hay space_key', async () => {
  const { id, rowId } = await setup(null)
  const seen: string[] = []
  const original = pg.Client.prototype.query
  pg.Client.prototype.query = function (this: pg.Client, ...args: unknown[]) {
    const q = args[0] as string | { text?: string }
    seen.push(typeof q === 'string' ? q : q?.text ?? '')
    return (original as (...a: unknown[]) => unknown).apply(this, args)
  } as typeof original
  try {
    await edit(id, rowId, { c_ten: 'Đổi lần 1' })
  } finally { pg.Client.prototype.query = original }
  const body = seen.filter((s) => !/^(begin|commit|rollback|select set_config)/i.test(s.trim()))
  expect(body.filter((s) => /\broutine\b/.test(s))).toHaveLength(1)
  expect(body.filter((s) => /data_table_event|space_key/.test(s))).toHaveLength(0)
  expect(await updates(id)).toHaveLength(0)
})

test('aris_app (RLS) gộp được sự kiện sửa của space mình nhưng không đổi được dispatched_at hay sự kiện tạo', async () => {
  const { id, rowId } = await setup()
  await edit(id, rowId, { c_ten: 'A1' })
  await edit(id, rowId, { c_tien: 5 })
  expect((await pending(id))[0]!.changed).toEqual(['c_ten', 'c_tien'])
  await expect(run((tx) => tx.update(schema.dataTableEvent).set({ dispatchedAt: new Date() }))).rejects.toThrow()
  const n = await run(async (tx) => (await tx.update(schema.dataTableEvent).set({ changed: ['x'] }).where(sql`kind = 'row_created'`).returning({ id: schema.dataTableEvent.id })).length)
  expect(n).toBe(0)
})
