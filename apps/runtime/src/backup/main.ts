// Dịch vụ backup của bản tự cài (N1). `serve`: chạy theo lịch. `run`: một lượt rồi thoát (arisctl backup).
import { readFile } from 'node:fs/promises'
import { desc } from 'drizzle-orm'
import { createDb, parseMasterKey, runMigrations, schema, unwrapSpaceKey, validTimezone } from '@aris/db'
import { createBackup, type BackupConfig } from './create.ts'
import { exec } from './exec.ts'
import { checkBackupSet, loadBackupSet, type RestoreConfig } from './restore.ts'
import { isBackupDue } from './schedule.ts'

function need(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`Thiếu biến môi trường ${name}`)
  return v
}

function s3(): BackupConfig['s3'] {
  const bucket = process.env.ARIS_BACKUP_S3_BUCKET
  if (!bucket) return null
  // rclone đọc cấu hình kho "off" từ biến môi trường: khoá không nằm trong tham số lệnh.
  return {
    bucket, prefix: process.env.ARIS_BACKUP_S3_PREFIX ?? '',
    env: {
      RCLONE_CONFIG_OFF_TYPE: 's3', RCLONE_CONFIG_OFF_PROVIDER: 'Other',
      RCLONE_CONFIG_OFF_ENDPOINT: process.env.ARIS_BACKUP_S3_ENDPOINT ?? '',
      RCLONE_CONFIG_OFF_REGION: process.env.ARIS_BACKUP_S3_REGION ?? '',
      RCLONE_CONFIG_OFF_ACCESS_KEY_ID: need('ARIS_BACKUP_S3_ACCESS_KEY_ID'),
      RCLONE_CONFIG_OFF_SECRET_ACCESS_KEY: need('ARIS_BACKUP_S3_SECRET_ACCESS_KEY'),
      RCLONE_CONFIG: '/dev/null',
    },
  }
}

function backupConfig(): BackupConfig {
  const databaseUrl = need('DATABASE_URL')
  const { db, pool } = createDb(databaseUrl)
  return {
    db, pool, databaseUrl, exec,
    dir: process.env.ARIS_BACKUP_DIR ?? '/backups',
    recipient: need('ARIS_BACKUP_RECIPIENT'),
    image: need('ARIS_IMAGE'),
    project: process.env.ARIS_PROJECT ?? 'aris-server',
    version: need('ARIS_VERSION'),
    baseUrl: need('ARIS_BASE_URL'),
    homes: process.env.ARIS_BACKUP_HOMES !== '0',
    s3: s3(),
  }
}

/** Bộ khoá khôi phục đi qua stdin: không nằm trong tham số lệnh hay biến môi trường của container. */
async function recoveryKit(): Promise<{ identity: string; masterKey: string }> {
  let text = ''
  for await (const chunk of process.stdin) text += chunk
  const value = (name: string) => new RegExp(`^${name}=(.+)$`, 'm').exec(text)?.[1]?.trim()
  const identity = value('ARIS_BACKUP_IDENTITY') ?? '', masterKey = value('ARIS_MASTER_KEY')
  if (!masterKey) throw new Error('bộ khoá thiếu ARIS_MASTER_KEY')
  return { identity, masterKey }
}

/** `check`: kiểm bản ở /restore, chưa ghi gì. `load`: nạp. `check-key`: khoá gốc có mở được database đang có không. */
async function restore(step: string): Promise<void> {
  const databaseUrl = need('DATABASE_URL')
  const kit = await recoveryKit()
  const count = async (sql: string) => {
    const { db, pool } = createDb(databaseUrl, 1)
    try { return (await db.execute(sql)).rows as Array<Record<string, unknown>> } finally { await pool.end() }
  }
  // Người gọi đọc sẵn một dòng space_key: thử khoá trước khi đổi bất cứ gì ở database.
  if (step === 'check-key') {
    const [spaceId, wrappedKey] = process.argv.slice(4)
    if (spaceId && wrappedKey) unwrapSpaceKey(parseMasterKey(kit.masterKey), wrappedKey, spaceId)
    return
  }
  if (!kit.identity) throw new Error('bộ khoá thiếu ARIS_BACKUP_IDENTITY')
  const journal = JSON.parse(await readFile(new URL('../../../../packages/db/drizzle/meta/_journal.json', import.meta.url), 'utf8')) as { entries: unknown[] }
  const config: RestoreConfig = {
    setDir: '/restore', identity: kit.identity, masterKey: kit.masterKey, databaseUrl, exec,
    image: need('ARIS_IMAGE'), project: process.env.ARIS_PROJECT ?? 'aris-server', knownMigrations: journal.entries.length,
    migrate: () => runMigrations(databaseUrl),
  }
  if (step === 'check') {
    const m = await checkBackupSet(config)
    const [org] = await count('select count(*)::int as n from organization')
    console.log([`target_orgs=${org!.n}`, `version=${m.version}`, `base_url=${m.baseUrl}`, `created_at=${m.createdAt}`,
      `counts=công ty ${m.counts.orgs}, người ${m.counts.users}, bot ${m.counts.bots}, tin ${m.counts.messages}, tệp ${m.counts.files}`].join('\n'))
  } else if (step === 'load') {
    await loadBackupSet(config)
    const [n] = await count('select (select count(*) from organization)::int as orgs, (select count(*) from "user")::int as users, (select count(*) from bot)::int as bots, (select count(*) from message)::int as messages, (select count(*) from file)::int as files')
    console.log(`đã nạp: công ty ${n!.orgs}, người ${n!.users}, bot ${n!.bots}, tin ${n!.messages}, tệp ${n!.files}`)
  } else throw new Error('dùng: restore check|load|check-key')
}

async function tick(config: BackupConfig, tz: string): Promise<void> {
  const { db } = config
  // Chưa có chủ thì chưa có gì để giữ; nhận quyền chủ xong là có bản đầu tiên.
  if (!(await db.select({ id: schema.organization.id }).from(schema.organization).limit(1)).length) return
  const [last] = await db.select({ at: schema.backupRun.startedAt }).from(schema.backupRun).orderBy(desc(schema.backupRun.startedAt)).limit(1)
  if (isBackupDue(last?.at ?? null, new Date(), tz)) await createBackup(config)
}

const command = process.argv[2]
if (command === 'restore') {
  await restore(process.argv[3] ?? '')
} else if (command === 'run') {
  const config = backupConfig()
  const result = await createBackup(config)
  console.log(result.status === 'ok' ? `đã sao lưu: ${result.name}${result.errorCode ? ` (${result.errorCode})` : ''}` : result.status === 'skipped' ? 'đang có lượt sao lưu khác: bỏ qua' : `sao lưu lỗi: ${result.errorCode}`)
  await config.pool.end()
  // Bỏ qua cũng là chưa có bản mới: người gọi (kể cả --stop) phải biết.
  process.exitCode = result.status === 'ok' ? 0 : result.status === 'skipped' ? 3 : 1
} else if (command === 'serve') {
  const config = backupConfig()
  let tz = process.env.ARIS_TIMEZONE ?? ''
  if (!tz || !validTimezone(tz)) { console.warn('[backup] ARIS_TIMEZONE thiếu hoặc sai: 03:00 tính theo UTC'); tz = 'UTC' }
  let busy = false
  const run = () => {
    if (busy) return
    busy = true
    void tick(config, tz).catch((e) => console.error('[backup]', (e as Error).message)).finally(() => { busy = false })
  }
  setInterval(run, 60_000)
  run()
  console.log(`[backup] chờ 03:00 (${tz})`)
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => process.exit(0))
} else {
  console.error('dùng: main.ts serve | run | restore check|load|check-key')
  process.exit(2)
}
