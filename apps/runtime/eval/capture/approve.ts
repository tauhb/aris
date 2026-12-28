// Duyệt tệp phát lại: pnpm --filter @aris/runtime eval:approve <tên>
// Anh đọc tệp trong packages/evals/replays/_chua-duyet/ rồi mới chạy lệnh này.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { scanLeaks, sealReplay, type ReplayFile } from '@aris/evals'

export function approveFile(inPath: string, outDir: string): { ok: true; path: string } | { ok: false; errors: string[] } {
  const r = JSON.parse(readFileSync(inPath, 'utf8')) as ReplayFile
  const { reviewed: _r, ...content } = r
  const errors = scanLeaks(JSON.stringify(content)).map((l) => `rò rỉ loại ${l.kind} tại vị trí ${l.index} của tệp`)
  if (errors.length) return { ok: false, errors }
  mkdirSync(outDir, { recursive: true })
  const path = join(outDir, `${basename(inPath).replace(/\.replay\.json$/, '')}.replay.json`)
  writeFileSync(path, `${JSON.stringify(sealReplay(r), null, 2)}\n`)
  return { ok: true, path }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const name = process.argv[2]
  if (!name || !/^[a-z0-9-]+$/.test(name)) { console.error('Dùng: eval:approve <tên-slug>'); process.exit(2) }
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'packages', 'evals', 'replays')
  const from = join(root, '_chua-duyet', `${name}.replay.json`)
  if (!existsSync(from)) { console.error(`Không thấy ${from}`); process.exit(1) }
  const res = approveFile(from, root)
  if (!res.ok) { for (const e of res.errors) console.error(e); process.exit(1) }
  rmSync(from)
  console.log(`Đã duyệt: ${res.path}\nGit add tệp này rồi commit.`)
}
