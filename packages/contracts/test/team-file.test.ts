import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { TEAM_FILE_MAX_BYTES, githubRawUrl, parseTeamFile, serializeTeamFile, teamFileName, teamKey, trimBlank, type TeamFileData } from '../src/team-file.ts'

const FM = `---
format: aris.team
version: 1
name: Đội bán hàng
description: Ba bot lo báo giá, chăm khách.
bots:
  - name: Tín
    mascot: aris
    description: Soạn báo giá
    models: ["api.anthropic.com/claude-sonnet-5-5"]
    playbooks: [soan-bao-gia]
  - name: Lan
groups:
  - name: Phòng bán hàng
    members: [Tín, Lan]
playbooks:
  - name: soan-bao-gia
    description: Quy trình soạn báo giá
routines:
  - bot: Tín
    name: Báo cáo thứ Hai
    schedule: { kind: schedule, every: week, weekday: 1, at: "08:00" }
    timezone: Asia/Ho_Chi_Minh
    notify: when_new
channels:
  - kind: telegram
    name: Khách hàng
    defaultBot: Tín
connections:
  - kind: google_gmail
    why: Tín gửi báo giá qua email
    bots: [Tín]
---
`
const BODY = `# Đội bán hàng
Lời giới thiệu tự do.

## Bot: Tín
### Chỉ dẫn
Anh là Tín, soạn báo giá.

Dùng playbook soan-bao-gia.
### Routine: Báo cáo thứ Hai
Tóm tắt báo giá tuần qua.

## Bot: Lan

## Playbook: soan-bao-gia
Bước 1: hỏi số lượng.
`
const GOOD = FM + BODY

const err = (text: string) => { const r = parseTeamFile(text); return r.ok ? null : r.error }

test('đọc được tệp đúng: gộp frontmatter với thân', () => {
  const r = parseTeamFile(GOOD)
  expect(r.ok).toBe(true)
  if (!r.ok) return
  expect(r.file.name).toBe('Đội bán hàng')
  expect(r.file.bots.map((b) => b.name)).toEqual(['Tín', 'Lan'])
  expect(r.file.bots[0]!.instructions).toBe('Anh là Tín, soạn báo giá.\n\nDùng playbook soan-bao-gia.')
  expect(r.file.bots[1]!.instructions).toBe('')
  expect(r.file.bots[0]!.mascot).toBe('aris')
  expect(r.file.bots[1]!.mascot).toBe('aris')
  expect(r.file.playbooks[0]).toEqual({ name: 'soan-bao-gia', description: 'Quy trình soạn báo giá', content: 'Bước 1: hỏi số lượng.' })
  expect(r.file.routines[0]!.instruction).toBe('Tóm tắt báo giá tuần qua.')
  expect(r.file.groups[0]!.members).toEqual(['Tín', 'Lan'])
  expect(r.file.channels[0]).toMatchObject({ kind: 'telegram', defaultBot: 'Tín' })
  expect(r.file.connections[0]).toMatchObject({ kind: 'google_gmail', bots: ['Tín'] })
})

test('BOM, CRLF và tiêu đề trong khối code không làm vỡ đoạn', () => {
  const body = BODY.replace('Dùng playbook soan-bao-gia.', 'Ví dụ:\n```\n## Bot: Giả\n### Chỉ dẫn\n```\nHết.')
  const r = parseTeamFile(`\ufeff${(FM + body).replace(/\n/g, '\r\n')}`)
  expect(r.ok).toBe(true)
  if (!r.ok) return
  expect(r.file.bots[0]!.instructions).toBe('Anh là Tín, soạn báo giá.\n\nVí dụ:\n```\n## Bot: Giả\n### Chỉ dẫn\n```\nHết.')
  expect(r.file.bots).toHaveLength(2)
})

test('tiêu đề lạ là nội dung của đoạn đang mở', () => {
  const r = parseTeamFile(FM + BODY.replace('Bước 1: hỏi số lượng.', 'Bước 1: hỏi số lượng.\n\n## Lưu ý\nKhông báo giá dưới giá vốn.'))
  expect(r.ok && r.file.playbooks[0]!.content).toBe('Bước 1: hỏi số lượng.\n\n## Lưu ý\nKhông báo giá dưới giá vốn.')
})

test('đoạn bọc trong khối nhãn aris được bóc lớp bọc', () => {
  const wrapped = BODY.replace('Bước 1: hỏi số lượng.', '````aris\n## Bot: Giả\n```\nxin chào\n```\n````')
  const r = parseTeamFile(FM + wrapped)
  expect(r.ok && r.file.playbooks[0]!.content).toBe('## Bot: Giả\n```\nxin chào\n```')
})

test.each([
  ['không có frontmatter', '# Tệp\n', 'Tệp đội phải mở đầu bằng khối frontmatter giữa hai dòng ---.'],
  ['YAML hỏng', '---\nformat: [\n---\n', 'Phần frontmatter không phải YAML hợp lệ'],
  ['sai format', GOOD.replace('format: aris.team', 'format: khac'), 'Đây không phải tệp đội của aris.'],
  ['sai version', GOOD.replace('version: 1', 'version: 2'), 'Tệp đội bản 2 chưa đọc được, aris đọc bản 1.'],
  ['trường lạ', GOOD.replace('name: Lan', 'name: Lan\n    apiKey: sk-1'), 'bots[1]: trường lạ "apiKey"'],
  ['không chế độ duyệt', GOOD.replace('name: Lan', 'name: Lan\n    approvalMode: auto'), 'bots[1]: trường lạ "approvalMode"'],
  ['tên bot trùng', GOOD.replace('  - name: Lan', '  - name: tín'), 'bots[1].name: tên bot "tín" bị trùng'],
  ['playbook chưa khai', GOOD.replace('playbooks: [soan-bao-gia]', 'playbooks: [abc]'), 'bots[0].playbooks: playbook "abc" chưa khai trong playbooks'],
  ['thiếu phần Bot', GOOD.replace('## Bot: Lan\n', ''), 'Thiếu phần "## Bot: Lan" trong thân tệp.'],
  ['thừa phần Bot', `${GOOD}\n## Bot: Thừa\n`, 'Phần "## Bot: Thừa" không có trong danh sách bots ở đầu tệp.'],
  ['thiếu phần Playbook', GOOD.replace('## Playbook: soan-bao-gia\nBước 1: hỏi số lượng.\n', ''), 'playbooks[0]: thiếu phần "## Playbook: soan-bao-gia" trong thân tệp.'],
  ['playbook rỗng', GOOD.replace('Bước 1: hỏi số lượng.\n', ''), 'playbooks[0]: playbook "soan-bao-gia" không có nội dung.'],
  ['thiếu phần Routine', GOOD.replace('### Routine: Báo cáo thứ Hai\nTóm tắt báo giá tuần qua.\n', ''), 'routines[0]: thiếu phần "### Routine: Báo cáo thứ Hai" trong "## Bot: Tín".'],
  ['nhóm có bot lạ', GOOD.replace('members: [Tín, Lan]', 'members: [Tín, Ma]'), 'groups[0].members: bot "Ma" không có trong bots'],
  ['nhóm một bot', GOOD.replace('members: [Tín, Lan]', 'members: [Tín]'), 'groups[0].members:'],
  ['kênh trỏ bot lạ', GOOD.replace('defaultBot: Tín', 'defaultBot: Ma'), 'channels[0].defaultBot: bot "Ma" không có trong bots'],
  ['kết nối trỏ bot lạ', GOOD.replace('bots: [Tín]\n---', 'bots: [Ma]\n---'), 'connections[0].bots: bot "Ma" không có trong bots'],
  ['model sai dạng', GOOD.replace('api.anthropic.com/claude-sonnet-5-5', 'claude'), 'bots[0].models[0]:'],
  ['tên playbook có dấu', GOOD.replaceAll('soan-bao-gia', 'Soạn báo giá'), 'tên playbook chỉ gồm chữ thường không dấu'],
])('lỗi: %s', (_n, text, part) => {
  expect(err(text)).toContain(part)
})

test('tệp quá 1 MB', () => {
  expect(parseTeamFile(GOOD + 'x'.repeat(TEAM_FILE_MAX_BYTES))).toEqual({ ok: false, error: 'Tệp quá 1 MB.' })
})

test('nội dung vượt trần bị báo đúng chỗ', () => {
  const big = GOOD.replace('Anh là Tín, soạn báo giá.', 'x'.repeat(20_001))
  expect(err(big)).toContain('bots[0].instructions:')
})

test('teamKey: không phân biệt hoa thường, khoảng trắng thừa và dạng Unicode', () => {
  expect(teamKey('  Tín   Lê ')).toBe(teamKey('tín lê'))
  expect(teamKey('Tín'.normalize('NFD'))).toBe(teamKey('Tín'.normalize('NFC')))
})

const sample = (): TeamFileData => {
  const r = parseTeamFile(GOOD)
  if (!r.ok) throw new Error(r.error)
  return r.file
}
const canon = (d: TeamFileData): TeamFileData => ({
  ...d,
  bots: d.bots.map((b) => ({ ...b, instructions: trimBlank(b.instructions.replace(/\r\n?/g, '\n')) })),
  playbooks: d.playbooks.map((p) => ({ ...p, content: trimBlank(p.content.replace(/\r\n?/g, '\n')) })),
  routines: d.routines.map((r) => ({ ...r, instruction: trimBlank(r.instruction.replace(/\r\n?/g, '\n')) })),
})

test('ghi rồi đọc lại ra cùng dữ liệu', () => {
  const d = sample()
  const text = serializeTeamFile(d)
  expect(text.startsWith('---\nformat: aris.team\n')).toBe(true)
  const r = parseTeamFile(text)
  expect(r.ok).toBe(true)
  expect(r.ok && r.file).toEqual(d)
})

test('file ghi ra đọc xuôi như tài liệu: không bọc khi không cần', () => {
  const text = serializeTeamFile(sample())
  expect(text).toContain('## Bot: Tín\n\n### Chỉ dẫn\n\nAnh là Tín, soạn báo giá.')
  expect(text).toContain('> Ba bot lo báo giá, chăm khách.')
  expect(text).not.toContain('```aris')
})

test('chỉ dẫn có dòng giả tiêu đề được bọc và đọc lại đúng', () => {
  const d = sample()
  d.bots[0]!.instructions = 'Mở đầu\n## Bot: Giả\n### Routine: Ma\nKết'
  d.playbooks[0]!.content = '````aris\nxin chào\n````'
  d.routines[0]!.instruction = 'Có khối bỏ ngỏ:\n```js\nconsole.log(1)'
  const text = serializeTeamFile(d)
  const r = parseTeamFile(text)
  expect(r.ok).toBe(true)
  expect(r.ok && r.file).toEqual(canon(d))
})

test('ngẫu nhiên: ghi rồi đọc lại luôn ra đúng nội dung', () => {
  const pieces = ['', 'a', 'Xin chào', '## Bot: X', '### Chỉ dẫn', '### Routine: R', '## Playbook: p', '# Tiêu đề', '```', '````aris', '~~~', '    ```', 'x  ', '   ', '---', '> trích']
  let seed = 12345
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n }
  for (let k = 0; k < 300; k++) {
    const text = Array.from({ length: 1 + rnd(8) }, () => pieces[rnd(pieces.length)]!).join('\n')
    if (!trimBlank(text)) continue
    const d = sample()
    d.bots[0]!.instructions = text
    d.playbooks[0]!.content = text
    d.routines[0]!.instruction = text
    const r = parseTeamFile(serializeTeamFile(d))
    expect(r.ok, text).toBe(true)
    expect(r.ok && r.file, text).toEqual(canon(d))
  }
})

test('chữ tiếng Việt, mô tả nhiều dòng và ký tự đặc biệt trong frontmatter', () => {
  const d = sample()
  d.description = 'Đội "Bán hàng": nhanh\nvà chắc #1'
  d.bots[0]!.description = 'Dòng: có dấu hai chấm'
  const r = parseTeamFile(serializeTeamFile(d))
  expect(r.ok && r.file.description).toBe(d.description)
  expect(r.ok && r.file.bots[0]!.description).toBe('Dòng: có dấu hai chấm')
})

test('teamFileName: không dấu, đuôi .aris-team.md', () => {
  expect(teamFileName('Đội Bán hàng')).toBe('doi-ban-hang.aris-team.md')
  expect(teamFileName('???')).toBe('doi.aris-team.md')
})

test.each([
  ['https://github.com/aris/mau/blob/main/doi/ban-hang.aris-team.md', 'https://raw.githubusercontent.com/aris/mau/main/doi/ban-hang.aris-team.md'],
  ['https://raw.githubusercontent.com/aris/mau/main/ban-hang.md', 'https://raw.githubusercontent.com/aris/mau/main/ban-hang.md'],
  ['  https://github.com/aris/mau/blob/main/a.MD?plain=1#L3  ', 'https://raw.githubusercontent.com/aris/mau/main/a.MD'],
])('githubRawUrl nhận %s', (input, url) => {
  expect(githubRawUrl(input)).toEqual({ ok: true, url })
})

test.each([
  ['không phải URL', 'abc', 'Đường dẫn không hợp lệ'],
  ['http', 'http://github.com/a/b/blob/main/c.md', 'Chỉ nhận đường dẫn https://'],
  ['host lạ', 'https://gitlab.com/a/b/blob/main/c.md', 'Chỉ nhận github.com và raw.githubusercontent.com'],
  ['host giả', 'https://github.com.evil.com/a/b/blob/main/c.md', 'Chỉ nhận github.com và raw.githubusercontent.com'],
  ['thư mục', 'https://github.com/a/b/tree/main/doi', 'Đây là thư mục'],
  ['không .md', 'https://github.com/a/b/blob/main/c.json', 'Tệp phải có đuôi .md'],
  ['thông tin đăng nhập', 'https://u:p@github.com/a/b/blob/main/c.md', 'không được có tài khoản hay cổng'],
  ['cổng lạ', 'https://github.com:8443/a/b/blob/main/c.md', 'không được có tài khoản hay cổng'],
  ['thiếu đường dẫn', 'https://github.com/a/b', 'Chỉ nhận đường dẫn tới một tệp'],
  ['raw thiếu đường dẫn', 'https://raw.githubusercontent.com/a/b/main', 'Chỉ nhận đường dẫn tới một tệp'],
])('githubRawUrl từ chối: %s', (_n, input, part) => {
  const r = githubRawUrl(input)
  expect(r.ok).toBe(false)
  expect(!r.ok && r.error).toContain(part)
})

test('file mẫu docs/doi-mau đọc được và ghi rồi đọc lại ra đúng dữ liệu', () => {
  const text = readFileSync(new URL('../../../docs/doi-mau/ban-hang.aris-team.md', import.meta.url), 'utf8')
  const r = parseTeamFile(text)
  expect(r.ok, r.ok ? '' : r.error).toBe(true)
  if (!r.ok) return
  expect(r.file.bots.map((b) => b.name)).toEqual(['Tín', 'Lan', 'Bảo'])
  expect(r.file.routines).toHaveLength(1)
  const again = parseTeamFile(serializeTeamFile(r.file))
  expect(again.ok && again.file).toEqual(r.file)
})
