// Bản cài (N1): kiểm compose production sau khi Docker Compose đã giải biến, không dựng container.
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'

const FILE = fileURLToPath(new URL('../../../infra/production/compose.yaml', import.meta.url))
const REQUIRED = { ARIS_SITE_ADDRESS: 'aris.test', ARIS_BASE_URL: 'https://aris.test',
  POSTGRES_PASSWORD: 'p', ARIS_APP_DB_PASSWORD: 'a', ARIS_MASTER_KEY: 'm', BETTER_AUTH_SECRET: 'b', ARIS_INTERNAL_SECRET: 'i', ARIS_BACKUP_RECIPIENT: 'age1x' }
type Service = { ports?: unknown[]; volumes?: Array<{ source?: string }>; cap_add?: string[]; cap_drop?: string[]; security_opt?: string[]; user?: string; mem_limit?: string; pids_limit?: number; ulimits?: { nproc?: number }; stop_grace_period?: string; environment?: Record<string, string>; networks?: Record<string, unknown> }
const config = (env: Record<string, string>) => JSON.parse(execFileSync('docker', ['compose', '--env-file', '/dev/null', '-f', FILE, 'config', '--format', 'json'], { env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })) as
  { name: string; services: Record<string, Service>; networks: Record<string, { ipam?: { config?: Array<{ subnet: string }> } }> }
const ARIS = ['migrate', 'api', 'channels', 'runtime', 'backup', 'proxy']

test('chỉ proxy mở cổng, chỉ runtime và backup có Docker socket, chỉ runtime có quyền đổi uid', () => {
  const c = config(REQUIRED)
  expect(Object.keys(c.services).sort()).toEqual(['api', 'backup', 'channels', 'migrate', 'postgres', 'proxy', 'runtime'])
  expect(Object.entries(c.services).filter(([, s]) => s.ports?.length).map(([n]) => n)).toEqual(['proxy'])
  expect(Object.entries(c.services).filter(([, s]) => s.volumes?.some((v) => v.source?.includes('docker.sock'))).map(([n]) => n).sort()).toEqual(['backup', 'runtime'])
  expect(c.services.backup!.cap_add).toBeUndefined()
  for (const n of ARIS) {
    expect(c.services[n]!.cap_drop).toEqual(['ALL'])
    expect(c.services[n]!.security_opt).toContain('no-new-privileges:true')
  }
  expect(c.services.runtime!.cap_add!.sort()).toEqual(['CHOWN', 'DAC_READ_SEARCH', 'KILL', 'SETGID', 'SETUID'])
  expect(c.services.runtime!.user).toBe('0:0')
  expect(c.services.proxy!.cap_add).toEqual(['NET_BIND_SERVICE'])
  for (const n of ['migrate', 'api', 'channels']) { expect(c.services[n]!.cap_add).toBeUndefined(); expect(c.services[n]!.user).toBeUndefined() }
})

test('khoá chỉ tới dịch vụ đọc nó; proxy và postgres không nhận khoá của Aris', () => {
  const c = config(REQUIRED)
  const holders = (key: string) => Object.entries(c.services).filter(([, s]) => key in (s.environment ?? {})).map(([n]) => n).sort()
  expect(holders('BETTER_AUTH_SECRET')).toEqual(['api'])
  expect(holders('ARIS_MASTER_KEY')).toEqual(['api', 'channels', 'runtime'])
  for (const n of ['proxy', 'postgres']) expect(Object.keys(c.services[n]!.environment ?? {}).filter((k) => /SECRET|MASTER|DATABASE/.test(k))).toEqual([])
})

test('mạng nội bộ nằm trong dải egress phải chặn; chỉ runtime và egress ở mạng hub; project không trùng bản dev', () => {
  const c = config(REQUIRED)
  expect(c.name).toBe('aris-server')
  const subnets = Object.values(c.networks).flatMap((n) => n.ipam?.config?.map((x) => x.subnet) ?? [])
  expect(subnets).toEqual(expect.arrayContaining(['10.213.17.0/26', '10.213.17.64/26', '10.213.17.128/26']))
  expect(subnets).toHaveLength(3)
  for (const n of ['api', 'runtime']) expect(c.services[n]!.environment!.ARIS_SELF_CIDRS).toContain('10.213.17.0/24')
  expect(Object.entries(c.services).filter(([, s]) => s.networks && 'hub' in s.networks).map(([n]) => n)).toEqual(['runtime'])
})

test('sao lưu: không có khoá gốc; khoá kho ngoài chỉ tới dịch vụ backup, api chỉ biết có hay không', () => {
  const c = config({ ...REQUIRED, ARIS_BACKUP_S3_BUCKET: 'kho', ARIS_BACKUP_S3_SECRET_ACCESS_KEY: 's3-secret' })
  expect(Object.keys(c.services.backup!.environment!).filter((k) => /MASTER|AUTH|INTERNAL_SECRET/.test(k))).toEqual([])
  expect(Object.entries(c.services).filter(([, s]) => JSON.stringify(s.environment ?? {}).includes('s3-secret')).map(([n]) => n)).toEqual(['backup'])
  expect(c.services.api!.environment).toMatchObject({ ARIS_BACKUP: '1', ARIS_BACKUP_OFFSITE: '1' })
  expect(config(REQUIRED).services.api!.environment!.ARIS_BACKUP_OFFSITE).toBe('')
})

test('thiếu một biến bắt buộc thì compose dừng và nêu tên biến', () => {
  for (const key of Object.keys(REQUIRED)) expect(() => config({ ...REQUIRED, [key]: '' })).toThrow(new RegExp(key))
})

test('runtime có trần tiến trình và RAM để một bot không kéo sập máy chủ; proxy là nơi duy nhất được tin X-Forwarded-For', () => {
  const c = config(REQUIRED)
  const rt = c.services.runtime!
  expect(rt.ulimits?.nproc).toBeGreaterThan(0)
  expect(rt.pids_limit).toBeGreaterThan(0)
  expect(Number(rt.mem_limit)).toBeGreaterThan(0)
  expect(rt.stop_grace_period).toBe('30s')
  for (const n of ['api', 'channels']) expect(c.services[n]!.environment!.ARIS_TRUSTED_PROXY_CIDR).toBe('10.213.17.0/26')
  for (const s of Object.values(c.services)) expect(s.environment ?? {}).not.toHaveProperty('ARIS_APP_ORIGIN')
})

test('bản cài mặc định chỉ tạo tài khoản bằng liên kết', () => {
  expect(config(REQUIRED).services.api!.environment!.ARIS_SIGNUP).toBe('invite')
  expect(config({ ...REQUIRED, ARIS_SIGNUP: 'open' }).services.api!.environment!.ARIS_SIGNUP).toBe('open')
})

test('một tên miền: kênh ngoài nằm dưới /channels của địa chỉ web, khách không điền; .env cũ không đè được', () => {
  const c = config({ ...REQUIRED, ARIS_CHANNELS_PUBLIC_URL: 'http://channels.localhost' })
  for (const n of ['api', 'channels']) expect(c.services[n]!.environment!.ARIS_CHANNELS_PUBLIC_URL).toBe('https://aris.test/channels')
  expect(Object.keys(c.services.proxy!.environment!)).toEqual(['ARIS_SITE_ADDRESS'])
})
