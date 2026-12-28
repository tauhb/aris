import { eq } from 'drizzle-orm'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  createDb, listOpenWork, MEMORY_LIMITS, MemoryError, newWrappedSpaceKey, parseItems, readMemory, renderItems, runMigrations, schema,
  setOpenWorkState, upsertOpenWork, withTenant, writeMemory, listRevisions, restoreRevision, deleteOpenWork, moveBotMemoryToShared, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }, { id: 'o2', name: 'O2', slug: 'o2' }])
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' }, { id: 's2', orgId: 'o2', name: 'Khác', ownerId: 'u2' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's2', userId: 'u2', orgId: 'o2', role: 'owner' }])
  await sys.insert(schema.spaceKey).values([{ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') }, { spaceId: 's2', orgId: 'o2', wrappedKey: newWrappedSpaceKey(master, 's2') }])
  await sys.insert(schema.bot).values([
    { id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' },
    { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bé Na' },
    { id: 'b9', orgId: 'o2', spaceId: 's2', ownerId: 'u2', name: 'Ngoài' },
  ])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

const add = (text: string, id = Math.random().toString(36).slice(2, 6)) => (items: { id: string; text: string }[]) => [...items, { id, text }]

test('parseItems và renderItems khứ hồi đúng, bỏ dòng không phải mục', () => {
  const items = [{ id: 'm3k9', text: 'Anh Tầu thích báo cáo dạng bảng' }, { id: 'a1b2', text: 'Gửi trước 8h' }]
  const md = renderItems(items)
  expect(md).toBe('- [m3k9] Anh Tầu thích báo cáo dạng bảng\n- [a1b2] Gửi trước 8h\n')
  expect(parseItems(md)).toEqual(items)
  expect(parseItems(`# Tiêu đề\n\n${md}rác\n`)).toEqual(items)
  expect(renderItems([])).toBe('')
})

test('writeMemory tăng revision, mã hoá thân, đọc lại đúng; baseRevision lệch thì CONFLICT kèm bản mới', async () => {
  const p = { spaceId: 's1', scope: 'bot' as const, botId: 'b1', userId: 'u1' }
  expect(await withTenant(app, u1, (tx) => readMemory(tx, master, p))).toEqual({ revision: 0, items: [], forgotten: [] })
  const r1 = await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...p, by: 'bot:b1', change: add('Thích báo cáo dạng bảng', 'aaaa') }))
  expect(r1.revision).toBe(1)
  const r2 = await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...p, by: 'user:u1', baseRevision: 1, change: add('Gửi trước 8h', 'bbbb') }))
  expect(r2.revision).toBe(2)
  const [row] = await sys.select().from(schema.memoryDocument).where(eq(schema.memoryDocument.botId, 'b1'))
  expect(row!.body).not.toContain('báo cáo')
  expect(row!.updatedBy).toBe('user:u1')
  expect((await withTenant(app, u1, (tx) => readMemory(tx, master, p))).items.map((i) => i.id)).toEqual(['aaaa', 'bbbb'])
  const err = await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...p, by: 'user:u1', baseRevision: 1, change: (i) => i })).catch((e) => e)
  expect(err).toBeInstanceOf(MemoryError)
  expect(err.code).toBe('CONFLICT')
  expect(err.latest).toMatchObject({ revision: 2 })
})

test('quá 16 KiB hoặc mục quá 500 ký tự thì báo lỗi, không ghi', async () => {
  const p = { spaceId: 's1', scope: 'bot' as const, botId: 'b2', userId: 'u1', by: 'bot:b2' }
  const long = await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...p, change: add('x'.repeat(MEMORY_LIMITS.item + 1)) })).catch((e) => e)
  expect(long.code).toBe('INVALID')
  const many = Array.from({ length: 40 }, (_, i) => ({ id: `k${String(i).padStart(3, '0')}`, text: 'y'.repeat(450) }))
  const big = await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...p, change: () => many })).catch((e) => e)
  expect(big.code).toBe('TOO_LARGE')
  expect(await withTenant(app, u1, (tx) => readMemory(tx, master, { spaceId: 's1', scope: 'bot', botId: 'b2', userId: 'u1' }))).toEqual({ revision: 0, items: [], forgotten: [] })
})

test('chỉ giữ 20 revision gần nhất', async () => {
  const p = { spaceId: 's1', scope: 'shared' as const, by: 'user:u1' }
  for (let i = 0; i < 25; i++) await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...p, change: add(`mục ${i}`) }))
  const [doc] = await sys.select().from(schema.memoryDocument).where(eq(schema.memoryDocument.scope, 'shared'))
  const revs = await sys.select().from(schema.memoryRevision).where(eq(schema.memoryRevision.documentId, doc!.id))
  expect(revs.map((r) => r.revision).sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 6))
  expect(revs.every((r) => !r.body.includes('mục'))).toBe(true)
})

test('shared và bot không lẫn nhau; bot của space khác bị từ chối', async () => {
  const shared = await withTenant(app, u1, (tx) => readMemory(tx, master, { spaceId: 's1', scope: 'shared' }))
  const bot = await withTenant(app, u1, (tx) => readMemory(tx, master, { spaceId: 's1', scope: 'bot', botId: 'b1', userId: 'u1' }))
  expect(shared.items.some((i) => i.text === 'Gửi trước 8h')).toBe(false)
  expect(bot.items.some((i) => i.text.startsWith('mục'))).toBe(false)
  await expect(sys.transaction((tx) => writeMemory(tx, master, { spaceId: 's1', scope: 'bot', botId: 'b9', userId: 'u1', by: 'bot:b9', change: add('x') }))).rejects.toThrow()
})

test('RLS: space khác không đọc được memory, revision và open work', async () => {
  await withTenant(app, u1, (tx) => upsertOpenWork(tx, master, { spaceId: 's1', botId: 'b1', userId: 'u1', title: 'Soạn báo cáo' }))
  for (const tbl of [schema.memoryDocument, schema.memoryRevision, schema.openWork]) {
    expect((await withTenant(app, u1, (tx) => tx.select().from(tbl))).length).toBeGreaterThan(0)
    expect(await withTenant(app, { userId: 'u2', orgId: 'o2' }, (tx) => tx.select().from(tbl))).toEqual([])
    expect(await withTenant(app, { userId: 'u2', orgId: 'o1' }, (tx) => tx.select().from(tbl))).toEqual([])
  }
  expect(await withTenant(app, { userId: 'u2', orgId: 'o2' }, (tx) => readMemory(tx, master, { spaceId: 's1', scope: 'bot', botId: 'b1', userId: 'u1' }))).toEqual({ revision: 0, items: [], forgotten: [] })
})

test('open work: thêm, sửa, đóng; mã hoá; bot khác không sửa được; tối đa 50 việc mở', async () => {
  const { id } = await withTenant(app, u1, (tx) => upsertOpenWork(tx, master, { spaceId: 's1', botId: 'b2', userId: 'u1', title: 'Gọi khách An Phát', note: 'hỏi công nợ' }))
  const [row] = await sys.select().from(schema.openWork).where(eq(schema.openWork.id, id))
  expect(row!.title).not.toContain('An Phát')
  await withTenant(app, u1, (tx) => upsertOpenWork(tx, master, { spaceId: 's1', botId: 'b2', userId: 'u1', id, note: 'đã gọi lần 1' }))
  let list = await withTenant(app, u1, (tx) => listOpenWork(tx, master, { spaceId: 's1', botId: 'b2', userId: 'u1' }))
  expect(list).toMatchObject([{ id, title: 'Gọi khách An Phát', note: 'đã gọi lần 1', state: 'open', doneAt: null }])
  await expect(withTenant(app, u1, (tx) => upsertOpenWork(tx, master, { spaceId: 's1', botId: 'b1', userId: 'u1', id, title: 'cướp' }))).rejects.toThrow()
  await withTenant(app, u1, (tx) => setOpenWorkState(tx, { spaceId: 's1', botId: 'b2', userId: 'u1', id, state: 'done' }))
  list = await withTenant(app, u1, (tx) => listOpenWork(tx, master, { spaceId: 's1', botId: 'b2', userId: 'u1' }))
  expect(list[0]!.state).toBe('done')
  expect(list[0]!.doneAt).toBeInstanceOf(Date)
  await withTenant(app, u1, async (tx) => { for (let i = 0; i < MEMORY_LIMITS.openWork; i++) await upsertOpenWork(tx, master, { spaceId: 's1', botId: 'b2', userId: 'u1', title: `việc ${i}` }) })
  const full = await withTenant(app, u1, (tx) => upsertOpenWork(tx, master, { spaceId: 's1', botId: 'b2', userId: 'u1', title: 'quá' })).catch((e) => e)
  expect(full.code).toBe('TOO_LARGE')
})

test('nhiều lần ghi đầu tiên cùng lúc không vướng unique index: tự đọc lại và ghi tiếp', async () => {
  await sys.insert(schema.bot).values({ id: 'b3', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Ba' })
  const p = { spaceId: 's1', scope: 'bot' as const, botId: 'b3', userId: 'u1', by: 'bot:b3' }
  const ids = ['c001', 'c002', 'c003', 'c004', 'c005']
  const rs = await Promise.all(ids.map((id) => withTenant(app, u1, (tx) => writeMemory(tx, master, { ...p, change: add(`mục ${id}`, id) }))))
  expect(rs.map((r) => r.revision).sort()).toEqual([1, 2, 3, 4, 5])
  const doc = await withTenant(app, u1, (tx) => readMemory(tx, master, { spaceId: 's1', scope: 'bot', botId: 'b3', userId: 'u1' }))
  expect(doc.items.map((i) => i.id).sort()).toEqual(ids)
})

test('mỗi mục lưu ai ghi và lúc nào trong comment cuối dòng; mục không đổi giữ nguyên người ghi', async () => {
  const md = '- [aaaa] Báo cáo dạng bảng <!-- by=bot:b1 at=2026-10-28T01:00:00.000Z -->\n- [bbbb] Không có meta\n'
  expect(parseItems(md)).toEqual([{ id: 'aaaa', text: 'Báo cáo dạng bảng', by: 'bot:b1', at: '2026-10-28T01:00:00.000Z' }, { id: 'bbbb', text: 'Không có meta' }])
  expect(renderItems(parseItems(md))).toBe(md)
  expect(renderItems(parseItems(md), { meta: false })).toBe('- [aaaa] Báo cáo dạng bảng\n- [bbbb] Không có meta\n')

  await sys.insert(schema.bot).values({ id: 'b4', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bốn' })
  const p = { spaceId: 's1', scope: 'bot' as const, botId: 'b4', userId: 'u1' }
  await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...p, by: 'bot:b4', change: add('Gửi trước 8h', 'g8h0') }))
  const r = await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...p, by: 'user:u1', change: (items) => [...items, { id: 'kcs0', text: 'Chốt sổ ngày 25' }] }))
  expect(r.items).toMatchObject([{ id: 'g8h0', by: 'bot:b4' }, { id: 'kcs0', by: 'user:u1' }])
  expect(Date.parse(r.items[1]!.at!)).toBeGreaterThan(Date.now() - 60_000)
  const edited = await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...p, by: 'user:u1', change: (items) => items.map((i) => (i.id === 'g8h0' ? { id: i.id, text: 'Gửi trước 7h' } : i)) }))
  expect(edited.items[0]).toMatchObject({ id: 'g8h0', text: 'Gửi trước 7h', by: 'user:u1' })
  const bad = await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...p, by: 'user:u1', change: add('x <!-- by=bot:b1 at=1 -->') })).catch((e) => e)
  expect(bad.code).toBe('INVALID')
})

test('listRevisions và restoreRevision: khôi phục bản cũ thành revision mới, giữ người ghi cũ', async () => {
  await sys.insert(schema.bot).values({ id: 'b5', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Năm' })
  const p = { spaceId: 's1', scope: 'bot' as const, botId: 'b5', userId: 'u1' }
  await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...p, by: 'bot:b5', change: add('một', 'mot0') }))
  await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...p, by: 'user:u1', change: () => [{ id: 'hai0', text: 'hai' }] }))
  const revs = await withTenant(app, u1, (tx) => listRevisions(tx, master, p))
  expect(revs.map((r) => [r.revision, r.by, r.count])).toEqual([[2, 'user:u1', 1], [1, 'bot:b5', 1]])
  const err = await withTenant(app, u1, (tx) => restoreRevision(tx, master, { ...p, by: 'user:u1', revision: 1, baseRevision: 1 })).catch((e) => e)
  expect(err.code).toBe('CONFLICT')
  const r = await withTenant(app, u1, (tx) => restoreRevision(tx, master, { ...p, by: 'user:u1', revision: 1, baseRevision: 2 }))
  expect(r.revision).toBe(3)
  expect(r.items).toMatchObject([{ id: 'mot0', text: 'một', by: 'bot:b5' }])
  const gone = await withTenant(app, u1, (tx) => restoreRevision(tx, master, { ...p, by: 'user:u1', revision: 99 })).catch((e) => e)
  expect(gone.code).toBe('NOT_FOUND')
})

test('deleteOpenWork xoá đúng việc của bot; moveBotMemoryToShared chuyển mục sang shared và xoá ghi chú của bot', async () => {
  const { id } = await withTenant(app, u1, (tx) => upsertOpenWork(tx, master, { spaceId: 's1', botId: 'b1', userId: 'u1', title: 'Xoá tôi' }))
  await expect(withTenant(app, u1, (tx) => deleteOpenWork(tx, { spaceId: 's1', botId: 'b2', userId: 'u1', id }))).rejects.toThrow()
  await withTenant(app, u1, (tx) => deleteOpenWork(tx, { spaceId: 's1', botId: 'b1', userId: 'u1', id }))
  expect((await withTenant(app, u1, (tx) => listOpenWork(tx, master, { spaceId: 's1', botId: 'b1', userId: 'u1' }))).some((w) => w.id === id)).toBe(false)

  await sys.insert(schema.bot).values({ id: 'b6', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Sáu' })
  const p = { spaceId: 's1', scope: 'bot' as const, botId: 'b6', userId: 'u1' }
  await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...p, by: 'bot:b6', change: () => [{ id: 'kho0', text: 'Kho chính ở Bình Dương' }] }))
  const before = await withTenant(app, u1, (tx) => readMemory(tx, master, { spaceId: 's1', scope: 'shared' }))
  const moved = await withTenant(app, u1, (tx) => moveBotMemoryToShared(tx, master, { spaceId: 's1', botId: 'b6', userId: 'u1', by: 'user:u1' }))
  expect(moved.moved).toBe(1)
  const shared = await withTenant(app, u1, (tx) => readMemory(tx, master, { spaceId: 's1', scope: 'shared' }))
  expect(shared.revision).toBe(before.revision + 1)
  expect(shared.items.at(-1)).toMatchObject({ text: 'Kho chính ở Bình Dương', by: 'bot:b6' })
  expect(await withTenant(app, u1, (tx) => readMemory(tx, master, p))).toEqual({ revision: 0, items: [], forgotten: [] })
})

test('ghi chú bot tách theo người; thiếu userId thì báo lỗi; chuyển vào memory chung chỉ của người đó', async () => {
  const mine = (userId: string) => ({ spaceId: 's1', scope: 'bot' as const, botId: 'b2', userId })
  await sys.transaction((tx) => writeMemory(tx, master, { ...mine('u1'), by: 'user:u1', change: () => [{ id: 'aa01', text: 'Chủ: chốt sổ ngày 25' }] }))
  await sys.transaction((tx) => writeMemory(tx, master, { ...mine('u2'), by: 'user:u2', change: () => [{ id: 'bb01', text: 'Lan: gửi báo cáo thứ Hai' }] }))
  expect((await sys.transaction((tx) => readMemory(tx, master, mine('u1')))).items.map((i) => i.text)).toEqual(['Chủ: chốt sổ ngày 25'])
  expect((await sys.transaction((tx) => readMemory(tx, master, mine('u2')))).items.map((i) => i.text)).toEqual(['Lan: gửi báo cáo thứ Hai'])
  await expect(sys.transaction((tx) => readMemory(tx, master, { spaceId: 's1', scope: 'bot', botId: 'b2' }))).rejects.toMatchObject({ code: 'INVALID' })
  await sys.transaction((tx) => moveBotMemoryToShared(tx, master, { spaceId: 's1', botId: 'b2', userId: 'u2', by: 'user:u2' }))
  const shared = await sys.transaction((tx) => readMemory(tx, master, { spaceId: 's1', scope: 'shared' }))
  expect(shared.items.map((i) => i.text)).toContain('Lan: gửi báo cáo thứ Hai')
  expect(shared.items.map((i) => i.text)).not.toContain('Chủ: chốt sổ ngày 25')
  expect((await sys.transaction((tx) => readMemory(tx, master, mine('u1')))).items).toHaveLength(1)
})

test('GĐ 4: việc đang mở chỉ người của nó thấy, sửa, đóng, xoá; việc cũ không gắn người thì cả hai thấy (tiêu chí 11)', async () => {
  await sys.insert(schema.user).values([{ id: 'ua', name: 'A', email: 'ua@x.vn' }, { id: 'ub', name: 'B', email: 'ub@x.vn' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'ua', orgId: 'o1', role: 'member' }, { spaceId: 's1', userId: 'ub', orgId: 'o1', role: 'member' }])
  await sys.insert(schema.bot).values({ id: 'bp', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Hẹn' })
  const ua = { userId: 'ua', orgId: 'o1' }, ub = { userId: 'ub', orgId: 'o1' }
  const at = (userId: string) => ({ spaceId: 's1', botId: 'bp', userId })
  const { id } = await withTenant(app, ua, (tx) => upsertOpenWork(tx, master, { ...at('ua'), title: 'Việc của A' }))
  await sys.insert(schema.openWork).values({ id: 'cu', orgId: 'o1', spaceId: 's1', botId: 'bp', title: (await sys.select().from(schema.openWork).where(eq(schema.openWork.id, id)))[0]!.title })
  const idsOf = async (who: typeof ua) => (await withTenant(app, who, (tx) => tx.select().from(schema.openWork).where(eq(schema.openWork.botId, 'bp')))).map((r) => r.id).sort()
  expect(await idsOf(ua)).toEqual([id, 'cu'].sort())
  // RLS: đọc thẳng bằng aris_app của B cũng không thấy việc của A.
  expect(await idsOf(ub)).toEqual(['cu'])
  // Lớp hàm: quyền hệ thống (không RLS) vẫn lọc theo người.
  for (const call of [
    () => sys.transaction((tx) => upsertOpenWork(tx, master, { ...at('ub'), id, title: 'cướp' })),
    () => sys.transaction((tx) => setOpenWorkState(tx, { ...at('ub'), id, state: 'done' })),
    () => sys.transaction((tx) => deleteOpenWork(tx, { ...at('ub'), id })),
  ]) await expect(call()).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect((await sys.select().from(schema.openWork).where(eq(schema.openWork.id, id)))[0]).toMatchObject({ state: 'open', userId: 'ua' })
  await withTenant(app, ub, (tx) => setOpenWorkState(tx, { ...at('ub'), id: 'cu', state: 'done' }))
})

test('GĐ 4: trần 50 việc tính theo cặp bot và người; trần 10 lời hứa giữ được khi ghi song song', async () => {
  await sys.insert(schema.bot).values({ id: 'bq', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Trần' })
  const ua = { userId: 'ua', orgId: 'o1' }, ub = { userId: 'ub', orgId: 'o1' }
  const at = (userId: string) => ({ spaceId: 's1', botId: 'bq', userId })
  const due = new Date(Date.now() + 86_400_000)
  await withTenant(app, ua, async (tx) => { for (let i = 0; i < 9; i++) await upsertOpenWork(tx, master, { ...at('ua'), title: `hứa ${i}`, due }) })
  const two = await Promise.allSettled([1, 2].map((i) => withTenant(app, ua, (tx) => upsertOpenWork(tx, master, { ...at('ua'), title: `song song ${i}`, due }))))
  expect(two.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
  expect((two.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ code: 'TOO_LARGE' })
  await withTenant(app, ua, async (tx) => { for (let i = 0; i < MEMORY_LIMITS.openWork - 10; i++) await upsertOpenWork(tx, master, { ...at('ua'), title: `việc ${i}` }) })
  await expect(withTenant(app, ua, (tx) => upsertOpenWork(tx, master, { ...at('ua'), title: 'quá' }))).rejects.toMatchObject({ code: 'TOO_LARGE' })
  await withTenant(app, ub, (tx) => upsertOpenWork(tx, master, { ...at('ub'), title: 'B vẫn thêm được', due }))
  // Gắn hạn cho việc đang có cũng bị tính trần; đổi hạn của lời hứa sẵn có thì không.
  const list = await withTenant(app, ua, (tx) => listOpenWork(tx, master, at('ua')))
  const plainOne = list.find((w) => w.dueAt === null)!, promised = list.find((w) => w.dueAt !== null)!
  await expect(withTenant(app, ua, (tx) => upsertOpenWork(tx, master, { ...at('ua'), id: plainOne.id, due }))).rejects.toMatchObject({ code: 'TOO_LARGE' })
  await withTenant(app, ua, (tx) => upsertOpenWork(tx, master, { ...at('ua'), id: promised.id, due: new Date(due.getTime() + 3600_000) }))
})

test('GĐ 4: mở lại việc có hạn cũng qua trần 10 lời hứa', async () => {
  await sys.insert(schema.bot).values({ id: 'bt', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Mở lại' })
  const at = { spaceId: 's1', botId: 'bt', userId: 'u1' }
  const due = new Date(Date.now() + 86_400_000)
  const add = (title: string, d?: Date) => withTenant(app, u1, (tx) => upsertOpenWork(tx, master, { ...at, title, due: d }))
  const to = (id: string, state: 'open' | 'done') => withTenant(app, u1, (tx) => setOpenWorkState(tx, { ...at, id, state }))
  const old = await add('cũ', due), plain = await add('không hạn')
  await to(old.id, 'done'); await to(plain.id, 'done')
  for (let i = 0; i < 10; i++) await add(`hứa ${i}`, due)
  await expect(to(old.id, 'open')).rejects.toMatchObject({ code: 'TOO_LARGE' })
  await to(plain.id, 'open')
})

test('GĐ 4: hạn đặt nguồn promise và xoá dấu đã đánh thức; bỏ hạn thì về manual', async () => {
  await sys.insert(schema.bot).values({ id: 'br', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Hạn' })
  const at = { spaceId: 's1', botId: 'br', userId: 'u1' }
  const due = new Date(Date.now() + 86_400_000)
  const { id } = await withTenant(app, u1, (tx) => upsertOpenWork(tx, master, { ...at, title: 'hứa', due }))
  const row = async () => (await sys.select().from(schema.openWork).where(eq(schema.openWork.id, id)))[0]!
  expect(await row()).toMatchObject({ source: 'promise', dueAt: due })
  await sys.update(schema.openWork).set({ checkRunId: 'x', notifiedAt: new Date() }).where(eq(schema.openWork.id, id))
  await withTenant(app, u1, (tx) => upsertOpenWork(tx, master, { ...at, id, note: 'ghi thêm' }))
  expect(await row()).toMatchObject({ checkRunId: 'x', dueAt: due })
  await withTenant(app, u1, (tx) => upsertOpenWork(tx, master, { ...at, id, due: null }))
  expect(await row()).toMatchObject({ source: 'manual', dueAt: null, checkRunId: null, notifiedAt: null })
})
