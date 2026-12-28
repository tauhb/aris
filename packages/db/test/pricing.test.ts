import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { costOf, createDb, priceFor, runMigrations, schema, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db
const ends: Array<() => Promise<void>> = []
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; ends.push(() => s.pool.end())
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.modelPrice).values([
    { orgId: 'o1', model: 'qwen-local', input: '0', output: '0' },
    { orgId: 'o1', model: 'deepseek-chat', input: '9', output: '9' },
    { orgId: 'o1', model: 'deepseek-chat', credentialId: 'credVip', input: '1', output: '2', cacheRead: '0.1' },
  ])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })
const tok = { kind: 'turn', billing: 'metered' as const, inputTokens: 1_000_000, outputTokens: 500_000, cacheReadTokens: 2_000_000, cacheWriteTokens: 0 }

describe('priceFor và costOf', () => {
  it('khoá > công ty > có sẵn', async () => {
    expect(await priceFor(sys, 'o1', 'credVip/deepseek-chat')).toMatchObject({ input: 1, output: 2, cacheRead: 0.1, source: 'company' })
    expect(await priceFor(sys, 'o1', 'credKhac/deepseek-chat')).toMatchObject({ input: 9, source: 'company' })
    expect((await priceFor(sys, 'o2', 'c/deepseek-flash'))?.source).toBe('builtin')
  })
  it('giá 0 vẫn có giá; không có giá thì null', async () => {
    expect(costOf(tok, await priceFor(sys, 'o1', 'c/qwen-local'))).toEqual({ usd: 0, priced: true })
    expect(costOf(tok, await priceFor(sys, 'o1', 'c/la-hoac'))).toEqual({ usd: 0, priced: false })
  })
  it('tính đủ bốn loại token; cache thiếu thì bằng giá vào', () => {
    expect(costOf(tok, { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1, source: 'company' }).usd).toBeCloseTo(1 + 1 + 0.2, 6)
    expect(costOf({ ...tok, cacheWriteTokens: 1_000_000 }, { input: 1, output: 0, cacheRead: 1, cacheWrite: 1, source: 'company' }).usd).toBeCloseTo(1 + 2 + 1, 6)
  })
  it('gói: 0 và có giá; giọng theo ký tự và theo giây', () => {
    expect(costOf({ ...tok, billing: 'plan' }, null)).toEqual({ usd: 0, priced: true })
    const voice = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, perThousandChars: 0.03, perMinute: 0.006, source: 'company' as const }
    expect(costOf({ ...tok, kind: 'tts_read', units: 2000, unit: 'char' }, voice).usd).toBeCloseTo(0.06, 6)
    expect(costOf({ ...tok, kind: 'stt', units: 90, unit: 'second' }, voice).usd).toBeCloseTo(0.009, 6)
  })
})
