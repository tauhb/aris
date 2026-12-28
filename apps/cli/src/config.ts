import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { API_KEY_RE } from '@aris/contracts/public-api'
import { CliError, EXIT } from './exit.ts'

const fileOf = (home: string) => join(home, '.config', 'aris', 'config.json')

export async function loadConfig(env: NodeJS.ProcessEnv, home: string): Promise<{ url: string; key: string }> {
  let saved: { url?: string; key?: string } = {}
  try { saved = JSON.parse(await readFile(fileOf(home), 'utf8')) } catch {}
  const url = (env.ARIS_URL ?? saved.url ?? '').replace(/\/+$/, '')
  const key = env.ARIS_API_KEY ?? saved.key ?? ''
  if (!url) throw new CliError('Thiếu địa chỉ aris: đặt ARIS_URL (ví dụ http://localhost:5190) hoặc chạy "aris login --url <địa chỉ>".', EXIT.usage)
  if (!key) throw new CliError('Thiếu khoá API: đặt ARIS_API_KEY hoặc chạy "aris login". Tạo khoá ở Cài đặt → Khoá API.', EXIT.usage)
  if (!API_KEY_RE.test(key)) throw new CliError('Khoá API sai dạng (phải bắt đầu bằng aris_).', EXIT.auth)
  return { url, key }
}

export async function saveConfig(home: string, c: { url: string; key: string }) {
  const f = fileOf(home)
  await mkdir(join(home, '.config', 'aris'), { recursive: true, mode: 0o700 })
  await writeFile(f, JSON.stringify(c, null, 2), { mode: 0o600 })
  await chmod(f, 0o600)
}
