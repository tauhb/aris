import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, runMigrations, schema, withTenant, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values(['u1', 'u2'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.pushSubscription).values({ orgId: 'o1', userId: 'u1', endpointHash: 'h1', endpointEnc: 'e', keysEnc: 'k', label: 'Máy của u1' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

const as = <T>(userId: string, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(app, { orgId: 'o1', userId }, fn)

describe('push_subscription RLS', () => {
  it('chỉ chủ thiết bị đọc được', async () => {
    expect(await as('u1', (tx) => tx.select().from(schema.pushSubscription))).toHaveLength(1)
    expect(await as('u2', (tx) => tx.select().from(schema.pushSubscription))).toEqual([])
  })
  it('aris_app không ghi được', async () => {
    await expect(as('u2', (tx) => tx.insert(schema.pushSubscription).values({ orgId: 'o1', userId: 'u2', endpointHash: 'h2', endpointEnc: 'e', keysEnc: 'k', label: '' }))).rejects.toThrow()
    await expect(as('u1', (tx) => tx.delete(schema.pushSubscription))).rejects.toThrow()
    await expect(as('u1', (tx) => tx.update(schema.pushSubscription).set({ label: 'x' }))).rejects.toThrow()
  })
})
