// NC18: duyệt tool bảng: phân loại, tóm tắt thẻ, "Luôn cho phép" theo bảng, tool cứng, nhiễm, phiên chạy thử.
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, createRows, publishVersion, createTable, newWrappedSpaceKey, runMigrations, schema, type Db } from '@aris/db'
import { newColumnId, newOptionId, type Column } from '@aris/contracts/tables'
import { toolLabel } from '@aris/contracts'
// @ts-expect-error bridge là JS thuần chạy trong dsh
import { taintOf } from '../bridge/index.js'
import { classify, summarize } from '../src/approvals/classify.ts'
import { Gate } from '../src/approvals/gate.ts'
import { TEST_TOOL_DENIED } from '../src/approvals/test.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
let idA = '', idB = '', rowId = ''
const cCode = newColumnId(), cName = newColumnId(), cTotal = newColumnId(), cStatus = newColumnId()
const oShip = newOptionId(), oSwap = newOptionId()
const posted: Array<Record<string, any>> = []
const projector = { postCard: async (_b: string, _r: string | undefined, c: Record<string, unknown>) => { posted.push(c); return `m${posted.length}` }, updateCard: async () => {} }
let seq = 0
const newRun = async () => { const id = `r${++seq}`; await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' }); return id }
const check = (gate: Gate, runId: string, tool: string, args: unknown) => gate.check({ botId: 'b1', runId, toolCallId: `c${++seq}`, tool, args })
const lastCard = () => posted.at(-1)!
/** Chờ thẻ mới, rồi từ chối để lời gọi kết thúc. */
async function cardOf(gate: Gate, p: Promise<unknown>, from: number) {
  await vi.waitFor(() => expect(posted.length).toBeGreaterThan(from))
  const card = posted[from]!
  await gate.answer({ cardId: String(card.id), userId: 'u1', decision: 'deny' })
  await p
  return card
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'lan@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Nhóm', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Tín', approvalMode: 'never' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  const columns: Column[] = [
    { id: cCode, name: 'Mã đơn', type: 'text' }, { id: cName, name: 'Khách', type: 'text' }, { id: cTotal, name: 'Tổng', type: 'number', number: { decimals: 0 } },
    { id: cStatus, name: 'Trạng thái', type: 'select', select: { multi: false, options: [{ id: oShip, label: 'Đang giao', color: 'blue' }, { id: oSwap, label: 'Chờ đổi hàng', color: 'green' }] } },
  ]
  idA = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Đơn hàng', columns, actor: 'user:u1' }))).id
  idB = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Khách hàng', actor: 'user:u1' }))).id
  rowId = (await db.transaction((tx) => createRows(tx, { tableId: idA, actor: 'user:u1', rows: [{ [cCode]: 'DH-1001', [cName]: 'An', [cTotal]: 100, [cStatus]: oShip }] })))[0]!
})
afterAll(async () => { await end?.(); await t?.drop() })

test('phân loại: tool đọc bảng là read, tool ghi bảng là write', () => {
  for (const n of ['list_tables', 'describe_table', 'query_table', 'get_row']) expect(classify(n), n).toBe('read')
  for (const n of ['add_rows', 'update_row', 'delete_rows', 'create_table', 'change_table_columns']) expect(classify(n), n).toBe('write')
})

test('nhãn thẻ tiếng Việt cho 9 tool bảng', () => {
  expect(toolLabel('add_rows')).toBe('Thêm dòng vào bảng')
  expect(toolLabel('update_row')).toBe('Sửa dòng bảng')
  expect(toolLabel('delete_rows')).toBe('Xoá dòng bảng')
  expect(toolLabel('create_table')).toBe('Tạo bảng')
  expect(toolLabel('change_table_columns')).toBe('Đổi cột bảng')
  for (const n of ['list_tables', 'describe_table', 'query_table', 'get_row']) expect(toolLabel(n), n).not.toBe(n)
})

test('tóm tắt add_rows: số dòng, tối đa 3 dòng xem trước, 4 cột đầu, giá trị cắt 40 ký tự', () => {
  const rows = [
    { values: { 'Mã đơn': 'DH-1295', Khách: 'Anh Hải Đăng', Tổng: 1900000, 'Trạng thái': 'Mới', 'Ghi chú': 'không hiện' } },
    { values: { 'Mã đơn': 'DH-1296', Khách: 'Chị Lan' } },
  ]
  expect(summarize('add_rows', { table: 'Đơn hàng', rows })).toBe('Thêm 2 dòng vào bảng Đơn hàng\nMã đơn: DH-1295 · Khách: Anh Hải Đăng · Tổng: 1900000 · Trạng thái: Mới\nMã đơn: DH-1296 · Khách: Chị Lan')
  const many = Array.from({ length: 5 }, (_, i) => ({ values: { A: `v${i}` } }))
  expect(summarize('add_rows', { table: 'T', rows: many }).split('\n')).toHaveLength(4)
  expect(summarize('add_rows', { table: 'T', rows: [{ values: { A: 'x'.repeat(60) } }] })).toBe(`Thêm 1 dòng vào bảng T\nA: ${'x'.repeat(40)}…`)
})

test('tóm tắt update_row, delete_rows, create_table, change_table_columns', () => {
  expect(summarize('update_row', { table: 'Đơn hàng', row_id: 'row_1', values: { 'Trạng thái': 'Chờ đổi hàng', Tổng: 5 } })).toBe('Sửa dòng row_1 trong bảng Đơn hàng\nTrạng thái: → Chờ đổi hàng\nTổng: → 5')
  expect(summarize('delete_rows', { table: 'Đơn hàng', row_ids: ['a', 'b'] })).toBe('Xoá 2 dòng khỏi bảng Đơn hàng\na\nb')
  expect(summarize('delete_rows', { table: 'T', row_ids: ['1', '2', '3', '4', '5', '6', '7'] }).split('\n')).toHaveLength(6)
  expect(summarize('create_table', { name: 'Kho', columns: [{ name: 'Tên', type: 'text' }, { name: 'SL', type: 'number' }, { name: 'Ngày nhập', type: 'date' }, { name: 'Loại', type: 'select' }, { name: 'Phụ trách', type: 'person' }, { name: 'Ảnh', type: 'file' }] }))
    .toBe('Tạo bảng "Kho"\nTên · Chữ\nSL · Số\nNgày nhập · Ngày\nLoại · Chọn\nPhụ trách · Người\nẢnh · Tệp')
  const s = summarize('change_table_columns', { table: 'Đơn hàng', add: [{ name: 'Ghi chú', type: 'text' }], rename: [{ from: 'Khách', to: 'Tên khách' }], remove: ['Tổng'], options: [{ column: 'Trạng thái', add: ['Huỷ'], remove: ['Mới'] }] })
  expect(s.split('\n')[0]).toBe('Đổi cột bảng Đơn hàng')
  expect(s).toContain('Thêm cột Ghi chú · Chữ')
  expect(s).toContain('Đổi tên Khách → Tên khách')
  expect(s).toContain('Xoá cột Tổng')
  expect(s).toContain('Trạng thái: thêm nhãn Huỷ; bỏ nhãn Mới')
})

test('thẻ add_rows: khoá luật theo bảng, nhãn "Bảng · tên", tóm tắt đúng', async () => {
  const gate = new Gate({ db, master, projector, timeoutMs: 5_000 }); await db.update(schema.bot).set({ approvalMode: 'ask' }).where(eq(schema.bot.id, 'b1'))
  const from = posted.length
  const args = { table: 'đơn hàng', rows: [{ values: { 'Mã đơn': 'DH-1295', Khách: 'Anh Hải Đăng', Tổng: 1900000, 'Trạng thái': 'Mới' } }] }
  const card = await cardOf(gate, check(gate, await newRun(), 'add_rows', args), from)
  expect(card).toMatchObject({ tool: 'add_rows', ruleKey: `table:${idA}`, ruleLabel: 'Bảng · Đơn hàng', summary: 'Thêm 1 dòng vào bảng đơn hàng\nMã đơn: DH-1295 · Khách: Anh Hải Đăng · Tổng: 1900000 · Trạng thái: Mới' })
  expect(card).not.toHaveProperty('noAlways')
})

test('bảng không có: thẻ vẫn hiện tóm tắt thô, không có khoá luật', async () => {
  const gate = new Gate({ db, master, projector, timeoutMs: 5_000 })
  const from = posted.length
  const card = await cardOf(gate, check(gate, await newRun(), 'add_rows', { table: 'Không có', rows: [{ values: { A: 1 } }] }), from)
  expect(card.summary).toBe('Thêm 1 dòng vào bảng Không có\nA: 1')
  expect(card).not.toHaveProperty('ruleKey')
})

test('thẻ update_row: giá trị cũ → mới, mã dòng thay bằng giá trị cột đầu', async () => {
  const gate = new Gate({ db, master, projector, timeoutMs: 5_000 })
  const from = posted.length
  const card = await cardOf(gate, check(gate, await newRun(), 'update_row', { table: idA, row_id: rowId, values: { 'Trạng thái': 'Chờ đổi hàng' } }), from)
  expect(card).toMatchObject({ ruleKey: `table:${idA}`, ruleLabel: 'Bảng · Đơn hàng' })
  expect(card.summary).toBe('Sửa dòng DH-1001 trong bảng Đơn hàng\nTrạng thái: Đang giao → Chờ đổi hàng')
})

test('"Luôn cho phép" add_rows bảng A: lần sau vào A qua, vào bảng B vẫn hỏi', async () => {
  const gate = new Gate({ db, master, projector, timeoutMs: 5_000 })
  const run = await newRun()
  let from = posted.length
  const first = check(gate, run, 'add_rows', { table: 'Đơn hàng', rows: [{ values: { 'Mã đơn': 'X1' } }] })
  await vi.waitFor(() => expect(posted.length).toBeGreaterThan(from))
  await gate.answer({ cardId: String(posted[from]!.id), userId: 'u1', decision: 'always', pattern: `table:${idA}` })
  expect(await first).toEqual({ verdict: 'allow' })
  const [rule] = await db.select().from(schema.approvalRule).where(eq(schema.approvalRule.tool, 'add_rows'))
  expect(rule).toMatchObject({ botId: 'b1', pattern: `table:${idA}`, effect: 'allow' })
  from = posted.length
  expect(await check(gate, run, 'add_rows', { table: 'Đơn hàng', rows: [{ values: { 'Mã đơn': 'X2' } }] })).toEqual({ verdict: 'allow' })
  expect(posted.length).toBe(from)
  // Tìm theo mã bảng cũng qua; bảng khác thì hỏi; update_row cùng bảng là tool khác nên hỏi.
  expect(await check(gate, run, 'add_rows', { table: idA, rows: [{ values: { 'Mã đơn': 'X3' } }] })).toEqual({ verdict: 'allow' })
  await cardOf(gate, check(gate, run, 'add_rows', { table: 'Khách hàng', rows: [{ values: { A: 1 } }] }), from)
  const f2 = posted.length
  await cardOf(gate, check(gate, run, 'update_row', { table: 'Đơn hàng', row_id: rowId, values: { 'Mã đơn': 'Z' } }), f2)
})

test('xoá dòng, tạo bảng, đổi cột: luôn hỏi dù chế độ Không hỏi, không "Luôn cho phép"', async () => {
  const gate = new Gate({ db, master, projector, timeoutMs: 5_000 })
  await db.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, 'b1'))
  const calls: Array<[string, unknown]> = [
    ['delete_rows', { table: 'Đơn hàng', row_ids: [rowId] }],
    ['create_table', { name: 'Mới', columns: [{ name: 'A', type: 'text' }] }],
    ['change_table_columns', { table: 'Đơn hàng', remove: ['Tổng'] }],
  ]
  for (const [tool, args] of calls) {
    const from = posted.length
    const p = check(gate, await newRun(), tool, args)
    await vi.waitFor(() => expect(posted.length, tool).toBeGreaterThan(from))
    const card = posted[from]!
    expect(card, tool).toMatchObject({ tool, noAlways: true, source: 'mode', reason: 'Xoá dòng, tạo bảng và đổi cột bảng luôn cần duyệt' })
    await expect(gate.answer({ cardId: String(card.id), userId: 'u1', decision: 'always', pattern: 'x' }), tool).rejects.toMatchObject({ code: 'BAD_PARAMS' })
    await gate.answer({ cardId: String(card.id), userId: 'u1', decision: 'deny' })
    expect(await p, tool).toMatchObject({ verdict: 'deny' })
  }
  // Ở Không hỏi, thêm/sửa dòng thì qua luôn.
  expect(await check(gate, await newRun(), 'add_rows', { table: 'Khách hàng', rows: [{ values: { A: 1 } }] })).toEqual({ verdict: 'allow' })
  expect(await check(gate, await newRun(), 'query_table', { table: 'Đơn hàng' })).toEqual({ verdict: 'allow' })
})

test('query_table và get_row làm nhiễm lượt; sau đó thêm dòng hỏi, message_user vẫn qua', async () => {
  expect(taintOf('query_table', { table: 'Đơn hàng' })).toBe('bảng dữ liệu')
  expect(taintOf('get_row', { table: 'Đơn hàng', row_id: 'r' })).toBe('bảng dữ liệu')
  for (const n of ['list_tables', 'describe_table', 'add_rows', 'update_row']) expect(taintOf(n, {}), n).toBeUndefined()
  const gate = new Gate({ db, master, projector, timeoutMs: 5_000 })
  await db.delete(schema.approvalRule).where(eq(schema.approvalRule.tool, 'add_rows'))
  const run = await newRun()
  expect(await check(gate, run, 'add_rows', { table: 'Khách hàng', rows: [{ values: { A: 1 } }] })).toEqual({ verdict: 'allow' })
  await gate.taint({ botId: 'b1', runId: run, source: 'bảng dữ liệu' })
  const from = posted.length
  const card = await cardOf(gate, check(gate, run, 'add_rows', { table: 'Khách hàng', rows: [{ values: { A: 1 } }] }), from)
  expect(card).toMatchObject({ source: 'taint' })
  expect(await check(gate, run, 'message_user', { text: 'xong' })).toEqual({ verdict: 'allow' })
  expect(await check(gate, run, 'query_table', { table: 'Đơn hàng' })).toEqual({ verdict: 'allow' })
})

test('phiên chạy thử: 5 tool ghi bảng bị từ chối như tool cài đặt, tool đọc vẫn qua', async () => {
  const tests = { get: async () => ({ threadId: 'th1', botId: 'b1', purpose: 'draft', spec: { approvalMode: 'never' }, skillOverrides: {}, autoDeny: false }) } as never
  const gate = new Gate({ db, master, projector, timeoutMs: 5_000, tests })
  const run = await newRun()
  const from = posted.length
  const session = privateSession('b1')
  for (const tool of ['add_rows', 'update_row', 'delete_rows', 'create_table', 'change_table_columns']) {
    expect(await gate.check({ botId: 'b1', runId: run, toolCallId: `t${++seq}`, tool, args: { table: 'Đơn hàng' }, session }), tool).toEqual({ verdict: 'deny', reason: TEST_TOOL_DENIED })
  }
  for (const tool of ['list_tables', 'describe_table', 'query_table', 'get_row']) {
    expect(await gate.check({ botId: 'b1', runId: run, toolCallId: `t${++seq}`, tool, args: { table: 'Đơn hàng' }, session }), tool).toEqual({ verdict: 'allow' })
  }
  expect(posted.length).toBe(from)
})

test('thẻ publish_app có data: dòng dữ liệu từng bảng; trang đang công khai thì thêm cảnh báo; không mời "Luôn cho phép"', async () => {
  const data = [{ name: 'don', table: 'Đơn hàng', columns: ['Khách', 'Tổng'], limit: 50 }, { name: 'kh', table: 'Khách hàng', columns: ['Tên'] }]
  const line1 = 'Trang sẽ hiện dữ liệu từ bảng: Đơn hàng (Khách, Tổng), tối đa 50 dòng'
  const line2 = 'Trang sẽ hiện dữ liệu từ bảng: Khách hàng (Tên), tối đa 100 dòng'
  const warn = 'Trang đang có link công khai: ai có link đều xem được các cột này.'
  expect(summarize('publish_app', { slug: 'bc', title: 'BC', data })).toBe(`bc · BC\n${line1}\n${line2}`)
  expect(summarize('publish_app', { slug: 'bc', title: 'BC' })).toBe('bc · BC')
  await db.transaction((tx) => publishVersion(tx, master, { botId: 'b1', slug: 'bc', title: 'BC', html: '<p/>', assets: [], runId: null, userId: null }))
  const gate = new Gate({ db, master, projector, timeoutMs: 5_000 }); await db.update(schema.bot).set({ approvalMode: 'ask' }).where(eq(schema.bot.id, 'b1'))
  let from = posted.length
  const priv = await cardOf(gate, check(gate, await newRun(), 'publish_app', { slug: 'bc', title: 'BC', html: '<p/>', data }), from)
  expect(priv.summary).toBe(`bc · BC\n${line1}\n${line2}`); expect(priv.noAlways).toBe(true)
  await db.update(schema.appPage).set({ publicKey: 'K'.repeat(32) }).where(eq(schema.appPage.slug, 'bc'))
  from = posted.length
  const pub = await cardOf(gate, check(gate, await newRun(), 'publish_app', { slug: 'bc', title: 'BC', html: '<p/>', data }), from)
  expect(pub.summary).toBe(`bc · BC\n${line1}\n${line2}\n${warn}`)
  // Không khai data: tóm tắt cũ, không cảnh báo, vẫn mời luật.
  from = posted.length
  const plain = await cardOf(gate, check(gate, await newRun(), 'publish_app', { slug: 'bc', title: 'BC', html: '<p/>' }), from)
  expect(plain.summary).toBe('bc · BC'); expect(plain.noAlways).toBeUndefined()
})

test('thẻ publish_app: liệt kê cả cột lọc, tên cột đã tra từ mã, không cắt bớt tên cột', async () => {
  const data = [{ name: 'don', table: 'Đơn hàng', columns: [cCode, 'Tổng'], filters: [{ column: cStatus, op: 'is', value: 'Đang giao' }, { column: 'Khách', op: 'contains', value: 'A' }] }]
  const line = 'Trang sẽ hiện dữ liệu từ bảng: Đơn hàng (Mã đơn, Tổng), lọc theo: Trạng thái, Khách, tối đa 100 dòng'
  expect(summarize('publish_app', { slug: 'bc', title: 'BC', data: [{ table: 'Đơn hàng', columns: ['Mã', 'Tổng'], filters: [{ column: 'Ngày đặt', op: 'eq' }] }] }))
    .toBe('bc · BC\nTrang sẽ hiện dữ liệu từ bảng: Đơn hàng (Mã, Tổng), lọc theo: Ngày đặt, tối đa 100 dòng')
  const gate = new Gate({ db, master, projector, timeoutMs: 5_000 }); await db.update(schema.bot).set({ approvalMode: 'ask' }).where(eq(schema.bot.id, 'b1'))
  const from = posted.length
  const card = await cardOf(gate, check(gate, await newRun(), 'publish_app', { slug: 'bc', title: 'BC', html: '<p/>', data }), from)
  expect(card.summary).toContain(line)
  expect(card.summary).not.toContain(cCode)
  // Nhiều cột tên dài: không bị clip() cắt, cột cuối vẫn hiện.
  const many = Array.from({ length: 40 }, (_, i) => `Cột số ${i} ${'x'.repeat(40)}`)
  expect(summarize('publish_app', { slug: 'bc', title: 'BC', data: [{ table: 'Đơn hàng', columns: many }] })).toContain(many[39]!)
})

test('publish_app có data luôn qua thẻ, kể cả chế độ Không hỏi và luật Cho phép cả tool; không data thì giữ nguyên', async () => {
  const data = [{ name: 'don', table: 'Đơn hàng', columns: ['Khách'] }]
  const gate = new Gate({ db, master, projector, timeoutMs: 5_000 })
  await db.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, 'b1'))
  // chế độ Không hỏi + có data: thẻ, không mời "Luôn cho phép"
  let from = posted.length
  const never = await cardOf(gate, check(gate, await newRun(), 'publish_app', { slug: 'bc', title: 'BC', html: '<p/>', data }), from)
  expect(never.noAlways).toBe(true)
  // không data: qua thẳng
  expect(await check(gate, await newRun(), 'publish_app', { slug: 'bc', title: 'BC', html: '<p/>' })).toEqual({ verdict: 'allow' })
  // luật Cho phép cả tool: không data vẫn qua, có data vẫn thẻ
  await db.insert(schema.approvalRule).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', effect: 'allow', tool: 'publish_app', createdBy: 'u1' })
  try {
    expect(await check(gate, await newRun(), 'publish_app', { slug: 'bc', title: 'BC', html: '<p/>' })).toEqual({ verdict: 'allow' })
    from = posted.length
    const ruled = await cardOf(gate, check(gate, await newRun(), 'publish_app', { slug: 'bc', title: 'BC', html: '<p/>', data }), from)
    expect(ruled.noAlways).toBe(true)
    expect(ruled.summary).toContain('Trang sẽ hiện dữ liệu từ bảng: Đơn hàng (Khách)')
  } finally { await db.delete(schema.approvalRule).where(eq(schema.approvalRule.tool, 'publish_app')) }
})

test('thẻ tool issue: luật theo bảng, sửa và nhận hiện giá trị cũ → mới; đọc issue làm nhiễm nên sửa tiếp phải hỏi', async () => {
  const issues = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Issues', template: 'issues', actor: 'user:u1' }))).id
  const map = (await db.select().from(schema.dataTable).where(eq(schema.dataTable.id, issues)))[0]!.templateMap!
  const issueId = (await db.transaction((tx) => createRows(tx, { tableId: issues, actor: 'user:u1', rows: [{ [map.columns.title]: 'Sửa máy in', [map.columns.status]: map.statuses.todo }] })))[0]!
  for (const n of ['list_issues', 'get_issue']) { expect(classify(n), n).toBe('read'); expect(taintOf(n, {}), n).toBe('bảng dữ liệu') }
  for (const n of ['create_issue', 'update_issue', 'claim_issue']) expect(classify(n), n).toBe('write')
  expect(toolLabel('claim_issue')).toBe('Nhận issue')

  const gate = new Gate({ db, master, projector, timeoutMs: 5_000 })
  await db.update(schema.bot).set({ approvalMode: 'ask' }).where(eq(schema.bot.id, 'b1'))
  const card = async (tool: string, args: unknown) => cardOf(gate, check(gate, await newRun(), tool, args), posted.length)
  const rule = { ruleKey: `table:${issues}`, ruleLabel: 'Bảng · Issues' }
  expect(await card('update_issue', { issue_id: issueId, status: 'in_progress' })).toMatchObject({ ...rule, summary: 'Sửa dòng Sửa máy in trong bảng Issues\nTrạng thái: Cần làm → Đang làm' })
  expect(await card('claim_issue', { issue_id: issueId })).toMatchObject({ ...rule, summary: 'Sửa dòng Sửa máy in trong bảng Issues\nNgười nhận: → Tín' })
  expect(await card('create_issue', { title: 'Mới', assignee: 'me' })).toMatchObject({ ...rule, summary: 'Tạo issue trong bảng Issues\nTiêu đề: Mới\nNgười nhận: Tín' })
  const unknown = await card('update_issue', { issue_id: 'khong-co', title: 'x' })
  expect(unknown).not.toHaveProperty('ruleKey')
  expect(unknown.summary).toBe('Sửa issue khong-co\ntitle: x')

  // chế độ "Chỉ khi nhiễm": lượt sạch chạy thẳng, đã đọc bảng thì hỏi
  await db.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, 'b1'))
  const runId = await newRun()
  expect(await check(gate, runId, 'update_issue', { issue_id: issueId, status: 'done' })).toEqual({ verdict: 'allow' })
  await gate.taint({ botId: 'b1', runId, source: 'bảng dữ liệu' }) // như sau list_issues
  await cardOf(gate, check(gate, runId, 'update_issue', { issue_id: issueId, status: 'done' }), posted.length)
})
