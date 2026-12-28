/** Kết nối cho pg_dump, pg_restore qua biến môi trường: mật khẩu không nằm trong tham số lệnh. */
export function pgEnv(databaseUrl: string): Record<string, string> {
  const u = new URL(databaseUrl)
  return { PGHOST: u.hostname, PGPORT: u.port || '5432', PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password), PGDATABASE: u.pathname.slice(1) }
}
