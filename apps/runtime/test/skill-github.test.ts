import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { startFakeGithub, type FakeGithub } from '@aris/testkit'
import { canonicalGithubUrl, fetchGithubSkill, GITHUB_ERRORS, GITHUB_NET, GITHUB_TREE_NOTE, githubCap, parseFrontmatter, parseGithubUrl, type GithubNet } from '../src/skill-github.ts'

let fake: FakeGithub
beforeAll(async () => { fake = await startFakeGithub() })
afterAll(async () => { await fake?.close() })
beforeEach(() => { fake.fail(null); fake.calls.length = 0; fake.userAgents.length = 0 })

const net = (extra: Partial<GithubNet> = {}): GithubNet => ({
  ...GITHUB_NET, timeoutMs: 5000, rawBase: fake.url, ca: fake.ca, ports: [fake.port],
  lookup: async () => ['127.0.0.1'], isBlocked: (ip) => ip !== '127.0.0.1', ...extra,
})
const get = (url: string, n = net()) => fetchGithubSkill(url, n, new AbortController().signal)

const SKILL = `---
name: xem-cong-no
description: "Dùng khi cần xem công nợ: theo tháng"
license: MIT
---

# Xem công nợ

1. Mở sổ.
`

test('parseGithubUrl: chỉ github.com, tree hoặc blob tới SKILL.md', () => {
  expect(parseGithubUrl('https://github.com/acme/skills/tree/main/office/xem-cong-no')).toEqual({ owner: 'acme', repo: 'skills', ref: 'main', path: 'office/xem-cong-no', kind: 'tree' })
  expect(parseGithubUrl('github.com/acme/skills/blob/v1/xem/SKILL.md')).toEqual({ owner: 'acme', repo: 'skills', ref: 'v1', path: 'xem/SKILL.md', kind: 'blob' })
  expect(parseGithubUrl('https://github.com/acme/skills/tree/main/')).toMatchObject({ path: '', kind: 'tree' })
  for (const bad of [
    'https://gitlab.com/acme/skills/tree/main/x', 'https://raw.githubusercontent.com/acme/skills/main/x/SKILL.md', 'https://github.com.evil.vn/acme/skills/tree/main/x',
    'http://github.com/acme/skills/tree/main/x', 'https://github.com:8443/acme/skills/tree/main/x', 'https://github.com/acme/skills',
    'https://github.com/acme/skills/blob/main/x/README.md', 'https://github.com/acme/skills/tree/main/a%2F..%2Fx', 'không phải url',
    // Mẹo URL: userinfo, owner có %2F, ký tự điều khiển, \ mã hoá.
    'https://x@github.com/acme/skills/tree/main/x', 'https://github.com@evil.vn/acme/skills/tree/main/x', 'https://github.com/ac%2Fme/skills/tree/main/x',
    'https://github.com/acme/skills/tree/main/a%00b', 'https://github.com/acme/skills/tree/ma%0Ain/x', 'https://github.com/acme/skills/tree/main/a%5Cb',
  ]) expect(parseGithubUrl(bad), bad).toBeNull()
  // Host chữ hoa, dấu \ thô (WHATWG đổi thành /) vẫn về github.com; host tải luôn cố định.
  expect(parseGithubUrl('HTTPS://GITHUB.COM/acme/skills/tree/main/x')).toMatchObject({ owner: 'acme', path: 'x' })
  expect(parseGithubUrl('https://github.com\\acme\\skills\\tree\\main\\x')).toMatchObject({ owner: 'acme', repo: 'skills', path: 'x' })
})

test('canonicalGithubUrl: mã hoá từng đoạn, bỏ query và fragment', () => {
  const g = parseGithubUrl('github.com/acme/skills/tree/main/x%23y/a%20b?tab=1#top')!
  expect(g.path).toBe('x#y/a b')
  expect(canonicalGithubUrl(g)).toBe('https://github.com/acme/skills/tree/main/x%23y/a%20b')
  expect(parseGithubUrl(canonicalGithubUrl(g))).toEqual(g)
})

test('ReDoS: 1 MB dấu cách giữa giá trị, khối frontmatter dài, đọc dưới 200 ms', () => {
  const big = `---\nname: a${' '.repeat(1_000_000 - 20)}b\n---\n# Thân`
  let t = performance.now()
  expect(parseFrontmatter(big).name).toBeUndefined() // giá trị quá dài bị bỏ
  expect(performance.now() - t).toBeLessThan(200)
  const short = `---\nname: a${' '.repeat(900)}b\ndescription: x${' '.repeat(900)}# c\n---\n# Thân`
  t = performance.now()
  expect(parseFrontmatter(short)).toMatchObject({ name: `a${' '.repeat(900)}b`, description: 'x' })
  // Không có dòng đóng trong 8 KB đầu: cả tệp là thân.
  const open = `---\nname: x\n${'y\n'.repeat(500_000)}---\n# Thân`
  expect(parseFrontmatter(open).name).toBeUndefined()
  expect(performance.now() - t).toBeLessThan(200)
  expect(parseFrontmatter('---\n---\n# Thân')).toEqual({ body: '# Thân' })
})

test('parseFrontmatter: name/description một dòng, có hoặc không ngoặc; thân sau frontmatter', () => {
  expect(parseFrontmatter(SKILL)).toEqual({ name: 'xem-cong-no', description: 'Dùng khi cần xem công nợ: theo tháng', body: '# Xem công nợ\n\n1. Mở sổ.' })
  expect(parseFrontmatter("---\r\nname: 'it''s'\r\ndescription: Mô tả # chú thích\r\n---\r\nThân")).toEqual({ name: "it's", description: 'Mô tả', body: 'Thân' })
  expect(parseFrontmatter('# Không có frontmatter')).toEqual({ body: '# Không có frontmatter' })
})

test('thư mục: tải <path>/SKILL.md từ raw, kèm câu báo bỏ qua tệp khác', async () => {
  fake.put('/acme/skills/main/office/xem-cong-no/SKILL.md', SKILL)
  const r = await get('https://github.com/acme/skills/tree/main/office/xem-cong-no')
  expect(r).toEqual({ name: 'xem-cong-no', description: 'Dùng khi cần xem công nợ: theo tháng', body: '# Xem công nợ\n\n1. Mở sổ.', sourceUrl: 'https://github.com/acme/skills/tree/main/office/xem-cong-no', note: GITHUB_TREE_NOTE })
  expect(fake.calls).toEqual(['/acme/skills/main/office/xem-cong-no/SKILL.md'])
  expect(fake.userAgents).toEqual(['aris-skill-import/1.0'])
})

test('tệp SKILL.md: không có câu báo; chuyển hướng cùng origin được theo', async () => {
  fake.put('/acme/skills/v2/xem/SKILL.md', SKILL)
  fake.redirect('/acme/skills/v1/xem/SKILL.md', '/acme/skills/v2/xem/SKILL.md')
  const r = await get('https://github.com/acme/skills/blob/v1/xem/SKILL.md')
  expect(r.name).toBe('xem-cong-no')
  expect(r.note).toBeUndefined()
  expect(r.sourceUrl).toBe('https://github.com/acme/skills/blob/v1/xem/SKILL.md')
})

test('host khác github.com: báo lỗi đường dẫn, không gọi mạng', async () => {
  await expect(get('https://gitlab.com/acme/skills/tree/main/x')).rejects.toMatchObject({ code: 'BAD_PARAMS', message: GITHUB_ERRORS.url })
  await expect(get('https://github.com/acme/skills/blob/main/x/README.md')).rejects.toMatchObject({ message: GITHUB_ERRORS.url })
  expect(fake.calls).toEqual([])
})

test('không có SKILL.md (404), quá 1 MB, lỗi 5xx', async () => {
  await expect(get('https://github.com/acme/skills/tree/main/khong-co')).rejects.toMatchObject({ code: 'BAD_PARAMS', message: GITHUB_ERRORS.notFound })
  fake.put('/acme/skills/main/to/SKILL.md', `---\nname: to\n---\n${'x'.repeat(1_000_001)}`)
  await expect(get('https://github.com/acme/skills/tree/main/to')).rejects.toMatchObject({ message: GITHUB_ERRORS.tooLarge })
  fake.fail(503)
  await expect(get('https://github.com/acme/skills/tree/main/office/xem-cong-no')).rejects.toMatchObject({ message: GITHUB_ERRORS.network })
})

test('frontmatter thiếu tên: đặt theo thư mục và báo; tên sai khuôn được chuẩn hoá và báo', async () => {
  fake.put('/acme/skills/main/Bao-Cao_Thang/SKILL.md', '---\ndescription: Báo cáo\n---\n# Thân')
  const a = await get('https://github.com/acme/skills/tree/main/Bao-Cao_Thang')
  expect(a).toMatchObject({ name: 'bao-cao-thang', description: 'Báo cáo', body: '# Thân' })
  expect(a.note).toContain(GITHUB_TREE_NOTE)
  expect(a.note).toContain('không có tên')
  fake.put('/acme/skills/main/x/SKILL.md', '---\nname: Đối Soát Kho\n---\n# Thân')
  const b = await get('https://github.com/acme/skills/blob/main/x/SKILL.md')
  expect(b.name).toBe('doi-soat-kho')
  expect(b.note).toBe('Tên "Đối Soát Kho" không hợp lệ, đã đổi thành "doi-soat-kho".')
})

test('địa chỉ phân giải về IP nội bộ bị chặn; chuyển hướng sang host khác bị từ chối', async () => {
  fake.put('/acme/skills/main/office/xem-cong-no/SKILL.md', SKILL)
  await expect(get('https://github.com/acme/skills/tree/main/office/xem-cong-no', net({ lookup: async () => ['10.0.0.5'] }))).rejects.toMatchObject({ message: GITHUB_ERRORS.network })
  // Bộ lọc mặc định (không thay isBlocked) cũng chặn loopback.
  await expect(get('https://github.com/acme/skills/tree/main/office/xem-cong-no', net({ isBlocked: undefined }))).rejects.toMatchObject({ message: GITHUB_ERRORS.network })
  expect(fake.calls).toEqual([])
  fake.redirect('/acme/skills/main/di/SKILL.md', `https://evil.test.vn:${fake.port}/acme/skills/main/office/xem-cong-no/SKILL.md`)
  await expect(get('https://github.com/acme/skills/tree/main/di')).rejects.toMatchObject({ message: GITHUB_ERRORS.network })
  expect(fake.calls).toEqual(['/acme/skills/main/di/SKILL.md'])
  // Chuyển hướng cùng host nhưng sang http: khác origin, không theo.
  fake.redirect('/acme/skills/main/http/SKILL.md', `http://api.test.vn:${fake.port}/acme/skills/main/office/xem-cong-no/SKILL.md`)
  await expect(get('https://github.com/acme/skills/tree/main/http')).rejects.toMatchObject({ message: GITHUB_ERRORS.network })
  expect(fake.calls.at(-1)).toBe('/acme/skills/main/http/SKILL.md')
})

test('frontmatter: khối nhiều dòng (> |) coi là trống và báo; giá trị trong ngoặc kèm chú thích bỏ chú thích', () => {
  expect(parseFrontmatter('---\nname: a-b\ndescription: >\n  dòng một\n  dòng hai\n---\nThân')).toEqual({ name: 'a-b', body: 'Thân', multiline: ['description'] })
  expect(parseFrontmatter('---\ndescription: |-\n  x\n---\nThân')).toEqual({ body: 'Thân', multiline: ['description'] })
  expect(parseFrontmatter('---\nname: "x-y" # chú thích\ndescription: \'Mô # tả\' # c\n---\nThân')).toEqual({ name: 'x-y', description: 'Mô # tả', body: 'Thân' })
  expect(parseFrontmatter('---\ndescription: "a # b"\n---\nThân')).toEqual({ description: 'a # b', body: 'Thân' })
})

test('mô tả nhiều dòng: xem trước báo cần nhập mô tả', async () => {
  fake.put('/acme/skills/main/ml/SKILL.md', '---\nname: nhieu-dong\ndescription: >\n  x\n---\n# Thân')
  const a = await get('https://github.com/acme/skills/blob/main/ml/SKILL.md')
  expect(a).toMatchObject({ name: 'nhieu-dong', description: '' })
  expect(a.note).toContain('nhiều dòng')
})

test('giới hạn đồng thời: quá 4 lần tải cùng lúc thì lần thêm nhận lỗi mạng', async () => {
  const cap = githubCap(4)
  const gates: Array<() => void> = []
  const slow = () => cap(() => new Promise<string>((ok) => { gates.push(() => ok('xong')) }))
  const running = [slow(), slow(), slow(), slow()]
  await expect(slow()).rejects.toMatchObject({ message: GITHUB_ERRORS.network })
  for (const g of gates) g()
  expect(await Promise.all(running)).toEqual(['xong', 'xong', 'xong', 'xong'])
  // Xong rồi thì nhận tiếp; lỗi cũng trả chỗ.
  await expect(cap(async () => { throw new Error('x') })).rejects.toThrow('x')
  expect(await cap(async () => 'lai')).toBe('lai')
})
