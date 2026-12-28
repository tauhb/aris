// N1: một lượt sao lưu. Bản rõ duy nhất chạm đĩa là db.dump, xoá ngay sau khi mã hoá.
import { mkdir, readdir, rename, rm, statfs, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { desc, eq, sql } from 'drizzle-orm'
import { schema, type createDb, type Db } from '@aris/db'
import type { Exec } from './exec.ts'
import { checkFiles, fileEntry, readSums, writeSums, type FileEntry, type Manifest } from './manifest.ts'
import { pgEnv } from './pg-env.ts'

export interface BackupConfig {
  db: Db; pool: ReturnType<typeof createDb>['pool']; databaseUrl: string
  dir: string; recipient: string
  /** Image aris-app dùng cho container phụ đọc ổ. */
  image: string; project: string
  version: string; baseUrl: string
  homes: boolean
  s3: { bucket: string; prefix: string; env: Record<string, string> } | null
  exec: Exec
  freeBytes?: (dir: string) => Promise<number>
}
export type BackupResult = { status: 'ok' | 'failed' | 'skipped'; errorCode: string | null; name?: string }

export const BACKUP_NAME = /^aris-\d{8}T\d{6}Z$/
const KEEP = 14
const nameOf = (at: Date) => `aris-${at.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}`
const free = async (dir: string) => { const s = await statfs(dir); return s.bavail * s.bsize }
class StepError extends Error {
  constructor(readonly code: string, cause: unknown) { super((cause as Error)?.message ?? String(cause)) }
}
const step = async <T>(code: string, run: () => Promise<T>): Promise<T> => {
  try { return await run() } catch (e) {
    throw new StepError((e as NodeJS.ErrnoException).code === 'ENOSPC' || /No space left/.test(String((e as Error).message)) ? 'NO_SPACE' : code, e)
  }
}

export async function createBackup(c: BackupConfig, now = new Date()): Promise<BackupResult> {
  // Khoá tư vấn theo phiên trên kết nối giữ riêng: tiến trình chết thì khoá tự nhả.
  const lock = await c.pool.connect()
  lock.on('error', () => {})
  try {
    const got = await lock.query<{ ok: boolean }>("select pg_try_advisory_lock(hashtext('aris_backup')) as ok")
    if (!got.rows[0]?.ok) return { status: 'skipped', errorCode: null }
    try { return await locked(c, now) } finally {
      // Nhả ngay: chỉ đóng kết nối thì máy chủ nhả trễ, lượt kế tiếp bị bỏ qua oan.
      await lock.query("select pg_advisory_unlock(hashtext('aris_backup'))").catch(() => {})
    }
  } finally {
    lock.release(true)
  }
}

async function locked(c: BackupConfig, now: Date): Promise<BackupResult> {
  const { db } = c
  // Giữ được khoá thì dòng còn "running" là của lượt đã chết.
  await db.update(schema.backupRun).set({ status: 'failed', errorCode: 'INTERRUPTED', finishedAt: now }).where(eq(schema.backupRun.status, 'running'))
  const id = crypto.randomUUID()
  await db.insert(schema.backupRun).values({ id, startedAt: now, status: 'running' })
  const name = nameOf(now)
  const partial = join(c.dir, `${name}.partial`)
  try {
    await mkdir(c.dir, { recursive: true, mode: 0o700 })
    for (const stale of (await readdir(c.dir)).filter((n) => n.endsWith('.partial'))) await rm(join(c.dir, stale), { recursive: true, force: true })
    const [previous] = await db.select({ bytes: schema.backupRun.bytes }).from(schema.backupRun).where(eq(schema.backupRun.status, 'ok')).orderBy(desc(schema.backupRun.startedAt)).limit(1)
    const need = previous?.bytes ?? Number((await db.execute(sql`select pg_database_size(current_database()) as n`)).rows[0]!.n)
    if ((await (c.freeBytes ?? free)(c.dir)) < need * 1.5) throw new StepError('NO_SPACE', new Error('đĩa không đủ 1,5 lần bản trước'))
    await mkdir(partial, { mode: 0o700 })
    const { files, manifestSha256 } = await writeSet(c, partial, now)
    await rename(partial, join(c.dir, name))
    const bytes = files.reduce((n, f) => n + f.bytes, 0)
    const offsite = c.s3 ? await sendOffsite(c, name) : null
    await db.update(schema.backupRun).set({ status: 'ok', finishedAt: new Date(), bytes, manifestSha256, destination: offsite === true ? 'local+s3' : 'local', errorCode: offsite === false ? 'OFFSITE_FAILED' : null }).where(eq(schema.backupRun.id, id))
    // Chỉ xoá bản cũ khi bản mới đã xong và kiểm.
    await prune(c.dir)
    if (c.s3 && offsite) await pruneOffsite(c).catch((e) => console.error('[backup] dọn kho ngoài:', (e as Error).message))
    return { status: 'ok', errorCode: offsite === false ? 'OFFSITE_FAILED' : null, name }
  } catch (e) {
    const code = e instanceof StepError ? e.code : 'BACKUP_FAILED'
    console.error(`[backup] ${code}:`, (e as Error).message)
    await rm(partial, { recursive: true, force: true })
    await db.update(schema.backupRun).set({ status: 'failed', finishedAt: new Date(), errorCode: code }).where(eq(schema.backupRun.id, id))
    return { status: 'failed', errorCode: code }
  }
}

async function writeSet(c: BackupConfig, partial: string, now: Date): Promise<{ files: FileEntry[]; manifestSha256: string }> {
  const age = (out: string, input?: string) => ['age', '-r', c.recipient, '-o', out, ...(input ? [input] : [])]
  const names: string[] = []
  const plain = join(partial, 'db.dump')
  await step('DUMP_FAILED', async () => {
    await c.exec([['pg_dump', '--format=custom', '--file', plain]], { env: pgEnv(c.databaseUrl) })
    await c.exec([['pg_restore', '--list', plain]])
  })
  await step('ENCRYPT_FAILED', () => c.exec([age(`${plain}.age`, plain)]))
  await rm(plain, { force: true })
  names.push('db.dump.age')

  // Ổ không gắn sẵn được (sinh lúc chạy): đọc qua container phụ không mạng, gắn chỉ đọc.
  const tar = async (volume: string, path: string, file: string) => {
    await step('VOLUME_FAILED', () => c.exec([['docker', 'run', '--rm', '--log-driver', 'none', '--network', 'none', '--user', '0:0', '-v', `${volume}:/src:ro`, c.image, 'sh', '-c', `if [ -e /src/${path} ]; then tar -czf - --numeric-owner -C /src ${path}; [ $? -le 1 ]; else tar -czf - -T /dev/null; fi`], age(join(partial, file))]))
    names.push(file)
  }
  await tar(`${c.project}_runtime-data`, 'runners', 'runners.tar.gz.age')
  if (c.homes) {
    const volumes = new Set((await step('VOLUME_FAILED', () => c.exec([['docker', 'volume', 'ls', '-q']]))).split('\n'))
    for (const { id } of await c.db.select({ id: schema.computer.id }).from(schema.computer)) {
      if (/^[\w-]+$/.test(id) && volumes.has(`aris-home-${id}`)) await tar(`aris-home-${id}`, '.', `home-${id}.tar.gz.age`)
    }
  }

  const files = await Promise.all(names.map((n) => fileEntry(partial, n)))
  const manifestPlain = join(partial, 'manifest.json')
  await writeFile(manifestPlain, JSON.stringify(await manifestOf(c, files, now), null, 2), { mode: 0o600 })
  await step('ENCRYPT_FAILED', () => c.exec([age(`${manifestPlain}.age`, manifestPlain)]))
  await rm(manifestPlain, { force: true })
  const all = [...files, await fileEntry(partial, 'manifest.json.age')]
  await writeSums(partial, all)
  // Đọc lại từ đĩa: bản vừa ghi phải khớp.
  const problems = await checkFiles(partial, await readSums(partial))
  if (problems.length) throw new StepError('VERIFY_FAILED', new Error(problems.join('; ')))
  return { files: all, manifestSha256: all.at(-1)!.sha256 }
}

async function manifestOf(c: BackupConfig, files: FileEntry[], now: Date): Promise<Manifest> {
  const q = await c.db.execute(sql`select (select count(*) from organization)::int as orgs, (select count(*) from "user")::int as users,
    (select count(*) from bot)::int as bots, (select count(*) from message)::int as messages, (select count(*) from file)::int as files,
    (select count(*) from drizzle.__drizzle_migrations)::int as migrations`)
  const { migrations, ...counts } = q.rows[0] as Record<string, number>
  const [probe] = await c.db.select({ spaceId: schema.spaceKey.spaceId, wrappedKey: schema.spaceKey.wrappedKey }).from(schema.spaceKey).limit(1)
  return { format: 1, version: c.version, baseUrl: c.baseUrl, createdAt: now.toISOString(), migrations: migrations!, files, counts: counts as Manifest['counts'], keyProbe: probe ?? null }
}

const remote = (s3: NonNullable<BackupConfig['s3']>, name = '') => `off:${[s3.bucket, s3.prefix, name].filter(Boolean).join('/')}`

async function sendOffsite(c: BackupConfig, name: string): Promise<boolean> {
  try {
    await c.exec([['rclone', 'copy', join(c.dir, name), remote(c.s3!, name)]], { env: c.s3!.env })
    return true
  } catch (e) {
    console.error('[backup] OFFSITE_FAILED:', (e as Error).message)
    // Bản chép dở không được tính vào 14 bản ngoài.
    await c.exec([['rclone', 'purge', remote(c.s3!, name)]], { env: c.s3!.env }).catch(() => {})
    return false
  }
}

const expired = (names: string[]) => names.filter((n) => BACKUP_NAME.test(n)).sort().reverse().slice(KEEP)

async function prune(dir: string): Promise<void> {
  for (const name of expired(await readdir(dir))) await rm(join(dir, name), { recursive: true, force: true })
}

async function pruneOffsite(c: BackupConfig): Promise<void> {
  const listed = await c.exec([['rclone', 'lsf', '--dirs-only', remote(c.s3!)]], { env: c.s3!.env })
  for (const name of expired(listed.split('\n').map((l) => l.replace(/\/$/, '')))) await c.exec([['rclone', 'purge', remote(c.s3!, name)]], { env: c.s3!.env })
}
