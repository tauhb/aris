import { createHash } from 'node:crypto'
import { Client } from 'pg'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { consumeOwnerClaim, createDb, createOwnerClaim, hashSignupToken, newSignupToken, OwnerExistsError, ownerClaimValid, runMigrations, schema, type Db } from '../src/index.ts'

let t: TestDatabase, db: Db, end: () => Promise<void>
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl, 4); db = s.db; end = () => s.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
})
afterAll(async () => { await end?.(); await t?.drop() })
beforeEach(async () => { await db.delete(schema.member); await db.delete(schema.ownerClaim) })

const consume = (token: string, userId = 'u1', now = new Date()) => db.transaction((tx) => consumeOwnerClaim(tx, token, userId, now))
const addOwner = () => db.insert(schema.member).values({ id: 'm1', organizationId: 'o1', userId: 'u2', role: 'owner' })

test('mã ngẫu nhiên 32 byte; DB chỉ giữ SHA-256', async () => {
  expect(Buffer.from(newSignupToken(), 'base64url')).toHaveLength(32)
  expect(newSignupToken()).not.toBe(newSignupToken())
  const token = await createOwnerClaim(db)
  const [row] = await db.select().from(schema.ownerClaim)
  expect(row!.tokenHash).toBe(createHash('sha256').update(token).digest('hex'))
  expect(row!.tokenHash).toBe(hashSignupToken(token))
  expect(JSON.stringify(row)).not.toContain(token)
})

test('dùng một lần; sai mã thì không', async () => {
  const token = await createOwnerClaim(db)
  expect(await ownerClaimValid(db, token)).toBe(true)
  expect(await consume('sai')).toBe(false)
  expect(await consume(token)).toBe(true)
  expect(await ownerClaimValid(db, token)).toBe(false)
  expect(await consume(token, 'u2')).toBe(false)
})

test('quá 24 giờ thì không dùng được', async () => {
  const at = new Date('2026-12-25T00:00:00Z')
  const token = await createOwnerClaim(db, at)
  const late = new Date(at.getTime() + 24 * 3600_000 + 1)
  expect(await ownerClaimValid(db, token, late)).toBe(false)
  expect(await consume(token, 'u1', late)).toBe(false)
  expect(await consume(token, 'u1', new Date(at.getTime() + 23 * 3600_000))).toBe(true)
})

test('tạo lại thì mã cũ hỏng', async () => {
  const old = await createOwnerClaim(db)
  const next = await createOwnerClaim(db)
  expect(await consume(old)).toBe(false)
  expect(await consume(next)).toBe(true)
})

test('đã có chủ: không tạo được mã, mã cũ không dùng được', async () => {
  const token = await createOwnerClaim(db)
  await addOwner()
  await expect(createOwnerClaim(db)).rejects.toBeInstanceOf(OwnerExistsError)
  expect(await ownerClaimValid(db, token)).toBe(false)
  expect(await consume(token)).toBe(false)
})

test('hai lượt song song cùng một mã chỉ một thắng', async () => {
  const token = await createOwnerClaim(db)
  const run = (userId: string) => db.transaction(async (tx) => {
    const won = await consumeOwnerClaim(tx, token, userId)
    if (won) await tx.insert(schema.member).values({ id: `m-${userId}`, organizationId: 'o1', userId, role: 'owner' })
    return won
  })
  expect((await Promise.all([run('u1'), run('u2')])).sort()).toEqual([false, true])
})

test('role ứng dụng không đọc được owner_claim', async () => {
  await createOwnerClaim(db)
  const c = new Client({ connectionString: t.appUrl }); await c.connect()
  try { await expect(c.query('select * from owner_claim')).rejects.toThrow(/permission denied/) } finally { await c.end() }
})
