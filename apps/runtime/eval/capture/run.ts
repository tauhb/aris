// Chạy tay trên máy chủ của anh: pnpm --filter @aris/runtime eval:capture --thread <id> --name <tên> [--names "Tên thật=Khách 9"] [--force]
// Cần DATABASE_URL, ARIS_MASTER_KEY, ARIS_DATA_DIR như runtime. Ghi vào packages/evals/replays/_chua-duyet/ (đã gitignore).
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { createDb, parseMasterKey } from '@aris/db'
import { scanLeaks } from '@aris/evals'
import { captureThread } from './capture.ts'

const { values: opt } = parseArgs({ options: { thread: { type: 'string' }, name: { type: 'string' }, names: { type: 'string' }, force: { type: 'boolean', default: false } } })
if (!opt.thread || !opt.name) { console.error('Cần --thread <id> và --name <tên-slug>'); process.exit(2) }
if (!/^[a-z0-9-]+$/.test(opt.name)) { console.error('--name phải là slug [a-z0-9-]'); process.exit(2) }
const need = (k: string) => { const v = process.env[k]; if (!v) { console.error(`Thiếu biến môi trường ${k}`); process.exit(2) } return v }
// --names "Nguyễn Văn A=Khách 9;Trần B=Người 3"
const extraNames = Object.fromEntries((opt.names ?? '').split(';').filter(Boolean).map((p) => p.split('=') as [string, string]))

const { db, pool } = createDb(need('DATABASE_URL'))
try {
  const out = await captureThread({ db, master: parseMasterKey(need('ARIS_MASTER_KEY')), dataDir: need('ARIS_DATA_DIR'), threadId: opt.thread, name: opt.name, extraNames })
  if ('refused' in out) { console.error(`Từ chối: ${out.refused}`); process.exit(1) }
  const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'packages', 'evals', 'replays', '_chua-duyet')
  const file = join(dir, `${opt.name}.replay.json`)
  if (existsSync(file) && !opt.force) { console.error(`${file} đã có; thêm --force để ghi đè`); process.exit(1) }
  mkdirSync(dir, { recursive: true })
  const text = `${JSON.stringify(out.replay, null, 2)}\n`
  writeFileSync(file, text)
  const leaks = scanLeaks(text)
  if (leaks.length) {
    rmSync(file)
    for (const l of leaks) console.error(`còn dấu vết loại ${l.kind} tại vị trí ${l.index}`)
    console.error('Đã xoá tệp vừa ghi. Che thêm bằng --names rồi chạy lại.')
    process.exit(1)
  }
  console.log(`Đã ghi ${file}\nChỗ che: khoá ${out.counts.secrets}, dữ liệu cá nhân ${out.counts.pii}, tên ${out.counts.names}.\nĐọc kỹ tệp rồi chạy: pnpm --filter @aris/runtime eval:approve ${opt.name}`)
} finally { await pool.end() }
