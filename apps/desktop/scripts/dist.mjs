// Đóng gói: bắt buộc ARIS_DESKTOP_SERVER (địa chỉ máy chủ aris gắn vào gói, cũng là nguồn cập nhật duy nhất).
// `pnpm dist:dev` (cờ --dev) mới đóng gói với http://localhost:5190.
import { spawnSync } from 'node:child_process'

const dev = process.argv.includes('--dev')
const server = (dev ? 'http://localhost:5190' : process.env.ARIS_DESKTOP_SERVER ?? '').trim().replace(/\/+$/, '')
if (!server) {
  console.error('Thiếu ARIS_DESKTOP_SERVER (ví dụ https://aris.congtya.vn). Muốn đóng gói thử với localhost thì chạy: pnpm dist:dev')
  process.exit(1)
}
let u
try { u = new URL(server) } catch {}
const local = u && u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname)
if (!u || u.origin !== server || !(u.protocol === 'https:' || local)) {
  console.error(`ARIS_DESKTOP_SERVER không hợp lệ: ${server} (cần https://<tên miền>, không đường dẫn)`)
  process.exit(1)
}

const env = { ...process.env, ARIS_DESKTOP_SERVER: server }
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', env, shell: process.platform === 'win32' })
  if (r.status !== 0) process.exit(r.status ?? 1)
}
run('pnpm', ['build'])
run('pnpm', ['exec', 'electron-builder', '--config', 'electron-builder.yml', `-c.extraMetadata.arisServer=${server}`, ...process.argv.slice(2).filter((a) => a !== '--dev')])
