import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createDb, ownerClaimValid, runMigrations, schema, type Db } from '../src/index.ts'

let t: TestDatabase, db: Db, end: () => Promise<void>
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); db = s.db; end = () => s.pool.end()
})
afterAll(async () => { await end?.(); await t?.drop() })

const run = () => promisify(execFile)(process.execPath, [fileURLToPath(new URL('../src/owner-link-main.ts', import.meta.url))],
  { env: { PATH: process.env.PATH, DATABASE_URL: t.ownerUrl, ARIS_BASE_URL: 'https://aris.test/' } })

test('in đúng một dòng liên kết dùng được', async () => {
  const { stdout } = await run()
  expect(stdout).toMatch(/^https:\/\/aris\.test\/sign-up#claim=[\w-]{43}\n$/)
  expect(await ownerClaimValid(db, stdout.trim().split('=')[1]!)).toBe(true)
})

test('đã có chủ: nói lý do ở stderr, mã thoát 3, không in liên kết', async () => {
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values({ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'owner' })
  await expect(run()).rejects.toMatchObject({ code: 3, stdout: '', stderr: expect.stringContaining('Đã có chủ') })
})
