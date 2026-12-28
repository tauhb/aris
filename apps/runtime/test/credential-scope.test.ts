// Nhà cung cấp riêng của một người không được lọt sang bot của người khác hay bot ở phòng chung, kể cả qua vision và approval.
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, credentialsForSpace, newWrappedSpaceKey, runMigrations, schema, seal, type Db } from '@aris/db'
import { autoJudge } from '../src/approvals/auto.ts'
import { BotSettings } from '../src/bot-settings.ts'
import { botHasVision, describeImage } from '../src/computers/vision.ts'
import { makeDraft } from '../src/computers/teach-draft.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const cred = (id: string, ownerId: string, spaceId: string | null) => ({ id, orgId: 'o1', ownerId, spaceId, label: id, baseUrl: 'https://model.vn/v1', apiKey: seal(master, 'k', `model_credential:${id}`), models: ['m'], visionModels: ['m'] })
const setAllow = (allow: boolean) => db.update(schema.organization).set({ allowPersonalProviders: allow }).where(eq(schema.organization.id, 'o1'))
const okFetch = () => vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'mô tả' } }] }), { status: 200 })) as unknown as typeof fetch

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  for (const u of ['ha', 'bao']) {
    await db.insert(schema.user).values({ id: u, name: u, email: `${u}@x.vn` })
    await db.insert(schema.space).values({ id: `s-${u}`, orgId: 'o1', name: 'Cá nhân', ownerId: u, isPersonal: true })
    await db.insert(schema.spaceKey).values({ spaceId: `s-${u}`, orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, `s-${u}`) })
  }
  await db.insert(schema.space).values({ id: 's-chung', orgId: 'o1', name: 'Kho', ownerId: 'ha' })
  await db.insert(schema.spaceKey).values({ spaceId: 's-chung', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's-chung') })
  await db.insert(schema.modelCredential).values([cred('rieng-ha', 'ha', 's-ha')])
  await db.insert(schema.bot).values([
    { id: 'hoa', orgId: 'o1', spaceId: 's-ha', ownerId: 'ha', name: 'Hoa', modelProvider: 'rieng-ha', modelId: 'm' },
    { id: 'kim', orgId: 'o1', spaceId: 's-chung', ownerId: 'ha', name: 'Kim', modelProvider: 'rieng-ha', modelId: 'm' },
    { id: 'huy', orgId: 'o1', spaceId: 's-bao', ownerId: 'bao', name: 'Huy' },
  ])
})
afterAll(async () => { await end(); await t?.drop() })

test('credentialsForSpace: đúng space, và công ty tắt thì ngừng', async () => {
  const ids = async (s: string) => (await credentialsForSpace(db, 'o1', s)).map((c) => c.id)
  expect(await ids('s-ha')).toEqual(['rieng-ha'])
  expect(await ids('s-chung')).toEqual([])
  expect(await ids('s-bao')).toEqual([])
  await setAllow(false)
  expect(await ids('s-ha')).toEqual([])
  await setAllow(true)
})

test('vision: bot người khác không xem ảnh bằng khoá riêng của Hà', async () => {
  const fetch = okFetch()
  expect(await describeImage({ db, master, fetch }, 'huy', 'AAAA')).toContain('chưa có model nhận ảnh')
  expect(fetch).not.toHaveBeenCalled()
  expect(await botHasVision(db, 'kim')).toBe(false)
  expect(await describeImage({ db, master, fetch }, 'hoa', 'AAAA')).toContain('mô tả')
  await setAllow(false)
  expect(await botHasVision(db, 'hoa')).toBe(false)
  await setAllow(true)
})

test('approval: bot ở phòng chung không gọi khoá riêng, kể cả khi còn ghi model cũ', async () => {
  const fetch = okFetch()
  const v = await autoJudge({ db, master, fetch }, { botId: 'kim', spaceId: 's-chung', runId: null, tool: 'shell', args: {} } as never)
  expect(v).toMatchObject({ verdict: 'ask', reason: 'Chưa có approval model' })
  expect(fetch).not.toHaveBeenCalled()
})

test('teach: bot ở phòng chung không dùng khoá riêng', async () => {
  await expect(makeDraft({ db, master, fetch: okFetch() }, 'kim', 'phien')).rejects.toThrow('bot chưa có model nào dùng được')
})

test('update_bot_settings: chỉ nhận model space của bot dùng được', async () => {
  const s = new BotSettings({ db, master } as never)
  const [kim] = await db.select().from(schema.bot).where(eq(schema.bot.id, 'kim'))
  const [hoa] = await db.select().from(schema.bot).where(eq(schema.bot.id, 'hoa'))
  await expect(s.clean(kim!, 'model', 'rieng-ha/m')).rejects.toThrow('dùng được')
  expect(await s.clean(hoa!, 'model', 'rieng-ha/m')).toBe('rieng-ha/m')
})

test('gói ChatGPT: vision, approval, teach không gửi token tới /chat/completions', async () => {
  await db.insert(schema.modelCredential).values({ ...cred('goi-bao', 'bao', 's-bao'), authKind: 'chatgpt', apiKey: seal(master, '{"access":"TOKEN-GOI"}', 'model_credential:goi-bao') })
  await db.update(schema.bot).set({ modelProvider: 'goi-bao', modelId: 'm' }).where(eq(schema.bot.id, 'huy'))
  const fetch = okFetch()
  expect(await describeImage({ db, master, fetch }, 'huy', 'AAAA')).toContain('chưa có model nhận ảnh')
  expect(await autoJudge({ db, master, fetch }, { botId: 'huy', spaceId: 's-bao', runId: null, tool: 'shell', args: {} } as never)).toMatchObject({ verdict: 'ask' })
  await expect(makeDraft({ db, master, fetch }, 'huy', 'phien')).rejects.toThrow('bot chưa có model nào dùng được')
  expect(fetch).not.toHaveBeenCalled()
  // Model chính vẫn nhận ảnh qua gateway.
  expect(await botHasVision(db, 'huy')).toBe(true)
  await db.update(schema.bot).set({ modelProvider: null, modelId: null }).where(eq(schema.bot.id, 'huy'))
  await db.delete(schema.modelCredential).where(eq(schema.modelCredential.id, 'goi-bao'))
})

