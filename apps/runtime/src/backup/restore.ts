// N1: khôi phục. Kiểm hết mọi thứ trước khi ghi; database nạp vào chỗ phụ rồi mới đổi tên.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseMasterKey, unwrapSpaceKey } from '@aris/db'
import type { Exec } from './exec.ts'
import { checkFiles, readSums, type Manifest } from './manifest.ts'
import { pgEnv } from './pg-env.ts'

export interface RestoreConfig {
  setDir: string
  /** Khoá giải age và khoá gốc, lấy từ bộ khoá khôi phục. */
  identity: string; masterKey: string
  databaseUrl: string; image: string; project: string
  /** Số migration image này biết (meta/_journal.json). */
  knownMigrations: number
  /** Đưa database vừa nạp lên schema của image này: bản sao lưu có thể từ bản Aris cũ hơn. */
  migrate: () => Promise<void>
  exec: Exec
}

/** Khoá giải chỉ chạm đĩa của container, trong thư mục tạm, rồi xoá. */
async function withIdentity<T>(c: RestoreConfig, run: (idFile: string, tmp: string) => Promise<T>): Promise<T> {
  const tmp = await mkdtemp(join(tmpdir(), 'aris-restore-'))
  try {
    const idFile = join(tmp, 'identity')
    await writeFile(idFile, `${c.identity}\n`, { mode: 0o600 })
    return await run(idFile, tmp)
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}

async function readManifest(c: RestoreConfig, idFile: string): Promise<Manifest> {
  let text: string
  try { text = await c.exec([['age', '-d', '-i', idFile, join(c.setDir, 'manifest.json.age')]]) } catch (e) {
    throw new Error(`không giải được bản sao lưu: sai khoá giải trong bộ khoá? (${(e as Error).message})`)
  }
  return JSON.parse(text) as Manifest
}

export async function checkBackupSet(c: RestoreConfig): Promise<Manifest> {
  const problems = await checkFiles(c.setDir, await readSums(c.setDir))
  if (problems.length) throw new Error(`bản sao lưu hỏng: ${problems.join('; ')}. Thử bản trước đó.`)
  return withIdentity(c, async (idFile) => {
    const manifest = await readManifest(c, idFile)
    if (manifest.format !== 1) throw new Error('bản sao lưu dạng lạ: cần bản Aris mới hơn')
    // SHA256SUMS là tệp rõ; danh sách trong manifest (đã mã hoá) mới là bản đúng.
    const sums = await readSums(c.setDir)
    const listed = new Map(sums.map((f) => [f.name, f.sha256]))
    const wrong = manifest.files.filter((f) => listed.get(f.name) !== f.sha256).map((f) => f.name)
    if (wrong.length || !manifest.files.some((f) => f.name === 'db.dump.age')) throw new Error(`bản sao lưu hỏng: thiếu hoặc khác bản kê (${wrong.join(', ') || 'db.dump.age'})`)
    if (manifest.migrations > c.knownMigrations) throw new Error('bản sao lưu mới hơn bản Aris đang cài: cài bản mới hơn rồi khôi phục')
    if (manifest.keyProbe) {
      try { unwrapSpaceKey(parseMasterKey(c.masterKey), manifest.keyProbe.wrappedKey, manifest.keyProbe.spaceId) } catch {
        throw new Error('khoá gốc trong bộ khoá không mở được dữ liệu của bản sao lưu này')
      }
    }
    return manifest
  })
}

export const UNFINISHED = [
  "delete from backup_run where status = 'running'",
  "update notification_delivery set state = 'skipped' where state = 'pending' and channel <> 'in_app'",
  "update channel_outbox set state = 'failed', last_error = 'restored' where state = 'queued'",
  // Lượt khách đang gom hay đang làm lúc sao lưu: máy cũ có thể đã trả lời sau đó, nên không chạy lại mà chuyển người xem.
  // Hội thoại đang bị giới hạn (limited) cũng vậy; phòng nhiều bot thì cả phòng cần người, như khi chạy bình thường.
  `insert into channel_handoff (id, org_id, channel_id, thread_id, reason, source)
    select gen_random_uuid()::text, org_id, channel_id, id, 'stale', 'system' from channel_thread where state in ('bot', 'limited') and (turn_due_at is not null or turn_started_at is not null)
    on conflict do nothing`,
  `update channel_thread set state = 'needs_human' where state in ('bot', 'limited') and (turn_due_at is not null or turn_started_at is not null
    or room_id in (select room_id from channel_thread where room_id is not null and state in ('bot', 'limited') and (turn_due_at is not null or turn_started_at is not null)))`,
  'update channel_thread set turn_due_at = null, turn_started_at = null, turn_first_at = null where turn_due_at is not null or turn_started_at is not null or turn_first_at is not null',
  "update group_route set status = 'cancelled' where status = 'pending'",
  "update approval_decision set verdict = 'deny', source = 'cancelled' where verdict = 'allow' and parked_at is not null and applied_at is null",
  "update run set status = 'cancelled', ended_at = now(), parked_since = null where status = 'parked'",
  // Chỗ giữ tiền của lời gọi model đang chạy lúc chụp: lời gọi đó không còn.
  'delete from budget_hold',
  "update run set status = 'failed', ended_at = now(), error = jsonb_build_object('message', 'Máy chủ đã khôi phục từ bản sao lưu; lượt này không chạy tiếp.') where status in ('queued', 'running', 'waiting')",
  "update bot_message set finished_at = coalesce(finished_at, now()), result_status = coalesce(result_status, 'cancelled'), delivered_run_id = coalesce(delivered_run_id, from_run_id) where kind = 'ask' and delivered_run_id is null",
  "update routine_run set status = 'failed' where status in ('queued', 'running')",
  // Workflow: huỷ cả cây khi trong cây có thứ sẽ tự chạy tiếp: lần chạy đang làm, bước đợi bot hay thử lại, phê duyệt đã có quyết định,
  // đợi thư trả lời (thư đến sau bản sao lưu máy cũ có thể đã xử lý),
  // hoặc cha đợi con mà không còn con nào sống (lưới an toàn sẽ đánh thức nó). Cây chỉ đợi người (duyệt, liên kết) hay tới giờ thì giữ.
  // Con còn giữ (`held`, Lặp chưa nhả) không tự chạy.
  `with dead as (
    select id from workflow_run where coalesce(root_run_id, id) in (
      select coalesce(r.root_run_id, r.id) from workflow_run r where r.status = 'running' or (r.status = 'queued' and not r.held)
        or (r.status = 'waiting' and exists (select 1 from workflow_step_run s where s.run_id = r.id and s.status = 'waiting' and (
          s.wait_reason in ('bot', 'retry', 'email')
          or exists (select 1 from workflow_approval a where a.step_run_id = s.id and a.decision is not null)
          or (s.wait_reason = 'children' and not exists (select 1 from workflow_run kid where kid.parent_run_id = s.run_id and kid.parent_step_id = s.step_id
            and kid.status not in ('succeeded', 'failed', 'cancelled') and not (kid.held and kid.status = 'queued')))))))
  ), steps as (
    update workflow_step_run set status = 'cancelled', wait_reason = null, due_at = null, ended_at = now() where status in ('running', 'waiting') and run_id in (select id from dead) returning id
  ), approvals as (
    update workflow_approval set closed_reason = 'cancelled' where decision is null and closed_reason is null and step_run_id in (select id from steps) returning 1
  )
  update workflow_run set status = 'cancelled', ended_at = now() where status in ('queued', 'running', 'waiting') and id in (select id from dead)`,
  // Sự kiện còn chờ phát lúc sao lưu: máy cũ đã phát rồi.
  'update workflow_event set dispatched_at = now() where dispatched_at is null',
  'update data_table_event set dispatched_at = now() where dispatched_at is null',
]

export async function loadBackupSet(c: RestoreConfig): Promise<Manifest> {
  const manifest = await checkBackupSet(c)
  const env = pgEnv(c.databaseUrl)
  const target = env.PGDATABASE!
  if (!/^\w+$/.test(target)) throw new Error('tên database lạ')
  const psql = (database: string, sql: string) => c.exec([['psql', '--no-psqlrc', '--quiet', '--set', 'ON_ERROR_STOP=1', '--dbname', database, '--command', sql]], { env })
  await withIdentity(c, async (idFile, tmp) => {
    const dump = join(tmp, 'db.dump')
    await c.exec([['age', '-d', '-i', idFile, '-o', dump, join(c.setDir, 'db.dump.age')]])
    // Nạp hỏng thì database đang dùng còn nguyên.
    await psql('postgres', `drop database if exists ${target}_restore with (force)`)
    await psql('postgres', `create database ${target}_restore`)
    await c.exec([['pg_restore', '--exit-on-error', '--dbname', `${target}_restore`, dump]], { env })
    await psql('postgres', `drop database if exists ${target}_old with (force)`)
    await psql('postgres', `select pg_terminate_backend(pid) from pg_stat_activity where datname = '${target}' and pid <> pg_backend_pid()`)
    // Hai lệnh đổi tên trong một lần gọi là một giao dịch: không có lúc nào thiếu database.
    await psql('postgres', `alter database ${target} rename to ${target}_old; alter database ${target}_restore rename to ${target}`)
    await psql('postgres', `drop database ${target}_old with (force)`)

    for (const { name } of manifest.files) {
      const home = /^home-([\w-]+)\.tar\.gz\.age$/.exec(name)
      const volume = name === 'runners.tar.gz.age' ? `${c.project}_runtime-data` : home ? `aris-home-${home[1]}` : null
      if (!volume) continue
      // Giữ uid số: uid chủ thư mục là ranh giới giữa các space.
      const clear = home ? 'find /dst -mindepth 1 -delete' : 'rm -rf /dst/runners'
      await c.exec([['age', '-d', '-i', idFile, join(c.setDir, name)],
        ['docker', 'run', '--rm', '--interactive', '--network', 'none', '--user', '0:0', '-v', `${volume}:/dst`, c.image, 'sh', '-c', `${clear} && tar -xzpf - --numeric-owner -C /dst`]])
    }
  })
  // UNFINISHED viết theo schema của image này.
  await c.migrate()
  // Việc dở và thứ chờ gửi lúc chụp: máy cũ có thể đã làm xong, máy mới không làm lại.
  for (const sql of UNFINISHED) await psql(target, sql)
  return manifest
}
