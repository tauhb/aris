import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

const ZSTD = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

/** Gộp mọi tệp dưới `dir` thành văn bản. Session dsh là nhiều khung zstd nối nhau nên giải từng khung. */
export function sessionText(dir: string): string {
  let all = ''
  for (const n of readdirSync(dir)) {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) { all += sessionText(p); continue }
    const raw = readFileSync(p)
    all += raw.toString('utf8')
    for (let i = raw.indexOf(ZSTD); i !== -1; i = raw.indexOf(ZSTD, i + 1)) {
      try { all += zstdDecompressSync(raw.subarray(i)).toString('utf8') } catch { /* trùng magic giữa dữ liệu */ }
    }
  }
  return all
}
