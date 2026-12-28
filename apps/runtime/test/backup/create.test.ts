// N1: một lượt sao lưu. Chương trình ngoài (pg_dump, age, docker, rclone) được thay bằng bản giả; DB là thật.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, runMigrations, schema, type Db } from '@aris/db'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import { createBackup, type BackupConfig } from '../../src/backup/create.ts'
import { checkFiles, readSums } from '../../src/backup/manifest.ts'
import type { Exec } from '../../src/backup/exec.ts'

let t: TestDatabase, db: Db, pool: ReturnType<typeof createDb>['pool'], end: () => Promise<void>, dir: string, calls: string[]
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl, 4); db = s.db; pool = s.pool; end = () => s.pool.end()
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', isPersonal: true, ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: 'khoa-da-goi' })
  await db.insert(schema.space).values({ id: 's2', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await db.insert(schema.computer).values([{ id: 'c1', orgId: 'o1', spaceId: 's1' }, { id: 'c2', orgId: 'o1', spaceId: 's2' }])
})
afterAll(async () => { await end?.(); await t?.drop() })
beforeEach(async () => { dir = mkdtempSync(join(tmpdir(), 'aris-backup-')); calls = []; await db.delete(schema.backupRun) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

// Máy giả: chỉ ổ của c1 tồn tại. Lệnh nào ghi ra tệp thì ghi chính dòng lệnh vào đó.
const fakeExec = (fail?: string): Exec => async (pipeline, o = {}) => {
  const line = pipeline.map((c) => c.join(' ')).join(' | ')
  calls.push(line)
  if (fail && line.includes(fail)) throw new Error(`${fail} hỏng`)
  if (line.startsWith('docker volume ls')) return 'aris-server_runtime-data\naris-home-c1\n'
  if (pipeline[0]![0] === 'pg_dump') writeFileSync(pipeline[0]![pipeline[0]!.indexOf('--file') + 1]!, 'ban ro')
  const age = pipeline.at(-1)!
  if (age[0] === 'age') writeFileSync(age[age.indexOf('-o') + 1]!, line)
  if (o.out) writeFileSync(o.out, line)
  return ''
}
const config = (over: Partial<BackupConfig> = {}): BackupConfig => ({
  db, pool, databaseUrl: t.ownerUrl, dir, recipient: 'age1khoacongkhai', image: 'aris-app:n1', project: 'aris-server',
  version: 'n1', baseUrl: 'http://localhost', homes: true, s3: null, exec: fakeExec(), freeBytes: async () => 1e12, ...over,
})
const rows = () => db.select().from(schema.backupRun)
const sets = () => readdirSync(dir).filter((n) => n.startsWith('aris-')).sort()
const at = (day: number) => new Date(Date.UTC(2027, 0, day, 3))

test('đủ bốn phần, mã hoá bằng khoá công khai, không còn bản rõ; ghi một dòng ok', async () => {
  const res = await createBackup(config(), at(1))
  expect(res.status).toBe('ok')
  const [name] = sets()
  expect(name).toBe('aris-20270101T030000Z')
  expect(readdirSync(join(dir, name!)).sort()).toEqual(['SHA256SUMS', 'db.dump.age', 'home-c1.tar.gz.age', 'manifest.json.age', 'runners.tar.gz.age'])
  expect(calls.filter((c) => c.includes('age -r age1khoacongkhai'))).toHaveLength(4)
  expect(calls.some((c) => c.startsWith('pg_restore --list'))).toBe(true)
  // Kết nối đi qua biến môi trường, không qua tham số lệnh.
  expect(calls.join('\n')).not.toContain('postgres://')
  expect(calls.join('\n')).not.toContain('--password')
  expect(await checkFiles(join(dir, name!), await readSums(join(dir, name!)))).toEqual([])
  const [row] = await rows()
  expect(row).toMatchObject({ status: 'ok', destination: 'local', errorCode: null })
  expect(row!.bytes).toBeGreaterThan(0)
})

test('tắt ổ máy bot thì không chép ổ', async () => {
  await createBackup(config({ homes: false }), at(1))
  expect(readdirSync(join(dir, sets()[0]!)).some((f) => f.startsWith('home-'))).toBe(false)
})

test('pg_dump hỏng: bản cũ còn đủ, không để lại dở dang, ghi failed', async () => {
  await createBackup(config(), at(1))
  const res = await createBackup(config({ exec: fakeExec('pg_dump') }), at(2))
  expect(res).toMatchObject({ status: 'failed', errorCode: 'DUMP_FAILED' })
  expect(readdirSync(dir).sort()).toEqual(['aris-20270101T030000Z'])
  expect((await rows()).map((r) => r.status).sort()).toEqual(['failed', 'ok'])
})

test('không đủ chỗ (1,5 lần bản trước): không ghi gì', async () => {
  await createBackup(config(), at(1))
  const res = await createBackup(config({ freeBytes: async () => 10 }), at(2))
  expect(res).toMatchObject({ status: 'failed', errorCode: 'NO_SPACE' })
  expect(sets()).toHaveLength(1)
})

test('giữ 14 bản; thư mục tên lạ không bị xoá', async () => {
  mkdirSync(join(dir, 'aris-cua-toi'))
  for (let d = 1; d <= 16; d++) await createBackup(config(), at(d))
  const kept = sets().filter((n) => n !== 'aris-cua-toi')
  expect(kept).toHaveLength(14)
  expect(kept[0]).toBe('aris-20270103T030000Z')
  expect(existsSync(join(dir, 'aris-cua-toi'))).toBe(true)
})

test('kho ngoài lỗi: giữ bản tại chỗ, đánh dấu OFFSITE_FAILED; khoá không nằm trong tham số', async () => {
  const s3 = { bucket: 'kho', prefix: 'aris', env: { RCLONE_CONFIG_OFF_SECRET_ACCESS_KEY: 'bi-mat-s3' } }
  const res = await createBackup(config({ s3, exec: fakeExec('rclone copy') }), at(1))
  expect(res).toMatchObject({ status: 'ok', errorCode: 'OFFSITE_FAILED' })
  expect(sets()).toHaveLength(1)
  await createBackup(config({ s3 }), at(2))
  expect(calls.some((c) => c.startsWith('rclone copy') && c.includes('off:kho/aris/aris-20270102T030000Z'))).toBe(true)
  expect(calls.join('\n')).not.toContain('bi-mat-s3')
  expect((await rows()).find((r) => r.status === 'ok' && !r.errorCode)?.destination).toBe('local+s3')
})

test('đang có lượt khác giữ khoá thì bỏ qua; lượt treo cũ được đánh dấu INTERRUPTED', async () => {
  const other = await pool.connect()
  await other.query("select pg_advisory_lock(hashtext('aris_backup'))")
  expect((await createBackup(config(), at(1))).status).toBe('skipped')
  expect(await rows()).toEqual([])
  await other.query("select pg_advisory_unlock(hashtext('aris_backup'))")
  other.release()
  await db.insert(schema.backupRun).values({ id: 'treo', startedAt: at(1), status: 'running' })
  await createBackup(config(), at(2))
  expect((await rows()).find((r) => r.id === 'treo')).toMatchObject({ status: 'failed', errorCode: 'INTERRUPTED' })
})

test('manifest ghi số đếm và khoá thử, không mang giá trị bí mật', async () => {
  let manifest = ''
  const exec: Exec = async (p, o = {}) => { if (p[0]!.at(-1)!.endsWith('manifest.json')) manifest = readFileSync(p[0]!.at(-1)!, 'utf8'); return fakeExec()(p, o) }
  await createBackup(config({ exec }), at(1))
  const m = JSON.parse(manifest)
  expect(m).toMatchObject({ format: 1, version: 'n1', baseUrl: 'http://localhost', counts: { orgs: 1, users: 1 }, keyProbe: { spaceId: 's1', wrappedKey: 'khoa-da-goi' } })
  expect(m.files.map((f: { name: string }) => f.name).sort()).toEqual(['db.dump.age', 'home-c1.tar.gz.age', 'runners.tar.gz.age'])
  expect(manifest).not.toContain(t.ownerUrl)
})
