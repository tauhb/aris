import { eq, sql } from 'drizzle-orm'
import { randomBytes } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  applyBotChange, chainOf, createDb, detachCredential, newWrappedSpaceKey, readChain, restAfterHeadChange, runMigrations, schema, undoBotChange, usableChain, withTenant, writeRest, type Db,
} from '../src/index.ts'

test('chainOf: model đầu từ bot, sau đó theo position, bỏ trùng', () => {
  const bot = { modelProvider: 'c1', modelId: 'a' }
  const rows = [{ position: 2, credentialId: 'c3', modelId: 'c' }, { position: 1, credentialId: 'c2', modelId: 'b' }, { position: 3, credentialId: 'c1', modelId: 'a' }]
  expect(chainOf(bot, rows)).toEqual([{ credentialId: 'c1', modelId: 'a' }, { credentialId: 'c2', modelId: 'b' }, { credentialId: 'c3', modelId: 'c' }])
})
test('chainOf: dòng provider đã xoá vẫn giữ để hiện Không khả dụng', () => {
  expect(chainOf({ modelProvider: 'c1', modelId: 'a' }, [{ position: 1, credentialId: null, modelId: 'b' }])[1]).toEqual({ credentialId: null, modelId: 'b' })
})
test('restAfterHeadChange: model mới có trong chuỗi thì đổi chỗ, model cũ ở lại', () => {
  const a = { credentialId: 'c1', modelId: 'a' }, b = { credentialId: 'c2', modelId: 'b' }, c = { credentialId: 'c3', modelId: 'c' }
  expect(restAfterHeadChange([b, c], a, c)).toEqual([a, b])
})
test('restAfterHeadChange: model mới chưa có thì thay model đầu, dự phòng giữ nguyên', () => {
  const a = { credentialId: 'c1', modelId: 'a' }, b = { credentialId: 'c2', modelId: 'b' }, n = { credentialId: 'c9', modelId: 'n' }
  expect(restAfterHeadChange([b], a, n)).toEqual([b])
})
test('restAfterHeadChange: bot chưa có model đầu mà đã đủ 5 dòng thì bỏ dòng cuối, chuỗi không vượt 5', () => {
  const rest = ['a', 'b', 'c', 'd', 'e'].map((modelId) => ({ credentialId: null, modelId }))
  const n = { credentialId: 'c9', modelId: 'n' }
  expect(restAfterHeadChange(rest, null, n)).toEqual(rest.slice(0, 4))
  expect(chainOf({ modelProvider: 'c9', modelId: 'n' }, restAfterHeadChange(rest, null, n).map((x, i) => ({ position: i + 1, ...x })))).toHaveLength(5)
})
test('restAfterHeadChange: bỏ model đầu thì không cắt dòng nào', () => {
  const rest = ['a', 'b', 'c', 'd', 'e'].map((modelId) => ({ credentialId: null, modelId }))
  expect(restAfterHeadChange(rest, null, null)).toBe(rest)
})

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const ua = { userId: 'a', orgId: 'o1' }
const m = (credentialId: string | null, modelId: string) => ({ credentialId, modelId })

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }, { id: 'o2', name: 'O2', slug: 'o2' }])
  for (const [u, o] of [['a', 'o1'], ['b', 'o1'], ['c', 'o2']] as const) {
    await sys.insert(schema.user).values({ id: u, name: u, email: `${u}@x.vn` })
    await sys.insert(schema.member).values({ id: `m${u}`, organizationId: o, userId: u, role: 'member' })
    await sys.insert(schema.space).values({ id: `s${u}`, orgId: o, name: 'Cá nhân', ownerId: u, isPersonal: true })
    await sys.insert(schema.spaceMember).values({ spaceId: `s${u}`, userId: u, orgId: o, role: 'owner' })
    await sys.insert(schema.spaceKey).values({ spaceId: `s${u}`, orgId: o, wrappedKey: newWrappedSpaceKey(master, `s${u}`) })
  }
  const cred = (id: string, orgId: string, ownerId: string, spaceId: string | null, models: string[]) =>
    ({ id, orgId, ownerId, spaceId, label: id, baseUrl: 'https://x.vn/v1', apiKey: 'k', models })
  await sys.insert(schema.modelCredential).values([
    cred('cong-ty', 'o1', 'a', null, ['m1', 'm2', 'm3', 'vendor/x']),
    cred('rieng-a', 'o1', 'a', 'sa', ['p1']),
    cred('rieng-b', 'o1', 'b', 'sb', ['p1']),
    cred('cong-ty-2', 'o2', 'c', null, ['z']),
  ])
})
beforeEach(async () => {
  await sys.update(schema.organization).set({ allowPersonalProviders: true }).where(eq(schema.organization.id, 'o1'))
  await sys.update(schema.modelCredential).set({ models: ['m1', 'm2', 'm3', 'vendor/x'] }).where(eq(schema.modelCredential.id, 'cong-ty'))
  await sys.delete(schema.bot).where(eq(schema.bot.id, 'ba'))
  await sys.insert(schema.bot).values({ id: 'ba', orgId: 'o1', spaceId: 'sa', ownerId: 'a', name: 'Aris', modelProvider: 'cong-ty', modelId: 'm1' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

const rest = () => sys.select().from(schema.botModel).where(eq(schema.botModel.botId, 'ba')).orderBy(schema.botModel.position)
const head = async () => { const [b] = await sys.select().from(schema.bot).where(eq(schema.bot.id, 'ba')); return m(b!.modelProvider, b!.modelId!) }

test('usableChain: bỏ provider đã tắt và model đã gỡ khỏi credential', async () => {
  // c1 công ty; c2 riêng, tắt allowPersonalProviders; dòng model không còn trong c1.models
  await sys.insert(schema.botModel).values([
    { botId: 'ba', orgId: 'o1', position: 1, credentialId: 'rieng-a', modelId: 'p1' },
    { botId: 'ba', orgId: 'o1', position: 2, credentialId: 'cong-ty', modelId: 'm2' },
    { botId: 'ba', orgId: 'o1', position: 3, credentialId: 'rieng-b', modelId: 'p1' },
  ])
  const b = { id: 'ba', orgId: 'o1', spaceId: 'sa', modelProvider: 'cong-ty', modelId: 'm1' }
  // rieng-b là của space khác nên không bao giờ dùng được cho bot này.
  expect(await withTenant(app, ua, (tx) => usableChain(tx, b))).toEqual(['cong-ty/m1', 'rieng-a/p1', 'cong-ty/m2'])
  await sys.update(schema.organization).set({ allowPersonalProviders: false }).where(eq(schema.organization.id, 'o1'))
  expect(await withTenant(app, ua, (tx) => usableChain(tx, b))).toEqual(['cong-ty/m1', 'cong-ty/m2'])
  await sys.update(schema.modelCredential).set({ models: ['m1'] }).where(eq(schema.modelCredential.id, 'cong-ty'))
  expect(await withTenant(app, ua, (tx) => usableChain(tx, b))).toEqual(['cong-ty/m1'])
})

test('writeRest: thay các model dự phòng từ position 1, model đầu không đổi', async () => {
  await withTenant(app, ua, (tx) => writeRest(tx, 'ba', 'o1', [{ credentialId: 'rieng-a', modelId: 'p1' }, { credentialId: 'cong-ty', modelId: 'm3' }]))
  expect(await head()).toEqual(m('cong-ty', 'm1'))
  expect((await rest()).map((r) => [r.position, r.credentialId, r.modelId, r.orgId])).toEqual([[1, 'rieng-a', 'p1', 'o1'], [2, 'cong-ty', 'm3', 'o1']])
  expect(await withTenant(app, ua, (tx) => readChain(tx, 'ba'))).toEqual([m('cong-ty', 'm1'), m('rieng-a', 'p1'), m('cong-ty', 'm3')])
  // Ghi lại chuỗi ngắn hơn thì dòng cũ không còn sót.
  await withTenant(app, ua, (tx) => writeRest(tx, 'ba', 'o1', []))
  expect(await rest()).toEqual([])
})

test('xoá credential: dòng thành credential_id null, không mất dòng', async () => {
  await sys.insert(schema.botModel).values([
    { botId: 'ba', orgId: 'o1', position: 1, credentialId: 'rieng-a', modelId: 'p1' },
    { botId: 'ba', orgId: 'o1', position: 2, credentialId: 'cong-ty', modelId: 'm2' },
  ])
  await sys.delete(schema.modelCredential).where(eq(schema.modelCredential.id, 'rieng-a'))
  expect((await rest()).map((r) => [r.position, r.credentialId, r.modelId])).toEqual([[1, null, 'p1'], [2, 'cong-ty', 'm2']])
  expect(await withTenant(app, ua, (tx) => readChain(tx, 'ba'))).toEqual([m('cong-ty', 'm1'), m(null, 'p1'), m('cong-ty', 'm2')])
  await sys.insert(schema.modelCredential).values({ id: 'rieng-a', orgId: 'o1', ownerId: 'a', spaceId: 'sa', label: 'rieng-a', baseUrl: 'https://x.vn/v1', apiKey: 'k', models: ['p1'] })
})

test('RLS: tổ chức khác không đọc được bot_model', async () => {
  await sys.insert(schema.botModel).values({ botId: 'ba', orgId: 'o1', position: 1, credentialId: 'cong-ty', modelId: 'm2' })
  expect(await withTenant(app, ua, (tx) => tx.select().from(schema.botModel))).toHaveLength(1)
  expect(await withTenant(app, { userId: 'c', orgId: 'o2' }, (tx) => tx.select().from(schema.botModel))).toEqual([])
  // Khai sai org cũng không đọc được.
  expect(await withTenant(app, { userId: 'a', orgId: 'o2' }, (tx) => tx.select().from(schema.botModel))).toEqual([])
  expect(await app.select().from(schema.botModel)).toEqual([])
  // Không ghi được dòng mang org khác.
  await expect(withTenant(app, ua, (tx) => tx.insert(schema.botModel).values({ botId: 'ba', orgId: 'o2', position: 2, credentialId: null, modelId: 'x' }))).rejects.toThrow()
})

test('RLS: cùng tổ chức, thành viên không đọc không ghi được chuỗi của bot trong space cá nhân người khác', async () => {
  await sys.insert(schema.botModel).values({ botId: 'ba', orgId: 'o1', position: 1, credentialId: 'cong-ty', modelId: 'm2' })
  const ub = { userId: 'b', orgId: 'o1' }
  expect(await withTenant(app, ub, (tx) => tx.select().from(schema.botModel))).toEqual([])
  await expect(withTenant(app, ub, (tx) => tx.insert(schema.botModel).values({ botId: 'ba', orgId: 'o1', position: 2, credentialId: null, modelId: 'x' }))).rejects.toThrow()
  expect(await withTenant(app, ub, (tx) => tx.update(schema.botModel).set({ modelId: 'doi' }).where(eq(schema.botModel.botId, 'ba')).returning())).toEqual([])
  expect(await withTenant(app, ub, (tx) => tx.delete(schema.botModel).where(eq(schema.botModel.botId, 'ba')).returning())).toEqual([])
  expect((await rest()).map((r) => r.modelId)).toEqual(['m2'])
  // Chủ space thì đọc và ghi được.
  expect(await withTenant(app, ua, (tx) => tx.select().from(schema.botModel))).toHaveLength(1)
})

test('migration: bot có model_fallback được chép sang bot_model, khác phạm vi với model đầu thì bỏ', async () => {
  // Bộ chạy migration chỉ chạy từ DB rỗng nên không có dữ liệu cũ để chép; chạy đúng câu INSERT trong file migration trên dữ liệu dựng sẵn.
  // Bảng model_fallback đã bị migration sau xoá: dựng lại đúng câu CREATE TABLE cũ cho riêng test này, xong thì xoá.
  const dir = fileURLToPath(new URL('../drizzle', import.meta.url))
  const file = readdirSync(dir).find((f) => f.endsWith('_bot_model_rls.sql'))!
  const copy = readFileSync(`${dir}/${file}`, 'utf8').split('--> statement-breakpoint').find((s) => s.includes('INSERT INTO bot_model'))!
  const create = readFileSync(`${dir}/${readdirSync(dir).find((f) => f.endsWith('_model_fallback.sql'))!}`, 'utf8').split('--> statement-breakpoint')[0]!
  const bots = [
    // đủ điều kiện: fallback công ty; model có dấu /
    { id: 'mb1', spaceId: 'sa', ownerId: 'a', modelProvider: 'cong-ty', modelId: 'm1' },
    // fallback là provider riêng đúng space của bot
    { id: 'mb2', spaceId: 'sa', ownerId: 'a', modelProvider: 'rieng-a', modelId: 'p1' },
    // fallback là provider riêng của space khác: bỏ
    { id: 'mb3', spaceId: 'sa', ownerId: 'a', modelProvider: 'cong-ty', modelId: 'm3' },
    // bot đã lưu trữ vẫn chép: bảng nguồn bị xoá ngay sau đó, usableChain lọc lúc chạy
    { id: 'mb4', spaceId: 'sa', ownerId: 'a', modelProvider: 'cong-ty', modelId: 'm2', archivedAt: new Date() },
    // model đầu riêng, dự phòng công ty: khác phạm vi, không phải lựa chọn của chủ bot nên bỏ
    { id: 'mb6', spaceId: 'sa', ownerId: 'a', modelProvider: 'rieng-a', modelId: 'p9' },
    // bot không có dòng fallback nào
    { id: 'mb5', spaceId: 'sa', ownerId: 'a', modelProvider: 'cong-ty', modelId: 'vendor/x' },
  ]
  await sys.insert(schema.bot).values(bots.map((b) => ({ orgId: 'o1', name: b.id, ...b })))
  // Chuỗi migration đầy đủ đã xoá bảng cũ.
  expect((await sys.execute(sql`SELECT to_regclass('public.model_fallback') AS t`)).rows[0]).toEqual({ t: null })
  await sys.execute(sql.raw(create))
  try {
    await sys.execute(sql`INSERT INTO model_fallback (org_id, primary_model, fallback_model) VALUES
      ('o1', 'cong-ty/m1', 'cong-ty/vendor/x'),
      ('o1', 'rieng-a/p1', 'rieng-a/p2'),
      ('o1', 'cong-ty/m3', 'rieng-b/p1'),
      ('o1', 'cong-ty/m2', 'cong-ty/m1'),
      ('o1', 'rieng-a/p9', 'cong-ty/m1'),
      ('o2', 'cong-ty-2/z', 'cong-ty-2/z2')`)
    await sys.execute(sql.raw(copy))
  } finally {
    await sys.execute(sql`DROP TABLE model_fallback`)
  }
  const rows = await sys.select().from(schema.botModel).where(sql`${schema.botModel.botId} like 'mb%'`).orderBy(schema.botModel.botId)
  expect(rows.map((r) => [r.botId, r.position, r.credentialId, r.modelId, r.orgId])).toEqual([
    ['mb1', 1, 'cong-ty', 'vendor/x', 'o1'],
    ['mb2', 1, 'rieng-a', 'p2', 'o1'],
    ['mb4', 1, 'cong-ty', 'm1', 'o1'],
  ])
  // Chuỗi đọc ra: model đầu là model của bot, dự phòng nằm sau.
  expect(await readChain(sys, 'mb1')).toEqual([m('cong-ty', 'm1'), m('cong-ty', 'vendor/x')])
})

test('detachCredential: model đầu mất thì model dùng được kế tiếp lên đầu, dòng cũ thành Không khả dụng', async () => {
  await sys.insert(schema.modelCredential).values({ id: 'tam', orgId: 'o1', ownerId: 'a', spaceId: null, label: 'tam', baseUrl: 'https://x.vn/v1', apiKey: 'k', models: ['t1', 't2'] })
  const drop = async () => {
    const out = await sys.transaction(async (tx) => {
      const r = await detachCredential(tx, { id: 'tam', orgId: 'o1' })
      await tx.delete(schema.modelCredential).where(eq(schema.modelCredential.id, 'tam'))
      return r
    })
    return out.map((x) => [x.bot.id, x.runsOn])
  }
  await sys.update(schema.bot).set({ modelProvider: 'tam', modelId: 't1' }).where(eq(schema.bot.id, 'ba'))
  // rieng-b không dùng được cho bot này nên không được đưa lên, vẫn ở trong chuỗi; t2 cùng nhà cung cấp bị xoá cũng vậy.
  await sys.insert(schema.botModel).values([
    { botId: 'ba', orgId: 'o1', position: 1, credentialId: 'rieng-b', modelId: 'p1' },
    { botId: 'ba', orgId: 'o1', position: 2, credentialId: 'tam', modelId: 't2' },
    { botId: 'ba', orgId: 'o1', position: 3, credentialId: 'cong-ty', modelId: 'm2' },
    { botId: 'ba', orgId: 'o1', position: 4, credentialId: 'cong-ty', modelId: 'm3' },
  ])
  // Bot chỉ có nhà cung cấp này ở dự phòng: model đầu giữ nguyên, dòng thành null.
  await sys.insert(schema.bot).values({ id: 'bd', orgId: 'o1', spaceId: 'sa', ownerId: 'a', name: 'bd', modelProvider: 'cong-ty', modelId: 'm1' })
  await sys.insert(schema.botModel).values({ botId: 'bd', orgId: 'o1', position: 1, credentialId: 'tam', modelId: 't1' })
  // Bot không còn gì dùng được: model đầu về null, model đã gỡ thành một dòng Không khả dụng.
  await sys.insert(schema.bot).values({ id: 'be', orgId: 'o1', spaceId: 'sa', ownerId: 'a', name: 'be', modelProvider: 'tam', modelId: 't1' })
  try {
    expect((await drop()).sort()).toEqual([['ba', 'm2'], ['bd', 'm1'], ['be', null]])
    expect(await head()).toEqual(m('cong-ty', 'm2'))
    expect(await readChain(sys, 'ba')).toEqual([m('cong-ty', 'm2'), m(null, 't1'), m('rieng-b', 'p1'), m(null, 't2'), m('cong-ty', 'm3')])
    expect(await readChain(sys, 'bd')).toEqual([m('cong-ty', 'm1'), m(null, 't1')])
    const [be] = await sys.select().from(schema.bot).where(eq(schema.bot.id, 'be'))
    expect(be).toMatchObject({ modelProvider: null, modelId: null })
    // Chuỗi chỉ có một model: dòng cũ vẫn ở lại để hiện Không khả dụng.
    expect(await readChain(sys, 'be')).toEqual([m(null, 't1')])
  } finally { await sys.delete(schema.bot).where(sql`${schema.bot.id} in ('bd', 'be')`) }
})

async function dropTam() {
  return sys.transaction(async (tx) => {
    const r = await detachCredential(tx, { id: 'tam', orgId: 'o1' })
    await tx.delete(schema.modelCredential).where(eq(schema.modelCredential.id, 'tam'))
    return r.map((x) => [x.bot.id, x.runsOn])
  })
}
const addTam = async () => {
  await sys.delete(schema.modelCredential).where(eq(schema.modelCredential.id, 'tam'))
  await sys.insert(schema.modelCredential).values({ id: 'tam', orgId: 'o1', ownerId: 'a', spaceId: null, label: 'tam', baseUrl: 'https://x.vn/v1', apiKey: 'k', models: ['t1', 't2'] })
}

test('detachCredential: model đầu mất, trong chuỗi chỉ còn dòng đang tắt thì dòng đó lên đầu; bật lại là dùng được và cột model đầu đã có', async () => {
  await addTam()
  await sys.update(schema.bot).set({ modelProvider: 'tam', modelId: 't1' }).where(eq(schema.bot.id, 'ba'))
  await sys.insert(schema.botModel).values({ botId: 'ba', orgId: 'o1', position: 1, credentialId: 'rieng-a', modelId: 'p1' })
  await sys.update(schema.organization).set({ allowPersonalProviders: false }).where(eq(schema.organization.id, 'o1'))
  const b = { id: 'ba', orgId: 'o1', spaceId: 'sa' }
  expect(await dropTam()).toEqual([['ba', null]])
  // Còn dòng giữ khoá nên cột model đầu không về null; không dùng được vì công ty đang tắt.
  expect(await head()).toEqual(m('rieng-a', 'p1'))
  expect(await readChain(sys, 'ba')).toEqual([m('rieng-a', 'p1'), m(null, 't1')])
  expect(await usableChain(sys, { ...b, modelProvider: 'rieng-a', modelId: 'p1' })).toEqual([])
  await sys.update(schema.organization).set({ allowPersonalProviders: true }).where(eq(schema.organization.id, 'o1'))
  expect(await usableChain(sys, { ...b, modelProvider: 'rieng-a', modelId: 'p1' })).toEqual(['rieng-a/p1'])
  expect(await head()).toEqual(m('rieng-a', 'p1'))
})

test('detachCredential: model dùng được đứng sau dòng đang tắt thì vẫn được chọn trước', async () => {
  await addTam()
  await sys.update(schema.bot).set({ modelProvider: 'tam', modelId: 't1' }).where(eq(schema.bot.id, 'ba'))
  await sys.insert(schema.botModel).values([
    { botId: 'ba', orgId: 'o1', position: 1, credentialId: 'rieng-a', modelId: 'p1' },
    { botId: 'ba', orgId: 'o1', position: 2, credentialId: 'cong-ty', modelId: 'm2' },
  ])
  await sys.update(schema.organization).set({ allowPersonalProviders: false }).where(eq(schema.organization.id, 'o1'))
  expect(await dropTam()).toEqual([['ba', 'm2']])
  expect(await head()).toEqual(m('cong-ty', 'm2'))
  expect(await readChain(sys, 'ba')).toEqual([m('cong-ty', 'm2'), m(null, 't1'), m('rieng-a', 'p1')])
})

test('detachCredential: không dòng nào còn khoá thì model đầu về null nhưng mọi dòng đã gỡ vẫn ở lại, model đầu cũ đứng trước', async () => {
  await addTam()
  await sys.update(schema.bot).set({ modelProvider: 'tam', modelId: 't1' }).where(eq(schema.bot.id, 'ba'))
  await sys.insert(schema.botModel).values({ botId: 'ba', orgId: 'o1', position: 1, credentialId: 'tam', modelId: 't2' })
  expect(await dropTam()).toEqual([['ba', null]])
  const [b] = await sys.select().from(schema.bot).where(eq(schema.bot.id, 'ba'))
  expect(b).toMatchObject({ modelProvider: null, modelId: null })
  expect(await readChain(sys, 'ba')).toEqual([m(null, 't1'), m(null, 't2')])
  expect((await rest()).map((r) => [r.position, r.credentialId, r.modelId])).toEqual([[1, null, 't1'], [2, null, 't2']])
})

test('detachCredential: chuỗi đủ 5 model thì dòng đã gỡ chiếm chỗ của model được đưa lên, không dòng nào khác mất', async () => {
  await addTam()
  await sys.update(schema.bot).set({ modelProvider: 'tam', modelId: 't1' }).where(eq(schema.bot.id, 'ba'))
  await sys.insert(schema.botModel).values(['m1', 'm2', 'm3', 'vendor/x'].map((modelId, i) => ({ botId: 'ba', orgId: 'o1', position: i + 1, credentialId: 'cong-ty', modelId })))
  expect(await dropTam()).toEqual([['ba', 'm1']])
  expect(await head()).toEqual(m('cong-ty', 'm1'))
  expect(await readChain(sys, 'ba')).toEqual([m('cong-ty', 'm1'), m(null, 't1'), m('cong-ty', 'm2'), m('cong-ty', 'm3'), m('cong-ty', 'vendor/x')])
})

test('applyBotChange đổi model: áp dụng restAfterHeadChange', async () => {
  const apply = (model: string) => withTenant(app, ua, (tx) => applyBotChange(tx, master, { botId: 'ba', changes: { model }, by: 'user:a' }))
  const undo = (revisionId: string) => withTenant(app, ua, (tx) => undoBotChange(tx, master, { revisionId, by: 'user:a' }))
  await sys.insert(schema.botModel).values([
    { botId: 'ba', orgId: 'o1', position: 1, credentialId: 'cong-ty', modelId: 'm2' },
    { botId: 'ba', orgId: 'o1', position: 2, credentialId: 'cong-ty', modelId: 'm3' },
  ])
  // Model mới đã có trong chuỗi: đổi chỗ, model cũ ở lại.
  const { revisionIds } = await apply('cong-ty/m3')
  expect(await head()).toEqual(m('cong-ty', 'm3'))
  expect((await rest()).map((r) => [r.position, r.modelId])).toEqual([[1, 'm1'], [2, 'm2']])
  // Hoàn tác đi cùng đường đó: model đầu về lại, không mất model nào.
  expect(await undo(revisionIds[0]!)).toMatchObject({ ok: true })
  expect(await head()).toEqual(m('cong-ty', 'm1'))
  expect((await rest()).map((r) => r.modelId).sort()).toEqual(['m2', 'm3'])
  // Model mới chưa có trong chuỗi: thay model đầu, dự phòng giữ nguyên.
  await sys.delete(schema.botModel).where(eq(schema.botModel.botId, 'ba'))
  await sys.insert(schema.botModel).values({ botId: 'ba', orgId: 'o1', position: 1, credentialId: 'cong-ty', modelId: 'm2' })
  const second = await apply('rieng-a/p1')
  expect(await head()).toEqual(m('rieng-a', 'p1'))
  expect((await rest()).map((r) => [r.position, r.modelId])).toEqual([[1, 'm2']])
  // Hoàn tác trường hợp này: dự phòng vẫn nguyên, model đầu về cũ.
  expect(await undo(second.revisionIds[0]!)).toMatchObject({ ok: true })
  expect(await head()).toEqual(m('cong-ty', 'm1'))
  expect((await rest()).map((r) => [r.position, r.modelId])).toEqual([[1, 'm2']])
  // Hoàn tác đúng nghịch đảo khi chuỗi chỉ có hai model.
  await sys.delete(schema.botModel).where(eq(schema.botModel.botId, 'ba'))
  await sys.insert(schema.botModel).values({ botId: 'ba', orgId: 'o1', position: 1, credentialId: 'cong-ty', modelId: 'm2' })
  const third = await apply('cong-ty/m2')
  expect((await rest()).map((r) => r.modelId)).toEqual(['m1'])
  await undo(third.revisionIds[0]!)
  expect(await head()).toEqual(m('cong-ty', 'm1'))
  expect((await rest()).map((r) => r.modelId)).toEqual(['m2'])
})
