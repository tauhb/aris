import { Client, escapeIdentifier, escapeLiteral } from 'pg'

/** Tạo (hoặc đặt lại mật khẩu) role ứng dụng theo APP_DATABASE_URL. Role này không bỏ qua RLS. Chạy lại được. */
export async function ensureAppRole(ownerUrl: string, appUrl: string): Promise<void> {
  const url = new URL(appUrl)
  const name = decodeURIComponent(url.username), password = decodeURIComponent(url.password)
  if (!password) throw new Error('APP_DATABASE_URL thiếu mật khẩu')
  if (!name || name === decodeURIComponent(new URL(ownerUrl).username)) throw new Error('role ứng dụng phải khác role chủ cơ sở dữ liệu')
  const c = new Client({ connectionString: ownerUrl })
  await c.connect()
  try {
    const role = escapeIdentifier(name)
    if (!(await c.query('select 1 from pg_roles where rolname = $1', [name])).rowCount) await c.query(`CREATE ROLE ${role}`)
    await c.query(`ALTER ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD ${escapeLiteral(password)}`)
  } finally { await c.end() }
}
