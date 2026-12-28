// N1: manifest và SHA256SUMS của một bản sao lưu.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'

export interface FileEntry { name: string; bytes: number; sha256: string }
export interface Manifest {
  format: 1
  version: string
  baseUrl: string
  createdAt: string
  /** Số migration DB đã chạy. */
  migrations: number
  files: FileEntry[]
  counts: Record<'orgs' | 'users' | 'bots' | 'messages' | 'files', number>
  /** Một khoá space đã gói bằng khoá gốc: thử được khoá gốc trước khi đụng DB đích. */
  keyProbe: { spaceId: string; wrappedKey: string } | null
}

const SUMS = 'SHA256SUMS'
const SAFE_NAME = /^[\w-]+(\.[\w-]+)*$/

export async function fileEntry(dir: string, name: string): Promise<FileEntry> {
  const hash = createHash('sha256')
  await pipeline(createReadStream(join(dir, name)), hash)
  return { name, bytes: (await stat(join(dir, name))).size, sha256: hash.digest('hex') }
}

export async function writeSums(dir: string, files: FileEntry[]): Promise<void> {
  await writeFile(join(dir, SUMS), files.map((f) => `${f.sha256}  ${f.name}\n`).join(''), { mode: 0o600 })
}

export async function readSums(dir: string): Promise<Array<{ name: string; sha256: string }>> {
  return (await readFile(join(dir, SUMS), 'utf8')).split('\n').filter(Boolean).map((line) => {
    const m = /^([0-9a-f]{64}) {2}(.+)$/.exec(line)
    if (!m || !SAFE_NAME.test(m[2]!)) throw new Error('SHA256SUMS có dòng lạ')
    return { sha256: m[1]!, name: m[2]! }
  })
}

/** Trả danh sách chỗ sai: thiếu, thừa hay lệch mã. Rỗng là bản còn nguyên. */
export async function checkFiles(dir: string, sums: Array<{ name: string; sha256: string }>): Promise<string[]> {
  const present = (await readdir(dir)).filter((n) => n !== SUMS)
  const problems = present.filter((n) => !sums.some((s) => s.name === n)).map((n) => `thừa tệp ${n}`)
  for (const s of sums) {
    if (!present.includes(s.name)) problems.push(`thiếu tệp ${s.name}`)
    else if ((await fileEntry(dir, s.name)).sha256 !== s.sha256) problems.push(`tệp ${s.name} đã đổi`)
  }
  return problems
}
