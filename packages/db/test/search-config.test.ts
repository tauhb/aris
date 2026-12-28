import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, readSearchConfig, recordSearchError, runMigrations, schema, seal, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db
const ends: Array<() => Promise<void>> = []

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; ends.push(() => s.pool.end())
  await sys.insert(schema.user).values({ id: 'minh', name: 'minh', email: 'minh@x.vn' })
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Kho', ownerId: 'minh' })
})
afterAll(async () => { for (const e of ends) await e(); await t.drop() })

test('mặc định: Brave, Tavily, DeepSeek bật, DuckDuckGo tắt, chưa có khoá', async () => {
  expect(await readSearchConfig(sys, master, 'o1')).toEqual({
    chain: [{ source: 'brave', enabled: true }, { source: 'tavily', enabled: true }, { source: 'deepseek', enabled: true }, { source: 'duckduckgo', enabled: false }],
    braveKey: null, tavilyKey: null, deepseek: null,
  })
})

test('khoá giải đúng AAD; sai AAD thì coi như chưa có; chuỗi đã lưu được giữ', async () => {
  await sys.update(schema.organization).set({
    braveKey: seal(master, 'bk-1', 'org:o1:brave'), tavilyKey: seal(master, 'tk-1', 'org:o1:brave'),
    searchChain: [{ source: 'tavily', enabled: true }, { source: 'brave', enabled: false }, { source: 'duckduckgo', enabled: true }, { source: 'deepseek', enabled: true }],
  }).where(eq(schema.organization.id, 'o1'))
  const c = await readSearchConfig(sys, master, 'o1')
  expect(c.braveKey).toBe('bk-1')
  expect(c.tavilyKey).toBeNull()
  expect(c.chain.map((e) => e.source)).toEqual(['tavily', 'brave', 'duckduckgo', 'deepseek'])
  expect(c.chain[1]).toEqual({ source: 'brave', enabled: false })
  const raw = await sys.select({ b: schema.organization.braveKey }).from(schema.organization)
  expect(raw[0]!.b).not.toContain('bk-1')
})

test('DeepSeek lấy credential công ty, bỏ credential của space và loại không phải DeepSeek', async () => {
  const add = async (id: string, o: { spaceId: string | null; baseUrl: string; key: string }) => sys.insert(schema.modelCredential).values({
    id, orgId: 'o1', ownerId: 'minh', spaceId: o.spaceId, label: id, baseUrl: o.baseUrl, apiKey: seal(master, o.key, `model_credential:${id}`), models: ['m'],
  })
  await add('c-space', { spaceId: 's1', baseUrl: 'https://api.deepseek.com/v1', key: 'rieng' })
  await add('c-other', { spaceId: null, baseUrl: 'https://api.openai.com/v1', key: 'khac' })
  expect((await readSearchConfig(sys, master, 'o1')).deepseek).toBeNull()
  await add('c-ds', { spaceId: null, baseUrl: 'https://api.deepseek.com/v1', key: 'ds-cong-ty' })
  expect((await readSearchConfig(sys, master, 'o1')).deepseek).toEqual({ apiKey: 'ds-cong-ty' })
  await add('c-mock', { spaceId: null, baseUrl: 'https://api.test.vn:9/v1', key: 'mock' })
  expect((await readSearchConfig(sys, master, 'o1', ['api.test.vn:9'])).deepseek?.apiKey).toBe('ds-cong-ty')
})

test('DeepSeek: chỉ api.deepseek.com chính chủ, host giả mạo, http và không phải URL đều bị bỏ (khớp isDeepseekBaseUrl của contracts)', async () => {
  await sys.delete(schema.modelCredential)
  const cases: Array<[string, boolean]> = [
    ['https://api.deepseek.com.evil.test/v1', false], ['https://evil.test/api.deepseek.com', false], ['https://api.deepseek.com@evil.test/v1', false],
    ['không phải url', false], ['https://api.deepseek.com/v1', true],
  ]
  for (const [i, [baseUrl, ok]] of cases.entries()) {
    await sys.delete(schema.modelCredential)
    const id = `ev${i}`
    await sys.insert(schema.modelCredential).values({ id, orgId: 'o1', ownerId: 'minh', spaceId: null, label: id, baseUrl, apiKey: seal(master, 'k', `model_credential:${id}`), models: ['m'] })
    expect(!!(await readSearchConfig(sys, master, 'o1')).deepseek, baseUrl).toBe(ok)
  }
  // Giống contracts: http thường chỉ qua khi host:port được khai rõ (mà isDeepseekBaseUrl cũng chỉ so host, không so scheme).
  await sys.delete(schema.modelCredential)
  await sys.insert(schema.modelCredential).values({ id: 'h1', orgId: 'o1', ownerId: 'minh', spaceId: null, label: 'h', baseUrl: 'http://127.0.0.1:9000/v1', apiKey: seal(master, 'k', 'model_credential:h1'), models: ['m'] })
  expect((await readSearchConfig(sys, master, 'o1')).deepseek).toBeNull()
  expect((await readSearchConfig(sys, master, 'o1', ['127.0.0.1:9000'])).deepseek).not.toBeNull()
})

test('recordSearchError ghi và xoá lỗi từng nguồn', async () => {
  await recordSearchError(sys, 'o1', 'brave', 'HTTP 429')
  await recordSearchError(sys, 'o1', 'duckduckgo', 'bị chặn')
  const get = async () => (await sys.select({ e: schema.organization.searchErrors }).from(schema.organization).where(eq(schema.organization.id, 'o1')))[0]!.e
  expect(await get()).toMatchObject({ brave: { message: 'HTTP 429', at: expect.any(String) }, duckduckgo: { message: 'bị chặn' } })
  await recordSearchError(sys, 'o1', 'brave', null)
  expect(Object.keys(await get())).toEqual(['duckduckgo'])
})
