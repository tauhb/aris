import { screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { ImportTeam } from '../src/shell/ImportTeam.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const fileText = `---
format: aris.team
version: 1
name: Đội bán hàng
bots:
  - name: Tín
    models: ["api.openai.com/gpt-5-mini"]
    playbooks: [soan-bao-gia]
  - name: Lan
groups:
  - name: Phòng bán hàng
    members: [Tín, Lan]
playbooks:
  - name: soan-bao-gia
channels:
  - kind: telegram
    name: Khách hàng
    defaultBot: Tín
connections:
  - kind: google_gmail
    bots: [Tín]
---
## Bot: Tín
### Chỉ dẫn
Anh là Tín.

## Bot: Lan

## Playbook: soan-bao-gia
Bước 1.
`
const preview = {
  name: 'Đội bán hàng', description: '',
  bots: [
    { declaredName: 'Tín', name: 'Tín', mascot: 'aris' as const, description: 'Soạn báo giá', instructions: 'Anh là Tín.', models: [{ key: 'api.openai.com/gpt-5-mini', provider: 'api.openai.com', model: 'gpt-5-mini', match: null }], playbooks: ['soan-bao-gia'] },
    { declaredName: 'Lan', name: 'Lan (2)', mascot: 'tron' as const, description: '', instructions: '', models: [], playbooks: [] },
  ],
  available: [{ credentialId: 'c1', modelId: 'deepseek-flash', label: 'DeepSeek · deepseek-flash' }],
  groups: [{ name: 'Phòng bán hàng', members: ['Tín', 'Lan'] }],
  playbooks: [{ name: 'soan-bao-gia', description: 'Quy trình', content: 'Bước 1.', existingId: null, newName: 'soan-bao-gia-imported', usedBy: ['Tín'] }],
  routines: [], channels: [{ kind: 'telegram', name: 'Khách hàng', defaultBot: 'Tín', note: null, have: false }],
  connections: [{ kind: 'google_gmail', app: null, label: null, why: null, bots: ['Tín'], have: true }],
}
const spaces = [{ id: 's1', name: 'Kế toán' }]
const ui = (done = () => {}) => <ImportTeam spaces={spaces} defaultSpaceId="s1" onClose={() => {}} onDone={done} />
const pick = (text = fileText) => userEvent.upload(screen.getByLabelText('Chọn tệp đội'), new File([text], 'doi.aris-team.md', { type: 'text/markdown' }))

test('bước 1: tệp hợp lệ hiện tóm tắt; Tiếp sang bước xem lại; không gửi lên server trước đó', async () => {
  const f = fakeRpc({ teamPreview: preview })
  mountWith(f, ui())
  expect((screen.getByRole('button', { name: 'Tiếp' }) as HTMLButtonElement).disabled).toBe(true)
  await pick()
  expect(await screen.findByText(/Đội bán hàng · 2 bot · 1 nhóm · 1 playbook/)).toBeTruthy()
  expect(f.calls.some(([k]) => k === 'teams.importPreview')).toBe(false)
  await userEvent.click(screen.getByRole('button', { name: 'Tiếp' }))
  expect(await screen.findByText('Xem lại đội trước khi tạo')).toBeTruthy()
  expect(f.calls).toContainEqual(['teams.importPreview', { spaceId: 's1', file: fileText }])
})

test('bước 1: tệp sai báo câu tiếng Việt nêu đúng chỗ', async () => {
  mountWith(fakeRpc(), ui())
  await pick('# không có frontmatter')
  expect((await screen.findByRole('alert')).textContent).toBe('Tệp đội phải mở đầu bằng khối frontmatter giữa hai dòng ---.')
})

test('bước 1: đường dẫn GitHub được tải bằng trình duyệt rồi đi chung đường xem lại', async () => {
  const fetchSpy = vi.fn(async (_url: string) => new Response(fileText))
  vi.stubGlobal('fetch', fetchSpy)
  try {
    mountWith(fakeRpc({ teamPreview: preview }), ui())
    await userEvent.type(screen.getByLabelText('Đường dẫn GitHub'), 'https://github.com/aris/mau/blob/main/doi.md')
    await userEvent.click(screen.getByRole('button', { name: 'Tải về' }))
    expect(await screen.findByText(/Đội bán hàng · 2 bot/)).toBeTruthy()
    expect(fetchSpy.mock.calls[0]![0]).toBe('https://raw.githubusercontent.com/aris/mau/main/doi.md')
  } finally { vi.unstubAllGlobals() }
})

test('bước 1: đường dẫn lạ bị từ chối ngay, không tải', async () => {
  const fetchSpy = vi.fn()
  vi.stubGlobal('fetch', fetchSpy)
  try {
    mountWith(fakeRpc(), ui())
    await userEvent.type(screen.getByLabelText('Đường dẫn GitHub'), 'https://evil.com/a.md')
    await userEvent.click(screen.getByRole('button', { name: 'Tải về' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Chỉ nhận github.com và raw.githubusercontent.com.')
    expect(fetchSpy).not.toHaveBeenCalled()
  } finally { vi.unstubAllGlobals() }
})

test('bước 2: hiện bot, đổi tên, model chưa khớp, kênh và kết nối "chưa có / đã có"; xem chỉ dẫn', async () => {
  mountWith(fakeRpc({ teamPreview: preview }), ui())
  await pick(); await userEvent.click(await screen.findByRole('button', { name: 'Tiếp' }))
  expect(await screen.findByText('Lan (2)')).toBeTruthy()
  expect(screen.getByText(/Space chưa có gpt-5-mini/)).toBeTruthy()
  expect(screen.getByText('Telegram · Khách hàng')).toBeTruthy()
  expect(screen.getByText('Chưa có')).toBeTruthy()
  expect(screen.getByText('Anh đã có')).toBeTruthy()
  expect(screen.getByText('Không tạo gì. Anh nối sau.')).toBeTruthy()
  await userEvent.click(screen.getAllByRole('button', { name: 'Xem chỉ dẫn' })[0]!)
  expect(screen.getByText('Anh là Tín.')).toBeTruthy()
})

test('bước 2: Tạo đội gửi pick, model chung, bot bỏ; màn kết quả có việc còn lại và sao chép', async () => {
  const f = fakeRpc({ teamPreview: preview })
  const done = vi.fn()
  const writeText = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  mountWith(f, ui(done))
  await pick(); await userEvent.click(await screen.findByRole('button', { name: 'Tiếp' }))
  await userEvent.click(await screen.findByLabelText('Lấy bot Lan (2)'))
  await userEvent.click(screen.getByRole('button', { name: /Tạo đội/ }))
  const call = f.calls.find(([k]) => k === 'teams.import')![1] as Record<string, unknown>
  expect(call).toMatchObject({ spaceId: 's1', file: fileText, pick: { instructions: true, models: true, playbooks: true, routines: true }, skipBots: ['Lan'], fallbackModel: { credentialId: 'c1', modelId: 'deepseek-flash' } })
  expect(await screen.findByText('Đã tạo đội Đội bán hàng')).toBeTruthy()
  expect(screen.getByText(/Nối kênh Telegram "Khách hàng"/)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Sao chép danh sách việc' }))
  await waitFor(() => expect(writeText).toHaveBeenCalled())
  expect(String((writeText.mock.calls[0] as unknown[])[0])).toContain('Telegram')
  await userEvent.click(screen.getByRole('button', { name: /Mở/ }))
  expect(done).toHaveBeenCalledWith('nb0', undefined)
})

test('bước 2: server báo lỗi thì hiện alert và ở lại, nút Tạo mở lại được', async () => {
  const f = fakeRpc({ teamPreview: preview })
  ;(f.rpc as any).teams.import = async () => { throw new Error('Model này không dùng được ở space.') }
  mountWith(f, ui())
  await pick(); await userEvent.click(await screen.findByRole('button', { name: 'Tiếp' }))
  await userEvent.click(await screen.findByRole('button', { name: /Tạo đội/ }))
  expect((await screen.findByRole('alert')).textContent).toBe('Model này không dùng được ở space.')
  expect((screen.getByRole('button', { name: /Tạo đội/ }) as HTMLButtonElement).disabled).toBe(false)
})

test('bước 3: có nhóm thì nút mở nhóm, onDone nhận id nhóm', async () => {
  const done = vi.fn()
  const f = fakeRpc({ teamPreview: preview, teamImportResult: { bots: [{ name: 'Tín', botId: 'nb0' }, { name: 'Lan (2)', botId: 'nb1' }], groups: [{ name: 'Phòng bán hàng', groupId: 'g9' }], droppedGroups: [], skippedRoutines: [] } })
  mountWith(f, ui(done))
  await pick(); await userEvent.click(await screen.findByRole('button', { name: 'Tiếp' }))
  await userEvent.click(await screen.findByRole('button', { name: /Tạo đội/ }))
  await userEvent.click(await screen.findByRole('button', { name: 'Mở nhóm Phòng bán hàng' }))
  expect(done).toHaveBeenCalledWith('nb0', 'g9')
})
