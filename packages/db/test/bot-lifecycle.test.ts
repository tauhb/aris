import { randomBytes } from 'node:crypto'
import { and, eq, isNull } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { archiveBot, copyNameOf, createDb, duplicateBot, exportBot, createGroup, createRoutine, freeBotName, listRoutines, routineCopyable, freeSkillName, lockBotNames, newWrappedSpaceKey, purgeBot, putFile, restoreBot, runMigrations, sameNameOf, schema, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
const u1 = { userId: 'u1', orgId: 'o1' }
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const a = createDb(t.ownerUrl), b = createDb(t.appUrl)
  sys = a.db; app = b.db; ends.push(() => a.pool.end(), () => b.pool.end())
  await sys.insert(schema.user).values({ id: 'u1', name: 'u1', email: 'u1@x.vn' })
  await sys.insert(schema.organization).values({ id: 'o1', name: 'o1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Kế toán', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
})
afterAll(async () => { for (const e of ends) await e(); await t.drop() })

async function seedBot(id: string, name = id, extra: Partial<typeof schema.bot.$inferInsert> = {}) {
  await sys.insert(schema.bot).values({ id, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name, ...extra })
  await sys.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId: id })
}
const daily = (botId: string) => sys.transaction((tx) => createRoutine(tx, master, { spaceId: 's1', botId, name: 'Tin sáng', instruction: 'Tóm tắt tin', trigger: { kind: 'schedule', every: 'day', at: '07:00' }, createdBy: 'user:u1', timezone: 'Asia/Ho_Chi_Minh' }))

test('tên: bản sao và trùng tên thêm số, cắt cho vừa 60 ký tự', async () => {
  await seedBot('n1', 'Bin'); await seedBot('n2', 'Bin (bản sao)')
  await sys.transaction(async (tx) => {
    await lockBotNames(tx, 's1')
    expect(await freeBotName(tx, 's1', copyNameOf('Bin'))).toBe('Bin (bản sao 2)')
    expect(await freeBotName(tx, 's1', sameNameOf('Bin'))).toBe('Bin (2)')
    expect(await freeBotName(tx, 's1', sameNameOf('Hà'))).toBe('Hà')
  })
  expect(copyNameOf('x'.repeat(60))(1)).toHaveLength(60)
})

test('tên: nhân bản một bản sao bỏ hậu tố cũ, không lặp "(bản sao) (bản sao)"', async () => {
  await seedBot('c1', 'Bin'); await seedBot('c2', 'Bin (bản sao)'); await seedBot('c3', 'Bin (bản sao 2)'); await seedBot('c4', 'Bin (bản sao 3)')
  await sys.transaction(async (tx) => {
    await lockBotNames(tx, 's1')
    expect(await freeBotName(tx, 's1', copyNameOf('Bin (bản sao)'))).toBe('Bin (bản sao 4)')
    expect(await freeBotName(tx, 's1', copyNameOf('Bin (bản sao 2)'))).toBe('Bin (bản sao 4)')
    expect(await freeBotName(tx, 's1', copyNameOf('Bin (bản sao 3)'))).toBe('Bin (bản sao 4)')
    expect(await freeBotName(tx, 's1', copyNameOf('Bin'))).toBe('Bin (bản sao 4)')
  })
  expect(copyNameOf('Bin')(1)).toBe('Bin (bản sao)')
  expect(copyNameOf('Bin (bản sao)')(1)).toBe('Bin (bản sao 2)')
  expect(copyNameOf('Bin (bản sao 2)')(1)).toBe('Bin (bản sao 3)')
  expect(copyNameOf('x'.repeat(60) + ' (bản sao)')(1)).toHaveLength(60)
})

test('tên: tên chỉ là "(bản sao)" giữ nguyên làm base; hậu tố dạng NFD vẫn được bóc', () => {
  expect(copyNameOf('(bản sao)')(1)).toBe('(bản sao) (bản sao)')
  expect(copyNameOf('(bản sao 2)')(2)).toBe('(bản sao 2) (bản sao 2)')
  expect(copyNameOf('Bin (bản sao)'.normalize('NFD'))(1)).toBe('Bin (bản sao 2)')
})

test('lưu trữ: lịch tạm dừng nhưng không lưu trữ; khôi phục giữ lịch tạm dừng', async () => {
  await seedBot('a1', 'Lan')
  const r = await daily('a1')
  expect(await sys.transaction((tx) => archiveBot(tx, 'a1'))).toBe(true)
  expect(await sys.transaction((tx) => archiveBot(tx, 'a1'))).toBe(false)
  const [row] = await sys.select().from(schema.routine).where(eq(schema.routine.id, r.id))
  expect(row).toMatchObject({ enabled: false, nextRunAt: null, archivedAt: null })
  expect(await sys.transaction((tx) => restoreBot(tx, 'a1'))).toEqual({ name: 'Lan' })
  const [b] = await sys.select().from(schema.bot).where(eq(schema.bot.id, 'a1'))
  expect(b?.archivedAt).toBeNull()
  expect((await sys.select().from(schema.routine).where(eq(schema.routine.id, r.id)))[0]).toMatchObject({ enabled: false, nextRunAt: null })
})

test('khôi phục khi tên đã có bot khác dùng thì thêm số', async () => {
  await seedBot('r1', 'Mai')
  await sys.transaction((tx) => archiveBot(tx, 'r1'))
  await seedBot('r2', 'Mai')
  expect(await sys.transaction((tx) => restoreBot(tx, 'r1'))).toEqual({ name: 'Mai (2)' })
})

test('xoá hẳn: rời nhóm, bot chính chuyển, lịch lưu trữ, chat riêng và tệp mất, con thành bot thường, RLS ẩn bot', async () => {
  await seedBot('d1', 'Tín'); await seedBot('d2', 'Hà'); await seedBot('kid', 'Con', { createdByBotId: 'd1' })
  const g = await sys.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's1', name: 'Sổ', createdBy: 'u1', botIds: ['d1', 'd2'] }))
  await daily('d1')
  await sys.transaction((tx) => putFile(tx, master, { botId: 'd1', name: 'a.txt', mime: 'text/plain', data: Buffer.from('x'), createdBy: 'u1' }))
  const out = await sys.transaction((tx) => purgeBot(tx, 'd1'))
  expect(out.groupThreads).toEqual([g.threadId])
  const [m] = await sys.select().from(schema.groupMember).where(and(eq(schema.groupMember.groupId, g.groupId), eq(schema.groupMember.botId, 'd1')))
  expect(m?.removedAt).not.toBeNull()
  expect((await sys.select().from(schema.botGroup).where(eq(schema.botGroup.id, g.groupId)))[0]?.mainBotId).toBe('d2')
  expect(await sys.select().from(schema.routine).where(and(eq(schema.routine.botId, 'd1'), isNull(schema.routine.archivedAt)))).toEqual([])
  expect(await sys.select().from(schema.thread).where(eq(schema.thread.botId, 'd1'))).toEqual([])
  expect(await sys.select().from(schema.file).where(eq(schema.file.botId, 'd1'))).toEqual([])
  expect((await sys.select().from(schema.bot).where(eq(schema.bot.id, 'kid')))[0]?.createdByBotId).toBeNull()
  const [d] = await sys.select().from(schema.bot).where(eq(schema.bot.id, 'd1'))
  expect(d?.deletedAt).not.toBeNull(); expect(d?.archivedAt).not.toBeNull()
  // Qua RLS: bot đã xoá không còn, bot khác vẫn thấy.
  const seen = await withTenant(app, u1, (tx) => tx.select({ id: schema.bot.id }).from(schema.bot))
  expect(seen.map((x) => x.id)).not.toContain('d1')
  expect(seen.map((x) => x.id)).toContain('d2')
  expect(await sys.transaction((tx) => restoreBot(tx, 'd1'))).toBeNull()
})

test('xoá hẳn: luật duyệt và gắn skill của bot bị xoá; luật cả space, skill và bí mật gắn bot vẫn còn', async () => {
  await seedBot('q1', 'Phú'); await seedBot('q2', 'Quý')
  const [sk] = await sys.insert(schema.skill).values({ orgId: 'o1', spaceId: 's1', ownerUserId: 'u1', name: 'xoa-han-skill', body: 'x', source: 'manual' }).returning()
  await sys.insert(schema.skillBot).values([{ skillId: sk!.id, botId: 'q1', orgId: 'o1' }, { skillId: sk!.id, botId: 'q2', orgId: 'o1' }])
  const rule = (botId: string | null) => ({ orgId: 'o1', spaceId: 's1', botId, effect: 'allow', tool: 'bash', createdBy: 'u1' })
  await sys.insert(schema.approvalRule).values([rule('q1'), rule('q2'), rule(null)])
  await sys.insert(schema.secret).values({ orgId: 'o1', spaceId: 's1', name: 'q1/khoa', value: 'x', botId: 'q1', createdBy: 'u1' })
  await sys.transaction((tx) => purgeBot(tx, 'q1'))
  expect((await sys.select().from(schema.skillBot).where(eq(schema.skillBot.skillId, sk!.id))).map((r) => r.botId)).toEqual(['q2'])
  const rules = await sys.select().from(schema.approvalRule).where(eq(schema.approvalRule.spaceId, 's1'))
  expect(rules.map((r) => r.botId).sort()).toEqual([null, 'q2'].sort())
  expect(await sys.select().from(schema.skill).where(eq(schema.skill.id, sk!.id))).toHaveLength(1)
  expect(await sys.select().from(schema.secret).where(eq(schema.secret.name, 'q1/khoa'))).toHaveLength(1)
})

test('xoá hẳn lần hai, bot không có: không làm gì, deleted_at giữ nguyên', async () => {
  await seedBot('x1', 'Hai')
  await sys.transaction((tx) => purgeBot(tx, 'x1'))
  const [first] = await sys.select().from(schema.bot).where(eq(schema.bot.id, 'x1'))
  expect(await sys.transaction((tx) => purgeBot(tx, 'x1'))).toEqual({ groupThreads: [] })
  const [again] = await sys.select().from(schema.bot).where(eq(schema.bot.id, 'x1'))
  expect(again?.deletedAt).toEqual(first?.deletedAt)
  expect(again?.archivedAt).toEqual(first?.archivedAt)
  expect(await sys.transaction((tx) => purgeBot(tx, 'khong-co'))).toEqual({ groupThreads: [] })
})

test('RLS: aris_app vẫn sửa được bot chưa xoá (WITH CHECK không đổi)', async () => {
  await seedBot('w1', 'Ghi')
  await withTenant(app, u1, (tx) => tx.update(schema.bot).set({ description: 'mới' }).where(eq(schema.bot.id, 'w1')))
  expect((await sys.select().from(schema.bot).where(eq(schema.bot.id, 'w1')))[0]?.description).toBe('mới')
})

test('nhân bản: lịch một lần đã qua giờ bị bỏ, bản sao vẫn tạo, lịch còn lại tạm dừng', async () => {
  await seedBot('p1', 'Nhắc')
  await daily('p1')
  const once = await sys.transaction((tx) => createRoutine(tx, master, { spaceId: 's1', botId: 'p1', name: 'Một lần', instruction: 'Nhắc', trigger: { kind: 'once', at: new Date(Date.now() + 3600_000).toISOString() }, createdBy: 'user:u1', timezone: 'Asia/Ho_Chi_Minh' }))
  await sys.update(schema.routine).set({ trigger: { kind: 'once', at: new Date(Date.now() - 3600_000).toISOString() } }).where(eq(schema.routine.id, once.id))
  const routines = await withTenant(app, u1, (tx) => listRoutines(tx, master, { spaceId: 's1', botId: 'p1' }))
  expect(routines.filter((r) => routineCopyable(r.trigger)).map((r) => r.name)).toEqual(['Tin sáng'])
  const { bot: copy, skippedRoutines } = await withTenant(app, u1, (tx) => duplicateBot(tx, master, { botId: 'p1', ownerId: 'u1', withMemory: false }))
  expect(copy.name).toBe('Nhắc (bản sao)')
  expect(skippedRoutines).toBe(1)
  const rs = await sys.select().from(schema.routine).where(eq(schema.routine.botId, copy.id))
  expect(rs.map((r) => r.name)).toEqual(['Tin sáng'])
  expect(rs[0]).toMatchObject({ enabled: false, nextRunAt: null })
})

test('tên skill khi nhập: không trùng giữ nguyên, trùng thì -imported, rồi -imported-2, tên dài cắt cho vừa 64', async () => {
  const add = (name: string) => sys.insert(schema.skill).values({ orgId: 'o1', spaceId: 's1', ownerUserId: 'u1', name, body: 'x', source: 'manual' })
  await add('doi-soat')
  await sys.transaction(async (tx) => {
    expect(await freeSkillName(tx, 'u1', 'bao-cao')).toBe('bao-cao')
    expect(await freeSkillName(tx, 'u1', 'doi-soat')).toBe('doi-soat-imported')
  })
  await add('doi-soat-imported')
  expect(await sys.transaction((tx) => freeSkillName(tx, 'u1', 'doi-soat'))).toBe('doi-soat-imported-2')
  const long = `${'a'.repeat(30)}-${'b'.repeat(33)}`
  await add(long)
  const n = await sys.transaction((tx) => freeSkillName(tx, 'u1', long))
  expect(n).toHaveLength(64)
  expect(n).toBe(`${'a'.repeat(30)}-${'b'.repeat(24)}-imported`)
})

test('NC21b: Theo dõi (kind watch_account) của người khác không được chép khi nhân bản hay xuất tệp, và listRoutines mặc định bỏ qua Theo dõi', async () => {
  await seedBot('wd1', 'Theo dõi')
  await daily('wd1')
  const watch = await sys.transaction((tx) => createRoutine(tx, master, { spaceId: 's1', botId: 'wd1', name: 'Thư riêng của Lan', instruction: 'Xem thư của Lan', trigger: { kind: 'schedule', every: 'hour' }, createdBy: 'user:u1', timezone: 'Asia/Ho_Chi_Minh', kind: 'watch_account', maxTurns: 3 }))
  expect((await withTenant(app, u1, (tx) => listRoutines(tx, master, { spaceId: 's1', botId: 'wd1' }))).map((r) => r.name)).toEqual(['Tin sáng'])
  expect((await withTenant(app, u1, (tx) => listRoutines(tx, master, { spaceId: 's1', botId: 'wd1', kind: 'watch_account' }))).map((r) => r.id)).toEqual([watch.id])
  const { bot: copy, skippedRoutines } = await withTenant(app, u1, (tx) => duplicateBot(tx, master, { botId: 'wd1', ownerId: 'u1', withMemory: false }))
  expect(skippedRoutines).toBe(0)
  expect((await sys.select().from(schema.routine).where(eq(schema.routine.botId, copy.id))).map((r) => [r.name, r.kind])).toEqual([['Tin sáng', 'routine']])
  const { data } = await withTenant(app, u1, (tx) => exportBot(tx, master, { botId: 'wd1', userId: 'u1', withMemory: false }))
  expect(data.routines.map((r) => r.name)).toEqual(['Tin sáng'])
})

test('xoá hẳn bot: tệp bảng (folder table) giữ lại, bot_id thành null; tệp thường vẫn mất', async () => {
  await seedBot('f1', 'Tệp')
  const T = '00000000-0000-4000-8000-0000000000f1'
  await sys.insert(schema.dataTable).values({ id: T, orgId: 'o1', spaceId: 's1', name: 'Bảng giữ tệp', columns: [], createdBy: 'u1' })
  const keep = await sys.transaction((tx) => putFile(tx, master, { botId: 'f1', tableId: T, name: 'hd.pdf', mime: 'application/pdf', data: Buffer.from('x'), createdBy: null, folder: 'table' }))
  const gone = await sys.transaction((tx) => putFile(tx, master, { botId: 'f1', name: 'a.txt', mime: 'text/plain', data: Buffer.from('x'), createdBy: null }))
  await sys.transaction((tx) => purgeBot(tx, 'f1'))
  const [k] = await sys.select().from(schema.file).where(eq(schema.file.id, keep.id))
  expect(k).toMatchObject({ botId: null, folder: 'table', tableId: T })
  expect(await sys.select().from(schema.file).where(eq(schema.file.id, gone.id))).toEqual([])
})

test('xoá hẳn bot xoá cả cuộc mật', async () => {
  await seedBot('m1', 'Mật')
  await sys.insert(schema.thread).values([
    { id: 'm1-bot', orgId: 'o1', spaceId: 's1', botId: 'm1', userId: 'u1' },
    { id: 'm1-mat', orgId: 'o1', spaceId: 's1', botId: 'm1', userId: 'u1', kind: 'sealed' },
  ])
  await sys.transaction((tx) => purgeBot(tx, 'm1'))
  expect(await sys.select().from(schema.thread).where(eq(schema.thread.botId, 'm1'))).toEqual([])
})
