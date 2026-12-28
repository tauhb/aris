import { randomBytes } from 'node:crypto'
import { Client, escapeIdentifier } from 'pg'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { ensureAppRole } from '../src/app-role.ts'

// Role tên ngẫu nhiên: không đụng mật khẩu aris_app của Postgres test (phiên khác dùng chung).
const role = `aris_t_${randomBytes(6).toString('hex')}`
let t: TestDatabase
beforeAll(async () => { t = await createTestDatabase() })
const sql = async (url: string, q: string) => {
  const c = new Client({ connectionString: url }); await c.connect()
  try { return (await c.query(q)).rows } finally { await c.end() }
}
const urlOf = (user: string, password: string) => { const u = new URL(t.ownerUrl); u.username = user; u.password = encodeURIComponent(password); return u.toString() }
afterAll(async () => { await sql(t.ownerUrl, `DROP ROLE IF EXISTS ${escapeIdentifier(role)}`); await t.drop() })

test('tạo role đăng nhập được, không bỏ qua RLS; chạy lại với mật khẩu mới thì đổi mật khẩu', async () => {
  const first = `a'b\\c ${randomBytes(8).toString('hex')}`, second = `moi-${randomBytes(8).toString('hex')}`
  await ensureAppRole(t.ownerUrl, urlOf(role, first))
  expect(await sql(urlOf(role, first), 'select current_user as u, rolsuper, rolbypassrls, rolcreaterole from pg_roles where rolname = current_user')).toEqual([{ u: role, rolsuper: false, rolbypassrls: false, rolcreaterole: false }])
  await ensureAppRole(t.ownerUrl, urlOf(role, second))
  await expect(sql(urlOf(role, second), 'select 1 as x')).resolves.toEqual([{ x: 1 }])
})

test('từ chối mật khẩu trống và role trùng chủ cơ sở dữ liệu', async () => {
  await expect(ensureAppRole(t.ownerUrl, urlOf(role, ''))).rejects.toThrow(/mật khẩu/)
  await expect(ensureAppRole(t.ownerUrl, t.ownerUrl)).rejects.toThrow(/khác/)
})
