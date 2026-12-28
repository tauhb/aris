import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, listChanges, newWrappedSpaceKey, readMemory, runMigrations, schema, writeMemory, type Db } from '@aris/db'
import { handleMemoryCall, renderDurable, type MemoryCall } from '../src/memory.ts'
import { groupSession, personSession, type SessionKey } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const mine = { spaceId: 's1', scope: 'bot' as const, botId: 'b1', userId: 'u1' }
const shared = { spaceId: 's1', scope: 'shared' as const }
const NOW = new Date('2026-11-24T03:00:00Z') // 10 giờ sáng 24/11 giờ Việt Nam

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u3', name: 'U3', email: 'u3@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Nhóm', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  await db.insert(schema.run).values([
    { id: 'r-user', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', trigger: 'user', status: 'running' },
    { id: 'r-routine', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', trigger: 'routine', status: 'running' },
  ])
})
afterAll(async () => { await end(); await t?.drop() })

let n = 0
const call = (tool: MemoryCall['tool'], args: Record<string, unknown>, runId?: string, session?: SessionKey) =>
  handleMemoryCall({ db, master, now: () => NOW }, 'space:s1', { type: 'computer.call', callId: `c${++n}`, botId: 'b1', tool, args, ...(runId ? { runId } : {}), ...(session ? { session } : {}) })
const read = (p: typeof mine | typeof shared) => db.transaction((tx) => readMemory(tx, master, p))

test('remember có expires_on: lưu exp; ngày đã qua hoặc sai dạng thì BAD_PARAMS, không ghi', async () => {
  const r = await call('memory.remember', { text: 'Tuần này khuyến mãi 11/11', expires_on: '2026-11-30' }, 'r-user')
  expect(r.ok).toBe(true)
  expect(r.text).toContain('hết hạn sau 2026-11-30')
  expect((await read(mine)).items.at(-1)).toMatchObject({ text: 'Tuần này khuyến mãi 11/11', exp: '2026-11-30' })
  const past = await call('memory.remember', { text: 'Sự kiện hôm qua', expires_on: '2026-11-23' }, 'r-user')
  expect(past).toMatchObject({ ok: false, text: '[BAD_PARAMS] hạn dùng đã qua' })
  const bad = await call('memory.save_shared_memory', { text: 'X', expires_on: '30/11' }, 'r-user')
  expect(bad.text).toBe('[BAD_PARAMS] hạn dùng phải là ngày dạng YYYY-MM-DD')
})

test('forget_topic: xoá mục ở cả hai sổ, thêm dòng Đã quên mỗi sổ, cùng một lô nguồn forget; kết quả kể lại', async () => {
  await db.transaction((tx) => writeMemory(tx, master, { ...mine, by: 'user:u1', change: (items) => [...items, { id: 'cf01', text: 'Chủ shop thích cà phê sữa đá' }] }))
  await db.transaction((tx) => writeMemory(tx, master, { ...shared, by: 'user:u3', change: (items) => [...items, { id: 'cf02', text: 'Sếp uống cà phê sữa đá' }, { id: 'cf03', text: 'Quán cà phê sữa đá đầu ngõ' }] }))
  const r = await call('memory.forget_topic', { topic: 'cà phê sữa đá', ids: ['cf01', 'cf02', 'cf03', 'zzzz'] }, 'r-user')
  expect(r.ok).toBe(true)
  expect(r.text).toContain('Đã quên "cà phê sữa đá"')
  expect(r.text).toContain('[cf01] Chủ shop thích cà phê sữa đá')
  expect(r.text).toContain('Không tìm thấy: [zzzz]')
  // u1 là owner space nên xoá được mục người khác ghi trong sổ chung.
  expect((await read(mine)).items.some((i) => i.id === 'cf01')).toBe(false)
  expect((await read(shared)).items.map((i) => i.id)).not.toContain('cf02')
  expect((await read(mine)).forgotten.map((f) => f.topic)).toEqual(['cà phê sữa đá'])
  expect((await read(shared)).forgotten.map((f) => f.topic)).toEqual(['cà phê sữa đá'])
  const a = (await db.transaction((tx) => listChanges(tx, master, mine)))[0]!
  const b = (await db.transaction((tx) => listChanges(tx, master, shared)))[0]!
  expect(a.source).toBe('forget')
  expect(a.batchId).toBe(b.batchId)
  expect(a.ops.map((o) => o.kind).sort()).toEqual(['forget_add', 'remove'])
})

test('chặn học lại: lượt không do người thì từ chối; lượt người khởi thì ghi và tự gỡ dòng Đã quên cùng lô', async () => {
  const no = await call('memory.remember', { text: 'Chủ shop hay uống cà phê sữa đá buổi sáng' }, 'r-routine')
  expect(no).toMatchObject({ ok: false, text: '[DENIED] chủ đề này người dùng đã bảo quên; chỉ ghi lại khi chính người dùng dặn nhớ lại' })
  const noRun = await call('memory.remember', { text: 'Cà phê sữa đá ít đường' })
  expect(noRun.ok).toBe(false)
  const yes = await call('memory.remember', { text: 'Anh thích cà phê sữa đá' }, 'r-user')
  expect(yes.ok).toBe(true)
  expect(yes.text).toContain('Đã gỡ khỏi danh sách "Đã quên": cà phê sữa đá')
  const m = await read(mine)
  expect(m.forgotten).toEqual([])
  expect(m.items.some((i) => i.text === 'Anh thích cà phê sữa đá')).toBe(true)
  const last = (await db.transaction((tx) => listChanges(tx, master, mine)))[0]!
  expect(last.ops.map((o) => o.kind).sort()).toEqual(['add', 'forget_remove'])
})

test('recall_memory và khối durable bỏ mục đã hết hạn; mục còn hạn hiện "(hết DD/MM)", key và staleAfter theo ngày', async () => {
  await db.transaction((tx) => writeMemory(tx, master, { ...mine, by: 'user:u1', keepMeta: true, change: (items) => [...items,
    { id: 'old1', text: 'Sale 20/11', by: 'user:u1', at: '2026-11-01T00:00:00.000Z', exp: '2026-11-23' },
    { id: 'new1', text: 'Sale 30/11', by: 'user:u1', at: '2026-11-01T00:00:00.000Z', exp: '2026-11-30' }] }))
  const recall = await call('memory.recall_memory', { query: 'sale' }, 'r-user')
  expect(recall.text).toContain('[new1] Sale 30/11')
  expect(recall.text).not.toContain('old1')
  const d = JSON.parse((await call('memory.durable', {}, 'r-user')).text) as { text: string; key: string; staleAfter?: string }
  expect(d.text).toContain('- [new1] Sale 30/11 (hết 30/11)')
  expect(d.text).not.toContain('Sale 20/11')
  expect(d.key).toMatch(/:2026-11-24:2026-11-24$/)
  expect(d.staleAfter).toBe('2026-11-24T17:00:00.000Z')
})

test('forget_topic mặc định ca_hai: không có mục chung nào bị xoá thì KHÔNG ghi chủ đề vào sổ chung', async () => {
  await db.transaction((tx) => writeMemory(tx, master, { ...mine, by: 'user:u1', change: (items) => [...items, { id: 'tr01', text: 'Chủ shop dị ứng hải sản' }] }))
  const r = await call('memory.forget_topic', { topic: 'dị ứng hải sản', ids: ['tr01'] }, 'r-user')
  expect(r.ok).toBe(true)
  expect((await read(mine)).forgotten.map((f) => f.topic)).toContain('dị ứng hải sản')
  expect((await read(shared)).forgotten.map((f) => f.topic)).not.toContain('dị ứng hải sản')
  // chỉ định rõ scope shared thì ghi dù không xoá mục nào
  await call('memory.forget_topic', { topic: 'quy định cũ', scope: 'shared' }, 'r-user')
  expect((await read(shared)).forgotten.map((f) => f.topic)).toContain('quy định cũ')
  expect((await read(mine)).forgotten.map((f) => f.topic)).not.toContain('quy định cũ')
})

test('forget_topic ca_hai: muc rỗng thì sổ riêng luôn có dòng Đã quên, sổ chung không đổi revision, kết quả nói đúng sổ', async () => {
  const before = (await read(shared)).revision
  const r = await call('memory.forget_topic', { topic: 'chuyện chưa lưu' }, 'r-user')
  expect(r.ok).toBe(true)
  expect((await read(mine)).forgotten.map((f) => f.topic)).toContain('chuyện chưa lưu')
  expect((await read(shared)).revision).toBe(before)
  expect((await read(shared)).forgotten.map((f) => f.topic)).not.toContain('chuyện chưa lưu')
  const said = r.text.split('\n').find((l) => l.includes('Đã ghi chủ đề'))!
  expect(said).toContain('Ghi chú của Aris')
  expect(said).not.toContain('Memory chung')
  const re = await call('memory.remember', { text: 'Có chuyện chưa lưu nữa' }, 'r-routine')
  expect(re.ok).toBe(false)
})

test('forget_topic ca_hai: muc chỉ trúng sổ chung thì cả hai sổ có dòng Đã quên', async () => {
  await db.transaction((tx) => writeMemory(tx, master, { ...shared, by: 'user:u1', change: (items) => [...items, { id: 'sc01', text: 'Giá sỉ đặc biệt cho khách Lan' }] }))
  const r = await call('memory.forget_topic', { topic: 'khách Lan', ids: ['sc01'] }, 'r-user')
  expect(r.ok).toBe(true)
  expect((await read(shared)).forgotten.map((f) => f.topic)).toContain('khách Lan')
  expect((await read(mine)).forgotten.map((f) => f.topic)).toContain('khách Lan')
  const said = r.text.split('\n').find((l) => l.includes('Đã ghi chủ đề'))!
  expect(said).toContain('Ghi chú của Aris')
  expect(said).toContain('Memory chung của space')
})

test('forget_topic: thành viên không phải admin không xoá được mục của người khác trong sổ chung, kết quả kể là không đủ quyền', async () => {
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u3', orgId: 'o1', role: 'member' }).onConflictDoNothing()
  await db.insert(schema.thread).values({ id: 'th3', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u3' })
  await db.transaction((tx) => writeMemory(tx, master, { ...shared, by: 'user:u1', change: (items) => [...items, { id: 'pq01', text: 'Quy định lương thưởng của sếp' }] }))
  const r = await call('memory.forget_topic', { topic: 'lương thưởng', ids: ['pq01'] }, 'r-user', personSession('b1', 'th3'))
  expect(r.ok).toBe(true)
  expect((await read(shared)).items.map((i) => i.id)).toContain('pq01')
  expect(r.text).toContain('Không xoá (không đủ quyền): [pq01] Quy định lương thưởng của sếp')
  expect((await read(shared)).forgotten.map((f) => f.topic)).not.toContain('lương thưởng')
})

test('forget_topic trong phiên nhóm nhiều người bị từ chối; topic quá 100 ký tự thì BAD_PARAMS', async () => {
  const long = await call('memory.forget_topic', { topic: 'x'.repeat(101) }, 'r-user')
  expect(long.text).toBe('[BAD_PARAMS] topic tối đa 100 ký tự')
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u3', orgId: 'o1', role: 'member' }).onConflictDoNothing()
  const g = await call('memory.forget_topic', { topic: 'trà đá' }, 'r-user', groupSession('b1', 'th1'))
  expect(g.ok).toBe(false)
})

test('F4: dòng "Đã quên" ghi người của phiên (by=user:), nhật ký vẫn ghi bot là người thực hiện', async () => {
  await db.transaction((tx) => writeMemory(tx, master, { ...shared, by: 'user:u1', change: (items) => [...items, { id: 'bd01', text: 'Sếp thích bánh đúc' }] }))
  const r = await call('memory.forget_topic', { topic: 'bánh đúc', ids: ['bd01'] }, 'r-user')
  expect(r.ok).toBe(true)
  for (const p of [mine, shared]) {
    const f = (await read(p)).forgotten.find((x) => x.topic === 'bánh đúc')!
    expect(f.by).toBe('user:u1')
    expect(f.at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect((await db.transaction((tx) => listChanges(tx, master, p)))[0]!.actor).toBe('bot:b1')
  }
})

test('F5: khối durable có một dòng chỉ dẫn "Đã quên" tách khỏi phần kiến thức; chỉ có Đã quên thì không rỗng; key đổi khi có dòng này', () => {
  const none = { revision: 0, items: [], forgotten: [] }
  const bot = { revision: 3, items: [{ id: 'a1', text: 'Thích trà' }], forgotten: [{ id: 'q1', topic: 'cà phê sữa đá' }] }
  const shared2 = { revision: 2, items: [], forgotten: [{ id: 'q2', topic: 'lịch họp' }, { id: 'q3', topic: 'cà phê sữa đá' }] }
  const r = renderDurable({ botName: 'Bé Na', bot, shared: shared2, openWork: [] })
  const parts = r.text.split('\n\n')
  const line = 'Người dùng đã bảo quên: “cà phê sữa đá”, “lịch họp”; chỉ ghi lại khi chính họ dặn nhớ lại.'
  expect(parts).toContain(line)
  expect(parts.find((x) => x.includes('Thích trà'))).not.toContain('bảo quên')
  expect(r.text.indexOf(line)).toBeGreaterThan(r.text.indexOf('Thích trà'))
  expect(r.text.trimEnd().endsWith(`${line}\n\n</durable_memory>`)).toBe(true)
  expect(r.key).toBe(`f:${renderDurable({ botName: 'Bé Na', bot: { ...bot, forgotten: [] }, shared: { ...shared2, forgotten: [] }, openWork: [] }).key}`)
  const only = renderDurable({ botName: 'Bé Na', bot: none, shared: { revision: 1, items: [], forgotten: [{ id: 'q9', topic: 'trà sữa' }] }, openWork: [] })
  expect(only.empty).toBe(false)
  expect(only.text).not.toContain('chưa có gì')
  expect(only.text).toContain('“trà sữa”')
  expect(renderDurable({ botName: 'Bé Na', bot: none, shared: none, openWork: [] }).text).not.toContain('bảo quên')
})
