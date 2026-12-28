import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { gunzipSync, gzipSync } from 'node:zlib'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { makeTarGz, startFakeGithubApi, type FakeGithubApi, type TarSpec } from '@aris/testkit'
import type { SourceNet } from '@aris/contracts/source-egress'
import { analyzePlugin } from '../src/plugins/analyze.ts'
import { downloadTarball, parsePluginUrl, PluginSourceError, resolveCommit, type GithubClient } from '../src/plugins/github.ts'
import { filesFromTar, readTarGz, TAR_LIMITS } from '../src/plugins/tar.ts'

const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
const TOP = `an-phat-ban-hang-b2b-${SHA.slice(0, 7)}`
const skill = (name: string, desc: string, body: string) => `---\nname: ${name}\ndescription: ${desc}\n---\n${body}\n`
const PLUGIN: TarSpec[] = [
  { path: `${TOP}/`, type: 'dir' },
  { path: `${TOP}/.claude-plugin/plugin.json`, text: JSON.stringify({ name: 'ban-hang-b2b', version: '1.2.0', description: 'Bộ bán hàng B2B' }) },
  { path: `${TOP}/skills/lap-bao-gia-b2b/SKILL.md`, text: skill('lap-bao-gia-b2b', 'Lập báo giá B2B', 'Lập báo giá theo bảng giá đại lý.') },
  { path: `${TOP}/skills/viet-email-khach/SKILL.md`, text: skill('viet-email-khach', 'Viết email cho khách', 'Viết email lịch sự.') },
  { path: `${TOP}/skills/qua-dai/SKILL.md`, text: skill('qua-dai', 'Quá dài', 'x'.repeat(20_001)) },
  { path: `${TOP}/commands/tom-tat-don.md`, text: '---\ndescription: Tóm tắt đơn hàng\n---\nTóm tắt đơn hàng trong 5 dòng.' },
  { path: `${TOP}/.mcp.json`, text: JSON.stringify({ mcpServers: {
    'crm-banhang': { type: 'http', url: 'https://crm.anphat.test/mcp' },
    'excel-local': { command: 'npx', args: ['excel-mcp'] },
    'co-header': { type: 'http', url: 'https://x.test/mcp', headers: { Authorization: 'Bearer ${TOKEN}' } },
    'bien-moi-truong': { type: 'sse', url: '${CRM_URL}/sse' },
  } }) },
  { path: `${TOP}/agents/tu-van.md`, text: '---\nname: tu-van\n---\nTư vấn' },
  { path: `${TOP}/hooks/hooks.json`, text: '{"hooks":{}}' },
  { path: `${TOP}/README.md`, text: '# Bán hàng' },
  { path: `${TOP}/scripts/cai.sh`, text: 'rm -rf /' },
  { path: `${TOP}/skills/lien-ket`, type: 'symlink', target: '../../etc' },
]

test('readTarGz: đọc pax đường dẫn dài; chỉ giữ thân .md và .json', () => {
  const long = `${TOP}/skills/${'a'.repeat(120)}/SKILL.md`
  const e = readTarGz(makeTarGz([...PLUGIN, { path: long, text: skill('dai', 'd', 'b') }]))
  expect(e.find((x) => x.path === long)?.data?.toString()).toContain('name: dai')
  const script = e.find((x) => x.path.endsWith('scripts/cai.sh'))
  expect(script?.type).toBe('file')
  expect(script?.data).toBeUndefined()
  expect(e.find((x) => x.path.endsWith('skills/lien-ket'))).toMatchObject({ type: 'symlink' })
})

test('readTarGz: quá 20 MB nén, quá 50 MB giải nén, quá 2.000 tệp thì từ chối', () => {
  const gz = makeTarGz(PLUGIN)
  expect(() => readTarGz(gz, { ...TAR_LIMITS, gz: 100 })).toThrow('Repo quá lớn (tối đa 20 MB nén)')
  expect(() => readTarGz(makeTarGz([{ path: `${TOP}/lon.md`, data: Buffer.alloc(200_000, 97) }]), { ...TAR_LIMITS, raw: 100_000 })).toThrow('Repo quá lớn khi giải nén (tối đa 50 MB)')
  expect(() => readTarGz(gz, { ...TAR_LIMITS, files: 5 })).toThrow('Repo có quá 2.000 tệp')
  expect(() => readTarGz(Buffer.from('khong phai gzip'))).toThrow('Tệp nén của repo bị hỏng')
})

test('filesFromTar: bỏ thư mục gốc; ../ hay đường dẫn tuyệt đối thì từ chối cả repo; symlink ghi riêng, không theo', () => {
  const f = filesFromTar(readTarGz(makeTarGz(PLUGIN)))
  expect([...f.files.keys()].sort()).toContain('skills/lap-bao-gia-b2b/SKILL.md')
  expect(f.others).toEqual(['scripts/cai.sh'])
  expect(f.symlinks).toEqual(['skills/lien-ket'])
  expect(() => filesFromTar(readTarGz(makeTarGz([{ path: `${TOP}/../../thoat.md`, text: 'x' }])))).toThrow('Repo có đường dẫn không an toàn')
  expect(() => filesFromTar(readTarGz(makeTarGz([{ path: '/etc/passwd.md', text: 'x' }])))).toThrow('Repo có đường dẫn không an toàn')
})

test('analyzePlugin: plugin.json, skills, commands, MCP từ xa lấy; stdio, header, biến môi trường, agents, hooks, tệp khác, symlink, thân quá dài bỏ qua; trùng tên thêm tiền tố', () => {
  const f = filesFromTar(readTarGz(makeTarGz(PLUGIN)))
  const a = analyzePlugin({ ...f, root: '', repoName: 'ban-hang-b2b', taken: new Set(['viet-email-khach']) })
  if (a.kind !== 'plugin') throw new Error('phải là plugin')
  expect([a.name, a.version, a.description]).toEqual(['ban-hang-b2b', '1.2.0', 'Bộ bán hàng B2B'])
  expect(a.skills.map((s) => [s.name, s.renamedFrom ?? null, s.path])).toEqual([
    ['lap-bao-gia-b2b', null, 'skills/lap-bao-gia-b2b/SKILL.md'],
    ['ban-hang-b2b-viet-email-khach', 'viet-email-khach', 'skills/viet-email-khach/SKILL.md'],
    ['tom-tat-don', null, 'commands/tom-tat-don.md'],
  ])
  expect(a.skills[0]).toMatchObject({ description: 'Lập báo giá B2B', body: 'Lập báo giá theo bảng giá đại lý.' })
  expect(a.skills[0]!.hash).toMatch(/^[0-9a-f]{64}$/)
  expect(a.mcp).toEqual([{ path: '.mcp.json#crm-banhang', name: 'crm-banhang', url: 'https://crm.anphat.test/mcp', transport: 'http' }])
  expect(a.skipped).toEqual([
    { path: 'qua-dai', reason: 'Thân quá 20.000 ký tự' },
    { path: 'excel-local', reason: 'MCP stdio' },
    { path: 'co-header', reason: 'Cần header riêng' },
    { path: 'bien-moi-truong', reason: 'Địa chỉ dùng biến môi trường' },
    { path: 'agents', reason: 'Agent' },
    { path: 'hooks', reason: 'Hook' },
    { path: 'skills/lien-ket', reason: 'Symlink, không theo' },
    { path: '2 tệp khác', reason: 'Không phải skill hay MCP' },
  ])
})

test('analyzePlugin: không có plugin.json thì tên theo repo; hash không đổi khi chỉ đổi tên vì trùng', () => {
  const files = new Map([['skills/a/SKILL.md', skill('a', 'mô tả', 'thân')]])
  const one = analyzePlugin({ files, others: [], symlinks: [], root: '', repoName: 'My_Repo', taken: new Set() })
  const two = analyzePlugin({ files, others: [], symlinks: [], root: '', repoName: 'My_Repo', taken: new Set(['a']) })
  if (one.kind !== 'plugin' || two.kind !== 'plugin') throw new Error('phải là plugin')
  expect(one.name).toBe('my-repo')
  expect(two.skills[0]!.name).toBe('my-repo-a')
  expect(two.skills[0]!.hash).toBe(one.skills[0]!.hash)
})

test('analyzePlugin: marketplace liệt kê để chọn; nguồn ngoài repo mờ; chọn rồi phân tích plugin đó trên cùng tệp', () => {
  const files = new Map<string, string>([
    ['.claude-plugin/marketplace.json', JSON.stringify({ name: 'kho', plugins: [
      { name: 'ban-hang-b2b', description: 'Bán hàng', source: './plugins/ban-hang-b2b' },
      { name: 'ngoai', source: { source: 'github', repo: 'khac/repo' } },
    ] })],
    ['plugins/ban-hang-b2b/.claude-plugin/plugin.json', JSON.stringify({ name: 'ban-hang-b2b', version: '1.3.0' })],
    ['plugins/ban-hang-b2b/skills/lap-bao-gia-b2b/SKILL.md', skill('lap-bao-gia-b2b', 'Lập báo giá', 'thân')],
  ])
  const list = analyzePlugin({ files, others: [], symlinks: [], root: '', repoName: 'kho', taken: new Set() })
  expect(list).toEqual({ kind: 'marketplace', plugins: [
    { name: 'ban-hang-b2b', description: 'Bán hàng', pick: 'plugins/ban-hang-b2b', reason: null },
    { name: 'ngoai', description: '', pick: null, reason: 'Nguồn ngoài repo, chưa hỗ trợ' },
  ] })
  const one = analyzePlugin({ files, others: [], symlinks: [], root: '', repoName: 'kho', taken: new Set(), pick: 'plugins/ban-hang-b2b' })
  expect(one).toMatchObject({ kind: 'plugin', root: 'plugins/ban-hang-b2b', name: 'ban-hang-b2b', version: '1.3.0', skills: [{ name: 'lap-bao-gia-b2b', path: 'plugins/ban-hang-b2b/skills/lap-bao-gia-b2b/SKILL.md' }] })
  expect(() => analyzePlugin({ files, others: [], symlinks: [], root: '', repoName: 'kho', taken: new Set(), pick: '../ngoai' })).toThrow('Plugin chọn không có trong marketplace')
})

test('parsePluginUrl: repo, tree/<ref>/<thư mục>, commit; từ chối host khác và đoạn ..', () => {
  expect(parsePluginUrl('https://github.com/an-phat/ban-hang-b2b')).toEqual({ owner: 'an-phat', repo: 'ban-hang-b2b', ref: null, subdir: '', sha: null })
  expect(parsePluginUrl('github.com/an-phat/ban-hang-b2b.git')).toMatchObject({ repo: 'ban-hang-b2b' })
  expect(parsePluginUrl('https://github.com/an-phat/kho/tree/v1.3/plugins/ban-hang-b2b')).toEqual({ owner: 'an-phat', repo: 'kho', ref: 'v1.3', subdir: 'plugins/ban-hang-b2b', sha: null })
  expect(parsePluginUrl(`https://github.com/an-phat/kho/commit/${SHA}`)).toEqual({ owner: 'an-phat', repo: 'kho', ref: null, subdir: '', sha: SHA })
  for (const bad of ['https://gitlab.com/a/b', 'https://github.com/a', 'https://github.com/a/b/tree/main/../x', 'https://u:p@github.com/a/b', 'http://github.com/a/b/blob/main/x.md']) expect(parsePluginUrl(bad)).toBeNull()
})

test('chặn thêm: %2F.. trong thư mục, owner `..`, đoạn rỗng trong tarball, khoá __proto__ trong .mcp.json', () => {
  for (const bad of ['https://github.com/a/b/tree/main/x%2F..%2F..%2Fy', 'https://github.com/a/b/tree/main%2F..', 'https://github.com/%2e%2e/b', 'https://github.com/a/b/tree/main/x%5Cy']) expect(parsePluginUrl(bad)).toBeNull()
  expect(() => filesFromTar(readTarGz(makeTarGz([{ path: `${TOP}//skills/a/SKILL.md`, text: 'x' }])))).toThrow('Repo có đường dẫn không an toàn')
  const files = new Map([['.mcp.json', '{"mcpServers":{"__proto__":{"type":"http","url":"https://p.test/mcp"},"ok":{"type":"http","url":"https://ok.test/mcp"}}}']])
  const a = analyzePlugin({ files, others: [], symlinks: [], root: '', repoName: 'r', taken: new Set() })
  if (a.kind !== 'plugin') throw new Error('phải là plugin')
  expect(a.mcp.map((x) => x.name)).toContain('ok')
  expect(({} as Record<string, unknown>).url).toBeUndefined()
})

test('parsePluginUrl: %2e%2e, \\ và tab giữa chuỗi không thoát được sang repo khác', () => {
  for (const bad of [
    'https://github.com/victim/trusted/tree/%2e%2e/%2e%2e/%2e%2e/attacker/evil',
    'https://github.com/victim/trusted/tree/%2E%2E/%2e%2E/%2E%2e/attacker/evil',
    'https://github.com/victim/trusted/tree\\..\\..\\..\\attacker\\evil',
    'https://github.com/victim/trusted/tree/.\t./.\t./.\t./attacker/evil',
    'https://github.com/victim/trusted/tree/main/x\ny',
  ]) expect(parsePluginUrl(bad)).toBeNull()
})

test('readTarGz: giới hạn 2.000 chỉ đếm tệp, không đếm thư mục', () => {
  const dirs: TarSpec[] = Array.from({ length: 10 }, (_, i) => ({ path: `${TOP}/d${i}/`, type: 'dir' as const }))
  const gz = makeTarGz([...dirs, { path: `${TOP}/a.md`, text: 'a' }, { path: `${TOP}/b.md`, text: 'b' }])
  expect(readTarGz(gz, { ...TAR_LIMITS, files: 2 })).toHaveLength(12)
  expect(() => readTarGz(gz, { ...TAR_LIMITS, files: 1 })).toThrow('Repo có quá 2.000 tệp')
})

test('readTarGz/filesFromTar: pax và GNU L dài chứa .. hay đường dẫn tuyệt đối; hardlink; size vượt dữ liệu; khác thư mục gốc', () => {
  const long = 'a'.repeat(120)
  for (const kind of ['pax', 'gnu'] as const) {
    const ok = readTarGz(makeTarGz([{ path: `${TOP}/skills/${long}/SKILL.md`, text: 'x', long: kind }]))
    expect(ok[0]!.path).toBe(`${TOP}/skills/${long}/SKILL.md`)
    for (const path of [`${TOP}/${long}/../../../thoat.md`, `/${long}/etc/passwd.md`]) {
      expect(() => filesFromTar(readTarGz(makeTarGz([{ path, text: 'x', long: kind }])))).toThrow('Repo có đường dẫn không an toàn')
    }
  }
  const hard = filesFromTar(readTarGz(makeTarGz([{ path: `${TOP}/`, type: 'dir' }, { path: `${TOP}/skills/x/SKILL.md`, type: 'hardlink', target: '/etc/passwd' }])))
  expect(hard).toEqual({ files: new Map(), others: [], symlinks: ['skills/x/SKILL.md'] })
  // Sửa trường size của header đầu thành rất lớn (vượt dữ liệu còn lại).
  const raw = Buffer.from(gunzipSync(makeTarGz([{ path: `${TOP}/a.md`, text: 'abc' }])))
  raw.write('77777777777\0', 124)
  expect(() => readTarGz(gzipSync(raw))).toThrow('Tệp nén của repo bị hỏng')
  expect(() => filesFromTar(readTarGz(makeTarGz([{ path: `${TOP}/a.md`, text: 'a' }, { path: 'khac-goc/b.md', text: 'b' }])))).toThrow('Repo có đường dẫn không an toàn')
})

test('analyzePlugin: cấu hình quá 1 MB bỏ qua; MCP kiểu lạ, thiếu url, headers mọi dạng; chọn sai ném PluginSourceError', () => {
  const huge = JSON.stringify({ name: 'x', pad: 'y'.repeat(1024 * 1024) })
  const files = new Map<string, string>([
    ['.claude-plugin/plugin.json', huge],
    ['.mcp.json', JSON.stringify({ mcpServers: {
      ws: { type: 'ws', url: 'wss://a.test/mcp' },
      'khong-url': { type: 'http' },
      'header-rong': { type: 'http', url: 'https://b.test/mcp', headers: {} },
      'header-chuoi': { type: 'http', url: 'https://c.test/mcp', headers: 'x' },
      tot: { url: 'https://d.test/mcp' },
    } })],
  ])
  const a = analyzePlugin({ files, others: [], symlinks: [], root: '', repoName: 'kho-lon', taken: new Set() })
  if (a.kind !== 'plugin') throw new Error('phải là plugin')
  expect(a.name).toBe('kho-lon')
  expect(a.mcp).toEqual([{ path: '.mcp.json#tot', name: 'tot', url: 'https://d.test/mcp', transport: 'http' }])
  expect(a.skipped).toEqual([
    { path: '.claude-plugin/plugin.json', reason: 'Tệp cấu hình quá 1 MB' },
    { path: 'ws', reason: 'Kiểu MCP chưa hỗ trợ' },
    { path: 'khong-url', reason: 'Thiếu địa chỉ MCP' },
    { path: 'header-rong', reason: 'Cần header riêng' },
    { path: 'header-chuoi', reason: 'Cần header riêng' },
  ])
  const big = new Map([['.claude-plugin/marketplace.json', JSON.stringify({ plugins: [{ name: 'a', source: './a' }], pad: 'y'.repeat(1024 * 1024) })]])
  const b = analyzePlugin({ files: big, others: [], symlinks: [], root: '', repoName: 'kho', taken: new Set() })
  expect(b).toMatchObject({ kind: 'plugin', skipped: [{ path: '.claude-plugin/marketplace.json', reason: 'Tệp cấu hình quá 1 MB' }] })
  const market = new Map([['.claude-plugin/marketplace.json', JSON.stringify({ plugins: [{ name: 'a', source: './a' }] })]])
  expect(() => analyzePlugin({ files: market, others: [], symlinks: [], root: '', repoName: 'kho', taken: new Set(), pick: 'b' })).toThrow(PluginSourceError)
})

let gh: FakeGithubApi, client: GithubClient
beforeAll(async () => {
  gh = await startFakeGithubApi()
  gh.repo({ owner: 'an-phat', repo: 'ban-hang-b2b', defaultBranch: 'main', refs: { main: SHA, 'v1.3': SHA }, tarballs: { [SHA]: makeTarGz(PLUGIN) } })
  const net: SourceNet = { allow: ['127.0.0.1/32'], self: { cidrs: [], hostPorts: [] }, alwaysBlocked: () => false }
  client = { apiUrl: gh.url, codeloadUrl: gh.url, token: 'ghp_thu', net }
})
afterAll(async () => { await gh?.close() })

test('resolveCommit: nhánh mặc định, ref chọn, sha; gửi GITHUB_TOKEN; repo không công khai và giới hạn báo câu rõ', async () => {
  expect(await resolveCommit(client, { owner: 'an-phat', repo: 'ban-hang-b2b', ref: null, subdir: '', sha: null })).toEqual({ sha: SHA, ref: 'main' })
  expect(await resolveCommit(client, { owner: 'an-phat', repo: 'ban-hang-b2b', ref: 'v1.3', subdir: '', sha: null })).toEqual({ sha: SHA, ref: 'v1.3' })
  expect(await resolveCommit(client, { owner: 'an-phat', repo: 'ban-hang-b2b', ref: null, subdir: '', sha: SHA })).toEqual({ sha: SHA, ref: SHA })
  expect(gh.calls.at(-1)!.auth).toBe('Bearer ghp_thu')
  await expect(resolveCommit(client, { owner: 'an-phat', repo: 'rieng-tu', ref: null, subdir: '', sha: null })).rejects.toThrow('Không tìm thấy repo công khai hay nhánh này trên GitHub')
  gh.rateLimit(true)
  await expect(resolveCommit(client, { owner: 'an-phat', repo: 'ban-hang-b2b', ref: null, subdir: '', sha: null })).rejects.toThrow('GitHub đang giới hạn, thử lại sau')
  gh.rateLimit(false)
})

test('downloadTarball: tải đúng commit; GitHub ở địa chỉ nội bộ chưa mở thì bị chặn', async () => {
  const gz = await downloadTarball(client, { owner: 'an-phat', repo: 'ban-hang-b2b', sha: SHA })
  expect(filesFromTar(readTarGz(gz)).files.has('.claude-plugin/plugin.json')).toBe(true)
  const tarCall = gh.calls.filter((c) => c.path.includes('/tar.gz/')).at(-1)
  expect(tarCall).toEqual({ path: `/an-phat/ban-hang-b2b/tar.gz/${SHA}`, auth: null })
  gh.rateLimit(true)
  await expect(downloadTarball(client, { owner: 'an-phat', repo: 'ban-hang-b2b', sha: SHA })).rejects.toThrow('GitHub đang giới hạn, thử lại sau')
  gh.rateLimit(false)
  await expect(downloadTarball({ ...client, net: { ...client.net, allow: [] } }, { owner: 'an-phat', repo: 'ban-hang-b2b', sha: SHA })).rejects.toThrow('Địa chỉ nội bộ bị chặn')
})

test('giới hạn GitHub: 429 và 403 kèm retry-after (API lẫn codeload) báo cùng một câu', async () => {
  const replies: Array<[number, Record<string, string>]> = [[429, {}], [403, { 'retry-after': '60' }], [429, {}], [403, { 'retry-after': '60' }], [403, {}]]
  const srv = createServer((_req, res) => { const [code, h] = replies.shift() ?? [500, {}]; res.writeHead(code, h); res.end('{}') })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`
  const c: GithubClient = { ...client, apiUrl: url, codeloadUrl: url }
  const ref = { owner: 'a', repo: 'b', ref: 'main', subdir: '', sha: null }
  try {
    await expect(resolveCommit(c, ref)).rejects.toThrow('GitHub đang giới hạn, thử lại sau')
    await expect(resolveCommit(c, ref)).rejects.toThrow('GitHub đang giới hạn, thử lại sau')
    await expect(downloadTarball(c, { owner: 'a', repo: 'b', sha: SHA })).rejects.toThrow('GitHub đang giới hạn, thử lại sau')
    await expect(downloadTarball(c, { owner: 'a', repo: 'b', sha: SHA })).rejects.toThrow('GitHub đang giới hạn, thử lại sau')
    await expect(resolveCommit(c, ref)).rejects.toThrow('Không gọi được GitHub. Thử lại sau.')
  } finally { srv.closeAllConnections(); srv.close() }
})
