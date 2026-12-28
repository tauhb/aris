import { expect, test } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'

const IMAGE = process.env.ARIS_OFFICE_IMAGE ?? 'aris-computer:dev'
const hasImage = spawnSync('docker', ['image', 'inspect', IMAGE], { stdio: 'ignore' }).status === 0
// Image cũ (build trước 5C) chưa có bộ kiểm Office: bỏ qua thay vì báo hỏng; build lại bằng `pnpm computer:build`.
const hasOffice = hasImage && spawnSync('docker', ['run', '--rm', '--entrypoint', 'test', IMAGE, '-f', '/opt/aris/test-office.sh'], { stdio: 'ignore' }).status === 0
if (hasImage && !hasOffice) console.warn(`[office-image] ${IMAGE} chưa có Office (image cũ), bỏ qua; chạy pnpm computer:build`)

// Chạy qua `bash -lc` như aris-hand chạy lệnh của bot (shell đăng nhập đọc /etc/profile).
test.skipIf(!hasOffice)('image máy bot có LibreOffice, thư viện Office, macro tắt', () => {
  const out = execFileSync('docker', ['run', '--rm', '--entrypoint', 'bash', IMAGE, '-lc', 'bash /opt/aris/test-office.sh'], { encoding: 'utf8', timeout: 280_000 })
  expect(out.trim().split('\n').pop()).toBe('OK')
}, 300_000)

const hasCli = hasOffice && spawnSync('docker', ['run', '--rm', '--entrypoint', 'test', IMAGE, '-x', '/usr/local/bin/aris-office'], { stdio: 'ignore' }).status === 0
if (hasOffice && !hasCli) console.warn(`[office-image] ${IMAGE} chưa có aris-office, bỏ qua; build lại image`)

// Bộ unittest của aris-office chạy bằng lệnh đã cài, qua `bash -lc` như shell của bot.
test.skipIf(!hasCli)('aris-office trong image: inspect, check, replace, set, slides', () => {
  const r = spawnSync('docker', ['run', '--rm', '--entrypoint', 'bash', IMAGE, '-lc', 'cd /tmp && ARIS_OFFICE_BIN=aris-office python3 -m unittest discover -s /opt/aris/office 2>&1'], { encoding: 'utf8', timeout: 580_000 })
  expect(r.status, r.stdout).toBe(0)
  expect(r.stdout).toMatch(/\nOK\b/)
}, 600_000)
