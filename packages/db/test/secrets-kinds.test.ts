import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, deleteSecret, listSecrets, newWrappedSpaceKey, revealSecretById, normalizeOrigin, originAllowed, putSecret, runMigrations, schema, secretValuesForBot, useSecret, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }, { id: 'o2', name: 'O2', slug: 'o2' }])
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'B', ownerId: 'u1' }])
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await sys.insert(schema.spaceKey).values([{ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') }, { spaceId: 's2', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's2') }])
  await sys.insert(schema.bot).values([{ id: 'bA', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'A' }, { id: 'bB', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'B' }])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

const put = (input: Record<string, unknown>) => sys.transaction((tx) => putSecret(tx, master, { spaceId: 's1', createdBy: 'u1', value: 'gia-tri-dai', ...input } as Parameters<typeof putSecret>[2]))

test('normalizeOrigin', () => {
  expect(normalizeOrigin('https://a.vn:443')).toBe('https://a.vn')
  expect(normalizeOrigin('https://A.vn:8443')).toBe('https://a.vn:8443')
  expect(normalizeOrigin('https://a.vn/')).toBe('https://a.vn')
  expect(normalizeOrigin('http://a.vn')).toBeNull()
  expect(normalizeOrigin('https://a.vn/path')).toBeNull()
  expect(normalizeOrigin('https://a.vn?x=1')).toBeNull()
  expect(normalizeOrigin('https://*.a.vn')).toBe('https://*.a.vn')
  expect(normalizeOrigin('https://x*.a.vn')).toBeNull()
  expect(normalizeOrigin('https://u:p@a.vn')).toBeNull()
})

test('originAllowed', () => {
  expect(originAllowed(['https://*.a.vn'], 'https://x.a.vn/p')).toBe(true)
  expect(originAllowed(['https://*.a.vn'], 'https://a.vn/p')).toBe(false)
  expect(originAllowed(['https://a.vn'], 'https://a.vn.evil.com/')).toBe(false)
  expect(originAllowed(['https://a.vn'], 'https://a.vn:443/x')).toBe(true)
  expect(originAllowed(['https://a.vn'], 'https://a.vn:8443/x')).toBe(false)
  expect(originAllowed(['https://a.vn'], 'http://a.vn/x')).toBe(false)
  expect(originAllowed([], 'https://a.vn')).toBe(false)
})

test('putSecret kiểm theo kiểu và giới hạn', async () => {
  await expect(put({ name: 'tok', kind: 'bearer' })).rejects.toThrow(/origin/)
  await expect(put({ name: 'tok', kind: 'bearer', origins: ['http://a.vn'] })).rejects.toThrow(/origin/)
  await expect(put({ name: 'hdr', kind: 'header', origins: ['https://a.vn'] })).rejects.toThrow(/header/)
  await expect(put({ name: 'ev', kind: 'env' })).rejects.toThrow(/env/)
  await expect(put({ name: 'ngan', value: 'abc' })).rejects.toThrow(/4 ký tự/)
  await expect(put({ name: 'to', value: 'x'.repeat(16 * 1024 + 1) })).rejects.toThrow(/16 KiB/)
  const fields = Array.from({ length: 9 }, (_, i) => ({ label: `f${i}`, value: `gia-tri-${i}` }))
  await expect(put({ name: 'lg', kind: 'login', origins: ['https://a.vn'], fields })).rejects.toThrow(/8 trường/)
  const ok = await put({ name: 'lg', kind: 'login', origins: ['https://A.vn:443'], value: undefined, fields: fields.slice(0, 2) })
  const [row] = await sys.select().from(schema.secret).where((await import('drizzle-orm')).eq(schema.secret.id, ok.id))
  expect(row.origins).toEqual(['https://a.vn'])
  expect(row.fields).not.toContain('gia-tri-0')
})

test('tối đa 100 bí mật mỗi space', async () => {
  for (let i = 0; i < 100; i++) await sys.transaction((tx) => putSecret(tx, master, { spaceId: 's2', name: `k${i}`, value: 'gia-tri', createdBy: 'u1' }))
  await expect(sys.transaction((tx) => putSecret(tx, master, { spaceId: 's2', name: 'k100', value: 'gia-tri', createdBy: 'u1' }))).rejects.toThrow(/100/)
  // Thay bí mật đã có vẫn được.
  await sys.transaction((tx) => putSecret(tx, master, { spaceId: 's2', name: 'k5', value: 'moi-hon', createdBy: 'u1' }))
})

test('useSecret theo phạm vi bot; secretValuesForBot gồm trường login', async () => {
  await put({ name: 'rieng-a', kind: 'bearer', origins: ['https://api.a.vn'], botId: 'bA', value: 'TOKEN-A-123' })
  await put({ name: 'chung', kind: 'env', envName: 'API_KEY', value: 'ENV-CHUNG-1' })
  const a = await sys.transaction((tx) => useSecret(tx, master, { spaceId: 's1', botId: 'bA', name: 'rieng-a' }))
  expect(a).toMatchObject({ name: 'rieng-a', kind: 'bearer', value: 'TOKEN-A-123', origins: ['https://api.a.vn'] })
  expect(await sys.transaction((tx) => useSecret(tx, master, { spaceId: 's1', botId: 'bB', name: 'rieng-a' }))).toBeNull()
  expect(await sys.transaction((tx) => useSecret(tx, master, { spaceId: 's1', botId: 'bB', name: 'chung' }))).toMatchObject({ envName: 'API_KEY', value: 'ENV-CHUNG-1' })
  const lg = await sys.transaction((tx) => useSecret(tx, master, { spaceId: 's1', botId: 'bB', name: 'lg' }))
  expect(lg?.fields?.map((f) => f.value)).toEqual(['gia-tri-0', 'gia-tri-1'])
  const vb = await sys.transaction((tx) => secretValuesForBot(tx, master, { spaceId: 's1', botId: 'bB' }))
  const vals = vb.map((x) => x.value)
  expect(vals).toEqual(expect.arrayContaining(['ENV-CHUNG-1', 'gia-tri-0', 'gia-tri-1']))
  expect(vals).not.toContain('TOKEN-A-123')
  expect((await sys.transaction((tx) => secretValuesForBot(tx, master, { spaceId: 's1', botId: 'bA' }))).map((x) => x.value)).toContain('TOKEN-A-123')
})

test('login có trường mã 2 lớp: chuẩn hoá otpauth thành base32, tối đa một trường, từ chối hotp', async () => {
  const base = { kind: 'login', origins: ['https://a.vn'], value: undefined }
  const otp = 'otpauth://totp/A:an?secret=jbsw y3dp ehpk 3pxp&algorithm=SHA256&digits=8&period=60&issuer=A'
  const ok = await put({ ...base, name: 'lg-2fa', fields: [{ label: 'Tên đăng nhập', value: 'an-dang-nhap' }, { label: 'Mã 2 lớp', type: 'totp', value: otp }] })
  const s = await sys.transaction((tx) => useSecret(tx, master, { spaceId: 's1', botId: 'bA', name: 'lg-2fa' }))
  expect(s?.fields?.[0]).toEqual({ label: 'Tên đăng nhập', value: 'an-dang-nhap' })
  expect(s?.fields?.[1]).toEqual({ label: 'Mã 2 lớp', type: 'totp', value: 'JBSWY3DPEHPK3PXP', totp: { algorithm: 'SHA256', digits: 8, period: 60 } })
  const [row] = await sys.select().from(schema.secret).where(eq(schema.secret.id, ok.id))
  expect(row.hasTotp).toBe(true)
  const meta = await sys.transaction((tx) => listSecrets(tx, { spaceId: 's1' }))
  expect(meta.find((m) => m.name === 'lg-2fa')?.hasTotp).toBe(true)
  expect(meta.find((m) => m.name === 'lg')?.hasTotp).toBe(false)
  const vals = (await sys.transaction((tx) => secretValuesForBot(tx, master, { spaceId: 's1', botId: 'bA' }))).map((x) => x.value)
  expect(vals).toContain('JBSWY3DPEHPK3PXP')

  const two = [{ label: 'Mã A', type: 'totp', value: 'JBSWY3DPEHPK3PXP' }, { label: 'Mã B', type: 'totp', value: 'JBSWY3DPEHPK3PXP' }]
  await expect(put({ ...base, name: 'lg-hai', fields: two })).rejects.toThrow('mỗi bí mật đăng nhập chỉ có một trường mã 2 lớp')
  await expect(put({ ...base, name: 'lg-hotp', fields: [{ label: 'Mã 2 lớp', type: 'totp', value: 'otpauth://hotp/X?secret=JBSWY3DPEHPK3PXP&counter=1' }] }))
    .rejects.toThrow('Mã kiểu bộ đếm không dùng chung được với app của bạn')
})

test('RLS cho secret_access', async () => {
  const [s] = await sys.select({ id: schema.secret.id }).from(schema.secret).limit(1)
  await withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => tx.insert(schema.secretAccess).values({ orgId: 'o1', spaceId: 's1', secretId: s.id, userId: 'u1' }))
  expect(await withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => tx.select().from(schema.secretAccess))).toHaveLength(1)
  expect(await withTenant(app, { userId: 'u2', orgId: 'o2' }, (tx) => tx.select().from(schema.secretAccess))).toHaveLength(0)
  await expect(withTenant(app, { userId: 'u2', orgId: 'o2' }, (tx) => tx.insert(schema.secretAccess).values({ orgId: 'o1', spaceId: 's1', secretId: s.id, userId: 'u2' }))).rejects.toThrow()
})

test('xoá bí mật vẫn giữ nhật ký xem, kèm tên bí mật', async () => {
  const s = await put({ name: 'nhat-ky/xem', value: 'GIA-TRI-NHAT-KY' })
  const r = await sys.transaction((tx) => revealSecretById(tx, master, { id: s.id, userId: 'u1' }))
  expect(r?.value).toBe('GIA-TRI-NHAT-KY')
  await sys.transaction((tx) => deleteSecret(tx, { id: s.id }))
  const rows = await sys.select().from(schema.secretAccess).where(eq(schema.secretAccess.secretName, 'nhat-ky/xem'))
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ secretId: null, userId: 'u1', action: 'reveal' })
})
