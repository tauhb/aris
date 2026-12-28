// N1: kiểm bản sao lưu trước khi ghi, rồi nạp. Chương trình ngoài được thay bằng bản giả.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { newWrappedSpaceKey } from '@aris/db'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { Exec } from '../../src/backup/exec.ts'
import { fileEntry, writeSums, type Manifest } from '../../src/backup/manifest.ts'
import { checkBackupSet, loadBackupSet, type RestoreConfig } from '../../src/backup/restore.ts'

const master = randomBytes(32)
let dir: string, calls: string[], manifest: Manifest
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'aris-restore-')); calls = []
  for (const n of ['db.dump.age', 'runners.tar.gz.age', 'home-c1.tar.gz.age']) writeFileSync(join(dir, n), `noi dung ${n}`)
  const files = await Promise.all(['db.dump.age', 'runners.tar.gz.age', 'home-c1.tar.gz.age'].map((n) => fileEntry(dir, n)))
  manifest = { format: 1, version: 'n1', baseUrl: 'http://localhost', createdAt: '2027-01-01T03:00:00Z', migrations: 3, files, counts: { orgs: 1, users: 2, bots: 2, messages: 5, files: 1 }, keyProbe: { spaceId: 's1', wrappedKey: newWrappedSpaceKey(master, 's1') } }
  writeFileSync(join(dir, 'manifest.json.age'), 'manifest')
  await writeSums(dir, [...files, await fileEntry(dir, 'manifest.json.age')])
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const fakeExec = (o: { fail?: string; wrongKey?: boolean } = {}): Exec => async (pipeline) => {
  const line = pipeline.map((c) => c.join(' ')).join(' | ')
  calls.push(line)
  if (o.fail && line.includes(o.fail)) throw new Error(`${o.fail} hỏng`)
  if (line.startsWith('age -d') && line.endsWith('manifest.json.age')) {
    if (o.wrongKey) throw new Error('no identity matched')
    return JSON.stringify(manifest)
  }
  const age = pipeline[0]!
  if (age[0] === 'age' && age.includes('-o')) writeFileSync(age[age.indexOf('-o') + 1]!, 'ban ro')
  return ''
}
const config = (over: Partial<RestoreConfig> = {}): RestoreConfig => ({
  setDir: dir, identity: 'AGE-SECRET-KEY-1RIENG', masterKey: master.toString('base64'), databaseUrl: 'postgres://aris:mk@postgres:5432/aris',
  image: 'aris-app:n1', project: 'aris-server', knownMigrations: 3, exec: fakeExec(), migrate: async () => { calls.push('migrate') }, ...over,
})
const writes = () => calls.filter((c) => /pg_restore|psql|docker run/.test(c))

test('bản còn nguyên và đúng bộ khoá: trả manifest, chưa ghi gì; khoá không nằm trong tham số', async () => {
  expect((await checkBackupSet(config())).counts.users).toBe(2)
  expect(writes()).toEqual([])
  expect(calls.join('\n')).not.toContain('AGE-SECRET')
  expect(calls.join('\n')).not.toContain(master.toString('base64'))
})

test('sai khoá giải, sai khoá gốc, tệp đổi, bản mới hơn image: dừng trước khi ghi', async () => {
  await expect(checkBackupSet(config({ exec: fakeExec({ wrongKey: true }) }))).rejects.toThrow(/khoá giải/)
  await expect(checkBackupSet(config({ masterKey: randomBytes(32).toString('base64') }))).rejects.toThrow(/khoá gốc/)
  await expect(checkBackupSet(config({ knownMigrations: 2 }))).rejects.toThrow(/mới hơn/)
  const extra = manifest.files
  manifest.files = extra.map((f) => (f.name === 'runners.tar.gz.age' ? { ...f, sha256: 'a'.repeat(64) } : f))
  await expect(checkBackupSet(config())).rejects.toThrow(/bản kê/)
  manifest.files = extra
  writeFileSync(join(dir, 'db.dump.age'), 'hong')
  await expect(checkBackupSet(config())).rejects.toThrow(/db.dump.age/)
  expect(writes()).toEqual([])
})

test('nạp: vào database phụ rồi mới đổi tên; chép runners và ổ máy bot; đóng việc đang dở', async () => {
  await loadBackupSet(config())
  const at = (re: RegExp) => calls.findIndex((c) => re.test(c))
  expect(at(/create database "?aris_restore/i)).toBeGreaterThanOrEqual(0)
  expect(at(/pg_restore .*--exit-on-error/)).toBeGreaterThan(at(/create database/i))
  expect(at(/rename to "?aris"?/i)).toBeGreaterThan(at(/pg_restore/))
  expect(calls.some((c) => c.includes('aris-server_runtime-data:/dst') && c.includes('--numeric-owner'))).toBe(true)
  expect(calls.some((c) => c.includes('aris-home-c1:/dst'))).toBe(true)
  expect(calls.join('\n')).toContain("update channel_outbox set state = 'failed'")
  expect(at(/backup_run/)).toBeGreaterThan(at(/rename to/i))
  expect(calls.join('\n')).toContain("state = 'skipped'")
  // Bản sao lưu cũ hơn image: lên schema mới sau khi đổi tên, trước khi đóng việc dở.
  expect(at(/^migrate$/)).toBeGreaterThan(at(/rename to/i))
  expect(at(/^migrate$/)).toBeLessThan(at(/backup_run/))
})

test('nạp database lỗi: không đổi tên database đang dùng', async () => {
  await expect(loadBackupSet(config({ exec: fakeExec({ fail: 'pg_restore' }) }))).rejects.toThrow()
  expect(calls.some((c) => /rename to/i.test(c))).toBe(false)
})
