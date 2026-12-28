// NC18: bộ phát "dòng mới trong bảng" cho routine.
import { randomBytes } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, createRoutine, createRows, createTable, newWrappedSpaceKey, runMigrations, schema, type Db, type Trigger } from '@aris/db'
import { newColumnId, newOptionId, type Column } from '@aris/contracts/tables'
import { TableRowDispatcher } from '../src/routines/table-rows.ts'
import { RoutineTools } from '../src/routines/tools.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
let tableId = ''
let nBot = 0
let lastTest: string | undefined
const cName = newColumnId(), cTotal = newColumnId(), cStatus = newColumnId(), cOwner = newColumnId()
const oNew = newOptionId(), oDone = newOptionId()
const NOW = new Date('2026-12-01T03:00:00Z')

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'lan@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Nhóm', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  const columns: Column[] = [
    { id: cName, name: 'Khách', type: 'text' },
    { id: cTotal, name: 'Tổng', type: 'number', number: { decimals: 0 } },
    { id: cStatus, name: 'Trạng thái', type: 'select', select: { multi: false, options: [{ id: oNew, label: 'Mới', color: 'blue' }, { id: oDone, label: 'Xong', color: 'green' }] } },
    { id: cOwner, name: 'Phụ trách', type: 'person', person: { multi: false } },
  ]
  tableId = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Đơn hàng', columns, actor: 'user:u1' }))).id
})
afterAll(async () => { await end?.(); await t?.drop() })

/** Mỗi test một bộ routine riêng (bot riêng); routine của test trước bị tắt để không lẫn lượt gọi. Cùng test thì giữ nguyên. */
async function routineOn(trigger: Trigger, o: { enabled?: boolean } = {}) {
  const ctx = expect.getState().currentTestName
  if (ctx !== lastTest) { lastTest = ctx; await db.update(schema.routine).set({ enabled: false }) }
  const botId = `b${++nBot}`
  await db.insert(schema.bot).values({ id: botId, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Tín' })
  const r = await db.transaction((tx) => createRoutine(tx, master, { spaceId: 's1', botId, name: 'Xử lý đơn', instruction: 'Xử lý dòng mới', trigger, createdBy: 'user:u1', enabled: o.enabled, now: NOW }))
  return r.id
}
const rows = (n: number, total = 100) => Array.from({ length: n }, (_, i) => ({ [cName]: `Khách ${i}`, [cTotal]: total, [cStatus]: oNew }))
const add = (r: Array<Record<string, unknown>>, originRoutineId?: string) => db.transaction((tx) => createRows(tx, { tableId, actor: 'user:u1', rows: r, originRoutineId }))
const pending = async () => (await db.select().from(schema.dataTableEvent)).filter((e) => e.dispatchedAt === null)
async function drain() {
  const d = new TableRowDispatcher({ db, master, fire: async () => {}, now: () => NOW })
  while ((await pending()).length) await d.tick()
}
function harness() {
  const calls: Array<{ id: string; trigger: string; payload: string }> = []
  const d = new TableRowDispatcher({ db, master, now: () => NOW, fire: async (id, trigger, payload) => { calls.push({ id, trigger, payload }) } })
  return { calls, d }
}

test('một dòng mới: gọi fire một lần, payload theo tên cột và nhãn; sự kiện được đánh dấu đã xử lý', async () => {
  await drain()
  const id = await routineOn({ kind: 'table_row', tableId })
  const { calls, d } = harness()
  const created = await add([{ [cName]: 'An', [cTotal]: 7_000_000, [cStatus]: oDone, [cOwner]: 'u1' }])
  expect(await pending()).toHaveLength(1)
  expect(await d.tick()).toBe(1)
  expect(calls).toHaveLength(1)
  expect(calls[0]).toMatchObject({ id, trigger: 'table_row' })
  // Routine thường không nhận cols (giữ nguyên hình payload cũ).
  expect(JSON.parse(calls[0]!.payload)).toEqual({ table: 'Đơn hàng', rowId: created[0], values: { Khách: 'An', Tổng: 7_000_000, 'Trạng thái': 'Xong', 'Phụ trách': 'Lan' } })
  expect(await pending()).toHaveLength(0)
  expect(await d.tick()).toBe(0)
  expect(calls).toHaveLength(1)
})

test('bộ lọc Tổng > 5.000.000 loại dòng nhỏ; bộ lọc sai (cột đã xoá, me) coi như không khớp', async () => {
  await drain()
  await routineOn({ kind: 'table_row', tableId, filters: [{ column: cTotal, op: 'gt', value: 5_000_000 }] })
  const { calls, d } = harness()
  await add([{ [cName]: 'Nhỏ', [cTotal]: 1_000_000 }, { [cName]: 'Lớn', [cTotal]: 9_000_000 }])
  expect(await d.tick()).toBe(1)
  expect(JSON.parse(calls[0]!.payload).values.Khách).toBe('Lớn')

  await routineOn({ kind: 'table_row', tableId, filters: [{ column: 'cot_khong_co', op: 'eq', value: 1 }] })
  await routineOn({ kind: 'table_row', tableId, filters: [{ column: cOwner, op: 'is', value: 'me' }] })
  const before = calls.length
  await add(rows(1, 9_000_000))
  expect(await d.tick()).toBe(1) // chỉ routine lọc Tổng > 5 triệu
  expect(calls.length).toBe(before + 1)
  expect(await pending()).toHaveLength(0)
})

test('sự kiện do chính routine thêm dòng thì không kích hoạt lại routine đó, routine khác vẫn nhận', async () => {
  await drain()
  const self = await routineOn({ kind: 'table_row', tableId })
  const other = await routineOn({ kind: 'table_row', tableId })
  const { calls, d } = harness()
  await add(rows(1), self)
  expect(await d.tick()).toBe(1)
  expect(calls.map((c) => c.id)).toEqual([other])
})

test('trần 60 lần mỗi giờ: 61 sự kiện gọi 60 lần, một lượt skipped, một thông báo; tick sau không ghi thêm', async () => {
  await drain()
  const id = await routineOn({ kind: 'table_row', tableId })
  const { calls, d } = harness()
  await add(rows(61))
  let fired = 0
  while ((await pending()).length) fired += await d.tick()
  expect(calls.filter((c) => c.id === id)).toHaveLength(60)
  expect(fired).toBeGreaterThanOrEqual(60)
  const skipped = (await db.select().from(schema.routineRun).where(eq(schema.routineRun.routineId, id))).filter((r) => r.status === 'skipped')
  expect(skipped).toHaveLength(1)
  expect(skipped[0]).toMatchObject({ trigger: 'table_row', note: 'Quá 60 lần/giờ' })
  const notes = await db.select().from(schema.notification).where(and(eq(schema.notification.userId, 'u1'), eq(schema.notification.type, 'routine.table_rate_limited')))
  expect(notes).toHaveLength(1)
  await add(rows(1))
  await d.tick()
  expect((await db.select().from(schema.routineRun).where(eq(schema.routineRun.routineId, id))).filter((r) => r.status === 'skipped')).toHaveLength(1)
  expect(await db.select().from(schema.notification).where(eq(schema.notification.type, 'routine.table_rate_limited'))).toHaveLength(1)
})

test('trần tính cả lượt đã chạy trong giờ qua (routine_run trigger table_row)', async () => {
  await drain()
  const id = await routineOn({ kind: 'table_row', tableId })
  for (let i = 0; i < 60; i++) await db.insert(schema.routineRun).values({ orgId: 'o1', spaceId: 's1', routineId: id, scheduledFor: new Date(NOW.getTime() - 60_000 - i), trigger: 'table_row', status: 'done', createdAt: new Date(NOW.getTime() - 60_000 - i) })
  const { calls, d } = harness()
  await add(rows(1))
  await d.tick()
  expect(calls.filter((c) => c.id === id)).toHaveLength(0)
  expect((await db.select().from(schema.routineRun).where(and(eq(schema.routineRun.routineId, id), eq(schema.routineRun.status, 'skipped')))).length).toBe(1)
})

test('dòng đã xoá, routine tắt, routine lưu trữ: không gọi; sự kiện vẫn được đánh dấu đã xử lý', async () => {
  await drain()
  const off = await routineOn({ kind: 'table_row', tableId }, { enabled: false })
  const gone = await routineOn({ kind: 'table_row', tableId })
  const arch = await routineOn({ kind: 'table_row', tableId })
  await db.update(schema.routine).set({ archivedAt: NOW }).where(eq(schema.routine.id, arch))
  await db.update(schema.routine).set({ enabled: false }).where(eq(schema.routine.id, gone)) // sẽ bật lại ở phần dòng xoá
  const { calls, d } = harness()
  const made = await add(rows(1))
  expect(await d.tick()).toBe(0)
  expect(calls).toHaveLength(0)
  expect(await pending()).toHaveLength(0)

  await db.update(schema.routine).set({ enabled: true }).where(eq(schema.routine.id, gone))
  const second = await add(rows(1))
  await db.delete(schema.dataTableRow).where(eq(schema.dataTableRow.id, second[0]!))
  expect(await d.tick()).toBe(0)
  expect(calls).toHaveLength(0)
  expect(await pending()).toHaveLength(0)
  expect(made).toHaveLength(1)
  expect(off).not.toBe(gone)
})

test('fire lỗi một lần không dừng các lần còn lại', async () => {
  await drain()
  const a = await routineOn({ kind: 'table_row', tableId })
  const b = await routineOn({ kind: 'table_row', tableId })
  const seen: string[] = []
  const d = new TableRowDispatcher({ db, master, now: () => NOW, fire: async (id) => { if (id === a) throw new Error('hỏng'); seen.push(id) } })
  await add(rows(1))
  const warn = console.warn; console.warn = () => {}
  try { expect(await d.tick()).toBe(2) } finally { console.warn = warn }
  expect(seen).toEqual([b])
  expect(await pending()).toHaveLength(0)
})

test('schedule_create của bot: gọi bảng và cột bằng tên, lưu bằng mã; bảng lạ hoặc cột lạ báo lỗi tiếng Việt', async () => {
  const botId = `b${++nBot}`
  await db.insert(schema.bot).values({ id: botId, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Tín' })
  const tools = new RoutineTools({ db, master, now: () => NOW, skip: () => {} })
  const call = async (tool: string, args: Record<string, unknown>) => {
    const r = await tools.handleCall('space:s1', { type: 'computer.call', callId: 'c', botId, tool, args } as never)
    return { ok: r.ok, text: r.text }
  }
  const ok = await call('routine.create', { name: 'Đơn lớn', instruction: 'Xử lý', trigger: { kind: 'table_row', table: 'đơn HÀNG', filters: [{ column: 'Tổng', op: 'gt', value: 5_000_000 }, { column: 'Trạng thái', op: 'is', value: 'Mới' }] } })
  expect(ok.ok).toBe(true)
  const id = JSON.parse(ok.text).id as string
  expect(JSON.parse(ok.text).describe).toBe('Khi có dòng mới trong bảng Đơn hàng')
  expect(JSON.parse((await call('routine.list', {})).text).find((x: { id: string }) => x.id === id).describe).toBe('Khi có dòng mới trong bảng Đơn hàng')
  const [row] = await db.select().from(schema.routine).where(eq(schema.routine.id, id))
  expect(row!.trigger).toEqual({ kind: 'table_row', tableId, filters: [{ column: cTotal, op: 'gt', value: 5_000_000 }, { column: cStatus, op: 'is', value: oNew }] })

  const noTable = await call('routine.create', { name: 'X', instruction: 'Y', trigger: { kind: 'table_row', table: 'Không có' } })
  expect(noTable).toMatchObject({ ok: false }); expect(noTable.text).toMatch(/^\[INVALID\] Không có bảng "Không có"/)
  const noCol = await call('routine.create', { name: 'X', instruction: 'Y', trigger: { kind: 'table_row', table: 'Đơn hàng', filters: [{ column: 'Lạ', op: 'eq', value: 1 }] } })
  expect(noCol.ok).toBe(false); expect(noCol.text).toMatch(/^\[INVALID\] Cột "Lạ" không có/)

  const upd = await call('routine.update', { id, trigger: { kind: 'table_row', table: 'Đơn hàng' } })
  expect(upd.ok).toBe(true)
  expect(JSON.parse(upd.text).describe).toBe('Khi có dòng mới trong bảng Đơn hàng')
  expect((await db.select().from(schema.routine).where(eq(schema.routine.id, id)))[0]!.trigger).toEqual({ kind: 'table_row', tableId })
})

test('trigger table_row với bảng ở space khác hoặc không có: createRoutine từ chối', async () => {
  await db.insert(schema.space).values({ id: 's2', orgId: 'o1', name: 'Khác', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's2', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's2') })
  const other = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's2', name: 'Riêng s2', actor: 'user:u1' }))).id
  const botId = `b${++nBot}`
  await db.insert(schema.bot).values({ id: botId, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Tín' })
  for (const tid of [other, 'khong-co']) {
    await expect(db.transaction((tx) => createRoutine(tx, master, { spaceId: 's1', botId, name: 'X', instruction: 'Y', trigger: { kind: 'table_row', tableId: tid }, createdBy: 'user:u1', now: NOW })))
      .rejects.toMatchObject({ code: 'INVALID', message: 'Lịch không hợp lệ: không tìm thấy bảng dữ liệu trong space này' })
  }
})

test('một sự kiện lỗi khi xử lý không kẹt cả lô: bảng khác vẫn gọi, mọi sự kiện được đánh dấu', async () => {
  await drain()
  const good = await routineOn({ kind: 'table_row', tableId })
  const bad = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Hỏng', actor: 'user:u1' }))).id
  const poisoned = await routineOn({ kind: 'table_row', tableId: bad })
  // Người tạo không còn trong bảng user và routine đã chạm trần: ghi thông báo vi phạm khoá ngoại, sự kiện này lỗi.
  await db.update(schema.routine).set({ createdBy: 'user:ma' }).where(eq(schema.routine.id, poisoned))
  for (let i = 0; i < 60; i++) await db.insert(schema.routineRun).values({ orgId: 'o1', spaceId: 's1', routineId: poisoned, scheduledFor: new Date(NOW.getTime() - 60_000 - i), trigger: 'table_row', status: 'done', createdAt: new Date(NOW.getTime() - 60_000 - i) })
  await db.transaction((tx) => createRows(tx, { tableId: bad, actor: 'user:u1', rows: [{}] }))
  const { calls, d } = harness()
  await add(rows(1))
  expect(await pending()).toHaveLength(2)
  const warned: string[] = []
  const warn = console.warn; console.warn = (m: string) => { warned.push(m) }
  try { expect(await d.tick()).toBe(1) } finally { console.warn = warn }
  expect(warned.join('|')).toContain(bad)
  expect(calls.map((c) => c.id)).toEqual([good])
  expect(await pending()).toHaveLength(0)
  // Savepoint của sự kiện lỗi đã lùi: không còn lượt skipped nửa vời của routine hỏng.
  expect((await db.select().from(schema.routineRun).where(and(eq(schema.routineRun.routineId, poisoned), eq(schema.routineRun.status, 'skipped')))).length).toBe(0)
})

test('hai vòng chồng nhau trong một tiến trình: vòng sau bỏ qua, không gọi trùng', async () => {
  await drain()
  await routineOn({ kind: 'table_row', tableId })
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const seen: string[] = []
  const d = new TableRowDispatcher({ db, master, now: () => NOW, fire: async (id) => { seen.push(id); await gate } })
  await add(rows(1))
  const first = d.tick()
  await vi.waitFor(() => expect(seen).toHaveLength(1))
  expect(await d.tick()).toBe(0)
  release()
  expect(await first).toBe(1)
  expect(seen).toHaveLength(1)
  expect(await d.tick()).toBe(0)
})

test('dòng quá lớn: cắt chữ dài rồi vẫn gọi; cắt rồi vẫn quá trần thì ghi lượt skipped, không bỏ lặng', async () => {
  await drain()
  const id = await routineOn({ kind: 'table_row', tableId })
  const created = await add(rows(1))
  await db.update(schema.dataTableRow).set({ values: { [cName]: 'x'.repeat(100_000) } }).where(eq(schema.dataTableRow.id, created[0]!))
  const { calls, d } = harness()
  expect(await d.tick()).toBe(1)
  const payload = JSON.parse(calls[0]!.payload)
  expect(payload.values.Khách.length).toBe(1001)
  expect(payload.values.Khách.endsWith('…')).toBe(true)
  expect(payload.cols).toBeUndefined()
  expect(Buffer.byteLength(calls[0]!.payload)).toBeLessThanOrEqual(64 * 1024)

  await db.update(schema.routine).set({ enabled: false })
  const cols: Column[] = Array.from({ length: 50 }, (_, i) => ({ id: newColumnId(), name: `Cột ${i}`, type: 'text' as const }))
  const big = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Rộng', columns: cols, actor: 'user:u1' }))).id
  const wide = await routineOn({ kind: 'table_row', tableId: big })
  const [r1] = await db.transaction((tx) => createRows(tx, { tableId: big, actor: 'user:u1', rows: [{ [cols[0]!.id]: 'a' }] }))
  await db.update(schema.dataTableRow).set({ values: Object.fromEntries(cols.map((c) => [c.id, 'ế'.repeat(1000)])) }).where(eq(schema.dataTableRow.id, r1!))
  calls.length = 0
  expect(await d.tick()).toBe(0)
  expect(calls).toHaveLength(0)
  const skipped = (await db.select().from(schema.routineRun).where(eq(schema.routineRun.routineId, wide))).filter((r) => r.status === 'skipped')
  expect(skipped).toHaveLength(1)
  expect(skipped[0]).toMatchObject({ trigger: 'table_row', note: 'Dòng quá lớn để gửi cho routine' })
  expect(id).not.toBe(wide)
  expect(await pending()).toHaveLength(0)
})

test('nhiều dòng quá lớn trong một vòng: mỗi sự kiện một lượt skipped riêng, trùng giờ hẹn có sẵn không làm mất lượt khác', async () => {
  await drain()
  const cols: Column[] = Array.from({ length: 50 }, (_, i) => ({ id: newColumnId(), name: `Cột ${i}`, type: 'text' as const }))
  const big = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Rộng hai', columns: cols, actor: 'user:u1' }))).id
  const a = await routineOn({ kind: 'table_row', tableId: big })
  const b = await routineOn({ kind: 'table_row', tableId: big })
  const made = await db.transaction((tx) => createRows(tx, { tableId: big, actor: 'user:u1', rows: [{ [cols[0]!.id]: 'a' }, { [cols[0]!.id]: 'b' }, { [cols[0]!.id]: 'c' }] }))
  for (const rid of made) await db.update(schema.dataTableRow).set({ values: Object.fromEntries(cols.map((c) => [c.id, 'ế'.repeat(1000)])) }).where(eq(schema.dataTableRow.id, rid))
  // giờ hẹn đã bị chiếm sẵn
  await db.insert(schema.routineRun).values({ orgId: 'o1', spaceId: 's1', routineId: a, scheduledFor: new Date(NOW.getTime() + 1), trigger: 'table_row', status: 'skipped' })
  const { calls, d } = harness()
  expect(await d.tick()).toBe(0)
  expect(calls).toHaveLength(0)
  const skipped = async (id: string) => (await db.select().from(schema.routineRun).where(eq(schema.routineRun.routineId, id))).filter((r) => r.status === 'skipped' && r.note)
  expect((await skipped(b)).length).toBe(3)
  expect((await skipped(a)).length).toBeGreaterThanOrEqual(2)
  expect(await pending()).toHaveLength(0)
})

// ---------- NC25a task 2: cols theo mã cột (chỉ workflow nhận) ----------

/** Workflow ẩn (kind 'workflow') có bản đang chạy gồm kích hoạt và một bước gửi tin có `config`. */
async function workflowOn(tid: string, text: string, version = true) {
  const id = `wf-${++nBot}`
  const g = { steps: [
    { id: 's_trig0001', kind: 'trigger.table_row', name: 'Kích hoạt', config: { tableId: tid, filters: [] }, pos: { x: 0, y: 0 } },
    { id: 's_send0001', kind: 'send.message', name: 'Báo', config: { to: 'member', userIds: ['u1'], text }, pos: { x: 0, y: 100 } },
  ], edges: [{ from: 's_trig0001', port: 'next', to: 's_send0001' }] }
  await db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId: 's1', name: `Quy trình ${id}`, draft: g as never, createdBy: 'u1', status: 'on', runAs: 'u1' })
  if (version) {
    await db.insert(schema.workflowVersion).values({ id: `v-${id}`, orgId: 'o1', spaceId: 's1', workflowId: id, version: 1, graph: g as never, publishedBy: 'u1' })
    await db.update(schema.workflow).set({ currentVersionId: `v-${id}` }).where(eq(schema.workflow.id, id))
  }
  await db.update(schema.routine).set({ enabled: false })
  await db.insert(schema.bot).values({ id: `b-${id}`, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Tín' })
  await db.insert(schema.routine).values({ id: `r-${id}`, orgId: 'o1', spaceId: 's1', botId: `b-${id}`, name: `wf ${id}`, instruction: '', kind: 'workflow', workflowId: id, enabled: true, trigger: { kind: 'table_row', tableId: tid, filters: [] } as never, timezone: 'Asia/Ho_Chi_Minh', createdBy: 'user:u1', userId: 'u1' })
  return `r-${id}`
}
async function wideTable(n: number, len = 1500) {
  const cols: Column[] = Array.from({ length: n }, (_, i) => ({ id: newColumnId(), name: `Cột ${i}`, type: 'text' as const }))
  const id = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: `Rộng ${cols.length}-${++nBot}`, columns: cols, actor: 'user:u1' }))).id
  const [rid] = await db.transaction((tx) => createRows(tx, { tableId: id, actor: 'user:u1', rows: [{ [cols[0]!.id]: 'a' }] }))
  await db.update(schema.dataTableRow).set({ values: Object.fromEntries(cols.map((c) => [c.id, 'a'.repeat(len)])) }).where(eq(schema.dataTableRow.id, rid!))
  return { id, cols }
}
const skippedOf = async (rt: string) => (await db.select().from(schema.routineRun).where(eq(schema.routineRun.routineId, rt))).filter((r) => r.status === 'skipped')

test('workflow nhận cả values (tên cột) và cols (mã cột): đổi tên cột sau đó cols vẫn đúng mã; tên cột lạ a.b {x} dùng được qua cols', async () => {
  await drain()
  const cOdd = newColumnId(), cPlain = newColumnId()
  const odd = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Lạ tên', columns: [{ id: cOdd, name: 'a.b {x}', type: 'text' }, { id: cPlain, name: 'Ghi chú', type: 'text' }], actor: 'user:u1' }))).id
  await workflowOn(odd, `{{Kích hoạt.cols.${cOdd}}} {{Kích hoạt.values.Ghi chú}}`)
  const [rid] = await db.transaction((tx) => createRows(tx, { tableId: odd, actor: 'user:u1', rows: [{ [cOdd]: 'giá trị lạ', [cPlain]: 'ghi' }] }))
  await db.update(schema.dataTable).set({ columns: [{ id: cOdd, name: 'Tên mới', type: 'text' }, { id: cPlain, name: 'Ghi chú', type: 'text' }] }).where(eq(schema.dataTable.id, odd))
  const { calls, d } = harness()
  expect(await d.tick()).toBe(1)
  const p = JSON.parse(calls[0]!.payload)
  expect(p.rowId).toBe(rid)
  expect(p.cols).toEqual({ [cOdd]: 'giá trị lạ', [cPlain]: 'ghi' })
  expect(p.values).toEqual({ 'Tên mới': 'giá trị lạ', 'Ghi chú': 'ghi' })
})

test('quá trần: workflow chỉ dùng cols thì bỏ values TRƯỚC khi cắt chữ (cols nguyên vẹn)', async () => {
  await drain()
  const { id, cols } = await wideTable(40)
  const rt = await workflowOn(id, `Xong {{Kích hoạt.cols.${cols[0]!.id}}}`)
  const { calls, d } = harness()
  expect(await d.tick()).toBe(1)
  expect(calls[0]!.id).toBe(rt)
  const p = JSON.parse(calls[0]!.payload)
  expect(p.values).toBeUndefined()
  expect(p.cols[cols[0]!.id].length).toBe(1500)
  expect(Buffer.byteLength(calls[0]!.payload)).toBeLessThanOrEqual(64 * 1024)
})

test('quá trần: workflow chỉ dùng values thì bỏ cols trước khi cắt chữ (values nguyên vẹn)', async () => {
  await drain()
  const { id, cols } = await wideTable(40)
  await workflowOn(id, `Xong {{Kích hoạt.values.${cols[0]!.name}}}`)
  const { calls, d } = harness()
  expect(await d.tick()).toBe(1)
  const p = JSON.parse(calls[0]!.payload)
  expect(p.cols).toBeUndefined()
  expect(p.values[cols[0]!.name].length).toBe(1500)
})

test('quá trần: nửa còn lại vẫn quá thì mới cắt chữ (workflow chỉ dùng cols, 50 cột)', async () => {
  await drain()
  const { id, cols } = await wideTable(50)
  await workflowOn(id, `{{Kích hoạt.cols.${cols[0]!.id}}}`)
  const { calls, d } = harness()
  expect(await d.tick()).toBe(1)
  const p = JSON.parse(calls[0]!.payload)
  expect(p.values).toBeUndefined()
  expect(p.cols[cols[0]!.id].length).toBe(1001)
  expect(Buffer.byteLength(calls[0]!.payload)).toBeLessThanOrEqual(64 * 1024)
})

test('{{Kích hoạt}} (cả khối JSON) cần cả values và cols: quá trần thì cắt chữ cả hai, vẫn quá thì skipped', async () => {
  await drain()
  const { id } = await wideTable(30)
  const wf = await workflowOn(id, 'Dữ liệu: {{Kích hoạt}}')
  const { calls, d } = harness()
  expect(await d.tick()).toBe(1)
  const p = JSON.parse(calls[0]!.payload)
  expect(Object.keys(p.values)).toHaveLength(30)
  expect(Object.keys(p.cols)).toHaveLength(30)
  expect(Object.values(p.values)[0]).toHaveLength(1001)
  expect(await skippedOf(wf)).toHaveLength(0)
  // 50 cột x 1000 ký tự có dấu: cắt xong vẫn quá trần ở hai nửa.
  const big = await wideTable(50, 3000)
  await db.update(schema.routine).set({ enabled: false })
  const wf2 = await workflowOn(big.id, 'Dữ liệu: {{ Kích hoạt }}')
  await db.update(schema.dataTableRow).set({ values: Object.fromEntries(big.cols.map((c) => [c.id, 'ế'.repeat(3000)])) }).where(eq(schema.dataTableRow.tableId, big.id))
  calls.length = 0
  expect(await d.tick()).toBe(0)
  expect(calls).toHaveLength(0)
  expect(await skippedOf(wf2)).toHaveLength(1)
})

test('{{Kích hoạt}} quá trần, cắt chữ cả hai nửa vẫn quá: bỏ cols (không có biến cols.*) trước khi bỏ lượt', async () => {
  await drain()
  const { id, cols } = await wideTable(40)
  const wf = await workflowOn(id, 'Dữ liệu: {{Kích hoạt}}')
  const { calls, d } = harness()
  expect(await d.tick()).toBe(1)
  const p = JSON.parse(calls[0]!.payload)
  expect(p.cols).toBeUndefined()
  expect(p.values[cols[0]!.name]).toHaveLength(1500)
  expect(await skippedOf(wf)).toHaveLength(0)
})

test('{{Kích hoạt}} cùng biến cols.* quá trần: bỏ values (không có biến values.*), giữ cols', async () => {
  await drain()
  const { id, cols } = await wideTable(40)
  await workflowOn(id, `Dữ liệu: {{Kích hoạt}} {{Kích hoạt.cols.${cols[0]!.id}}}`)
  const { calls, d } = harness()
  expect(await d.tick()).toBe(1)
  const p = JSON.parse(calls[0]!.payload)
  expect(p.values).toBeUndefined()
  expect(p.cols[cols[0]!.id]).toHaveLength(1500)
})

test('workflow không thấy bản đang chạy: coi như cần values, không cần cols', async () => {
  await drain()
  const { id } = await wideTable(40)
  await workflowOn(id, 'x', false)
  const { calls, d } = harness()
  expect(await d.tick()).toBe(1)
  const p = JSON.parse(calls[0]!.payload)
  expect(p.cols).toBeUndefined()
  expect(p.values['Cột 0']).toHaveLength(1500)
})

test('không hồi quy: routine thường nhận values 32-64 KB nguyên vẹn, không có cols', async () => {
  await drain()
  const { id, cols } = await wideTable(40)
  await routineOn({ kind: 'table_row', tableId: id })
  const { calls, d } = harness()
  expect(await d.tick()).toBe(1)
  const p = JSON.parse(calls[0]!.payload)
  expect(p.cols).toBeUndefined()
  expect(p.values[cols[0]!.name]).toHaveLength(1500)
  expect(Buffer.byteLength(calls[0]!.payload)).toBeGreaterThan(32 * 1024)
})
