import pg from 'pg'
import { expect, test } from 'vitest'
import { createTestDatabase } from '../src/index.ts'

test('tạo database riêng; role aris_app đăng nhập được và không bypass RLS', async () => {
  const db = await createTestDatabase()
  const app = new pg.Client({ connectionString: db.appUrl })
  await app.connect()
  const { rows } = await app.query(`select current_user as u, rolbypassrls as b from pg_roles where rolname = current_user`)
  expect(rows[0]).toEqual({ u: 'aris_app', b: false })
  await app.end()
  await db.drop()
}, 120_000)
