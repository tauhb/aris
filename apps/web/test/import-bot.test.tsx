import { fireEvent, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { BOT_FILE_MAX_BYTES } from '@aris/contracts'
import { ImportBot } from '../src/shell/ImportBot.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const fileText = JSON.stringify({ format: 'aris.bot', version: 1, exportedAt: '2026-11-05T10:00:00.000Z',
  bot: { name: 'Tín', mascot: 'aris', description: 'Tài chính, đối soát công nợ', instructions: 'x'.repeat(1240), thinking: null, approvalMode: 'ask', disabledTools: [] },
  models: [{ provider: 'api.deepseek.com', model: 'deepseek-v4-pro' }], skills: [{ name: 'doi-soat', description: '', content: '#' }],
  routines: [{ name: 'Tin sáng', schedule: { kind: 'schedule', every: 'day', at: '07:00' }, instruction: 'a', timezone: 'Asia/Ho_Chi_Minh', notify: 'always' }],
  memory: [{ text: 'a' }, { text: 'b' }] })
const preview = { bot: { name: 'Tín', mascot: 'aris' as const, description: 'Tài chính, đối soát công nợ' }, name: 'Tín', exportedAt: new Date('2026-11-05T10:00:00Z'),
  instructions: { chars: 1240 }, models: [{ key: 'api.deepseek.com/deepseek-v4-pro', provider: 'api.deepseek.com', model: 'deepseek-v4-pro', match: null }],
  available: [{ credentialId: 'c1', modelId: 'deepseek-flash', label: 'DeepSeek · deepseek-flash' }],
  skills: [{ name: 'doi-soat', description: '', existingId: 'sk1', newName: 'doi-soat-imported' }],
  routines: [{ name: 'Tin sáng', describe: 'Mỗi ngày lúc 07:00', error: null, warning: null }], memory: { count: 2, skipped: 0 } }
const spaces = [{ id: 's1', name: 'Kế toán' }]

async function pick(text = fileText) {
  await userEvent.upload(screen.getByLabelText('Chọn tệp bot'), new File([text], 'tin.aris.json', { type: 'application/json' }))
}
const ui = (done = () => {}, notice?: (t: string) => void) => <ImportBot spaces={spaces} defaultSpaceId="s1" onClose={() => {}} onDone={done} onNotice={notice} />

test('bước 1: tệp hợp lệ hiện ô tệp, Tiếp sang bước 2', async () => {
  const f = fakeRpc({ importPreview: preview })
  mountWith(f, ui())
  expect(screen.getByRole('dialog', { name: 'Nhập bot từ tệp' })).toBeTruthy()
  expect(screen.getByText('Bước 1 / 2')).toBeTruthy()
  expect((screen.getByRole('button', { name: 'Tiếp' }) as HTMLButtonElement).disabled).toBe(true)
  await pick()
  expect(await screen.findByText(/Bot Tín · export 05\/11\/2026 · \d+ KB/)).toBeTruthy()
  expect(screen.getByText('tin.aris.json')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Tiếp' }))
  expect(await screen.findByText('Bước 2 / 2 · Chọn phần muốn lấy')).toBeTruthy()
  expect(f.calls).toContainEqual(['bots.importPreview', { spaceId: 's1', file: fileText }])
})

test('bước 1: tệp sai báo lỗi tiếng Việt', async () => {
  mountWith(fakeRpc(), ui())
  await pick('{')
  expect((await screen.findByRole('alert')).textContent).toBe('Tệp không phải JSON hợp lệ.')
  expect((screen.getByRole('button', { name: 'Tiếp' }) as HTMLButtonElement).disabled).toBe(true)
})

test('bước 1: tệp quá 1 MB bị từ chối trước khi gửi', async () => {
  const f = fakeRpc()
  mountWith(f, ui())
  await pick('x'.repeat(BOT_FILE_MAX_BYTES + 1))
  expect((await screen.findByRole('alert')).textContent).toBe('Tệp quá 1 MB.')
  expect(f.calls.some(([k]) => k === 'bots.importPreview')).toBe(false)
})

test('bước 1: kéo thả tệp cũng nhận', async () => {
  mountWith(fakeRpc(), ui())
  const zone = screen.getByText('Kéo tệp .aris.json vào đây').closest('.imp-drop')!
  fireEvent.drop(zone, { dataTransfer: { files: [new File([fileText], 'tin.aris.json')] } })
  expect(await screen.findByText(/Bot Tín · export/)).toBeTruthy()
})

test('bước 1: lỗi máy chủ khi xem trước hiện tại chỗ', async () => {
  const f = fakeRpc()
  f.rpc.bots.importPreview = (async () => { throw new Error('Bạn không có quyền trong space này.') }) as never
  mountWith(f, ui())
  await pick(); await userEvent.click(await screen.findByRole('button', { name: 'Tiếp' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Bạn không có quyền trong space này.')
  expect(screen.getByText('Bước 1 / 2')).toBeTruthy()
})

test('bước 2: cảnh báo model và skill, ghi chú mặc định bỏ, Nhập gửi lựa chọn', async () => {
  const f = fakeRpc({ importPreview: preview }); const done = vi.fn()
  mountWith(f, ui(done))
  await pick(); await userEvent.click(await screen.findByRole('button', { name: 'Tiếp' }))
  expect(await screen.findByText('Space chưa có deepseek-v4-pro. Dùng thay bằng')).toBeTruthy()
  expect(screen.getByText('Space đã có skill "doi-soat". Dùng skill có sẵn')).toBeTruthy()
  expect(screen.getByText('1.240 ký tự')).toBeTruthy()
  expect(screen.getByText('1 lịch, vào ở trạng thái tạm dừng')).toBeTruthy()
  expect(screen.getByText('Tài chính, đối soát công nợ · vào Kế toán')).toBeTruthy()
  expect(screen.getByText('Tệp không có bí mật hay khoá API. Lịch tự động vào ở trạng thái tạm dừng.')).toBeTruthy()
  expect((screen.getByRole('checkbox', { name: /Ghi chú riêng/ }) as HTMLInputElement).checked).toBe(false)
  await userEvent.selectOptions(screen.getByLabelText('Skill doi-soat'), 'new')
  await userEvent.click(screen.getByRole('button', { name: 'Nhập bot' }))
  await waitFor(() => expect(f.calls).toContainEqual(['bots.import', { spaceId: 's1', file: fileText,
    pick: { instructions: true, models: true, skills: true, routines: true, memory: false },
    modelMap: { 'api.deepseek.com/deepseek-v4-pro': { credentialId: 'c1', modelId: 'deepseek-flash' } }, skillMode: { 'doi-soat': 'new' } }]))
  expect(done).toHaveBeenCalledWith('b-imp')
})

test('bước 2: bỏ tick thì cảnh báo ẩn; Không dùng gửi null; Quay lại giữ tệp', async () => {
  const f = fakeRpc({ importPreview: preview })
  mountWith(f, ui())
  await pick(); await userEvent.click(await screen.findByRole('button', { name: 'Tiếp' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Quay lại' }))
  expect(screen.getByText('tin.aris.json')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Tiếp' }))
  await userEvent.selectOptions(await screen.findByLabelText('Model thay cho deepseek-v4-pro'), 'Không dùng')
  await userEvent.click(screen.getByRole('checkbox', { name: /^Skill/ }))
  expect(screen.queryByText('Space đã có skill "doi-soat". Dùng skill có sẵn')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Nhập bot' }))
  await waitFor(() => expect(f.calls.find(([k]) => k === 'bots.import')?.[1]).toMatchObject({
    pick: { instructions: true, models: true, skills: false, routines: true, memory: false },
    modelMap: { 'api.deepseek.com/deepseek-v4-pro': null } }))
})

test('bước 2: cảnh báo lịch theo dõi, lịch lỗi, ghi chú bị bỏ', async () => {
  const p = { ...preview, routines: [
    { name: 'Canh tệp', describe: 'Theo dõi tệp', error: null, warning: 'Lịch theo dõi chạy lệnh hoặc đọc tệp trên máy khi bật. Kiểm lại trước khi bật.' },
    { name: 'Hỏng', describe: '', error: 'Múi giờ không hợp lệ', warning: null },
  ], memory: { count: 2, skipped: 3 } }
  mountWith(fakeRpc({ importPreview: p }), ui())
  await pick(); await userEvent.click(await screen.findByRole('button', { name: 'Tiếp' }))
  expect(await screen.findByText('Lịch "Canh tệp": Lịch theo dõi chạy lệnh hoặc đọc tệp trên máy khi bật. Kiểm lại trước khi bật.')).toBeTruthy()
  expect(screen.getByText('Lịch "Hỏng" sẽ bị bỏ qua: Múi giờ không hợp lệ.')).toBeTruthy()
  expect(screen.getByText('1 lịch, vào ở trạng thái tạm dừng')).toBeTruthy()
  expect(screen.queryByText(/3 ghi chú không nhập được/)).toBeNull()
  await userEvent.click(screen.getByRole('checkbox', { name: /Ghi chú riêng/ }))
  expect(screen.getByText('3 ghi chú không nhập được (trống, nhiều dòng hoặc quá dài) sẽ bị bỏ qua.')).toBeTruthy()
})

test('phần không có gì thì không hiện', async () => {
  const p = { ...preview, instructions: { chars: 0 }, models: [], skills: [], routines: [], memory: { count: 0, skipped: 0 } }
  mountWith(fakeRpc({ importPreview: p }), ui())
  await pick(); await userEvent.click(await screen.findByRole('button', { name: 'Tiếp' }))
  await screen.findByText('Bước 2 / 2 · Chọn phần muốn lấy')
  expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
})

test('nhập xong: tên đổi và ghi chú bị bỏ báo qua onNotice; lịch bị bỏ thì giữ hộp với nút Mở', async () => {
  const f = fakeRpc({ importPreview: { ...preview, name: 'Tín 2' }, importResult: { botId: 'b-imp', skippedRoutines: ['Hỏng'], skippedMemory: 1 } })
  const done = vi.fn(); const notice = vi.fn()
  mountWith(f, ui(done, notice))
  await pick(); await userEvent.click(await screen.findByRole('button', { name: 'Tiếp' }))
  await userEvent.click(screen.getByRole('checkbox', { name: /Ghi chú riêng/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Nhập bot' }))
  expect(await screen.findByText('Đã bỏ 1 lịch không hợp lệ: Hỏng.')).toBeTruthy()
  expect(screen.getByText('Đã nhập với tên Tín 2.')).toBeTruthy()
  expect(screen.getByText('Đã bỏ 1 ghi chú không hợp lệ.')).toBeTruthy()
  expect(done).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Mở Tín 2' }))
  expect(done).toHaveBeenCalledWith('b-imp')
  expect(notice).not.toHaveBeenCalled()
})

test('nhập xong không bỏ lịch: báo đổi tên qua onNotice rồi mở bot', async () => {
  const f = fakeRpc({ importPreview: { ...preview, name: 'Tín 2' } })
  const done = vi.fn(); const notice = vi.fn()
  mountWith(f, ui(done, notice))
  await pick(); await userEvent.click(await screen.findByRole('button', { name: 'Tiếp' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Nhập bot' }))
  await waitFor(() => expect(done).toHaveBeenCalledWith('b-imp'))
  expect(notice).toHaveBeenCalledWith('Đã nhập với tên Tín 2.')
})

const dropFile = (file: File) => {
  const zone = screen.getByText('Kéo tệp .aris.json vào đây').closest('.imp-drop')!
  fireEvent.drop(zone, { dataTransfer: { files: [file] } })
}

test('bước 1: không đọc được tệp thì báo tại chỗ', async () => {
  mountWith(fakeRpc(), ui())
  const bad = new File([fileText], 'tin.aris.json')
  bad.text = () => Promise.reject(new Error('NotReadableError'))
  dropFile(bad)
  expect((await screen.findByRole('alert')).textContent).toBe('Không đọc được tệp.')
})

test('bước 1: chọn tệp mới khi tệp cũ còn đang đọc thì bỏ kết quả cũ', async () => {
  mountWith(fakeRpc(), ui())
  let finish!: (t: string) => void
  const slow = new File([fileText], 'cu.aris.json')
  slow.text = () => new Promise<string>((r) => { finish = r })
  dropFile(slow)
  dropFile(new File([fileText], 'moi.aris.json'))
  expect(await screen.findByText('moi.aris.json')).toBeTruthy()
  finish(fileText)
  await new Promise((r) => setTimeout(r, 20))
  expect(screen.queryByText('cu.aris.json')).toBeNull()
  expect(screen.getByText('moi.aris.json')).toBeTruthy()
})

test('bước 2: bỏ tick Model thì gửi modelMap rỗng', async () => {
  const f = fakeRpc({ importPreview: preview })
  mountWith(f, ui())
  await pick(); await userEvent.click(await screen.findByRole('button', { name: 'Tiếp' }))
  await userEvent.click(await screen.findByRole('checkbox', { name: /^Model/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Nhập bot' }))
  await waitFor(() => expect(f.calls.find(([k]) => k === 'bots.import')?.[1]).toMatchObject({ pick: { models: false } }))
  expect((f.calls.find(([k]) => k === 'bots.import')![1] as { modelMap: unknown }).modelMap).toEqual({})
})

test('sang bước 2 thì focus về tiêu đề bước', async () => {
  mountWith(fakeRpc({ importPreview: preview }), ui())
  await pick(); await userEvent.click(await screen.findByRole('button', { name: 'Tiếp' }))
  const step = await screen.findByText('Bước 2 / 2 · Chọn phần muốn lấy')
  await waitFor(() => expect(document.activeElement).toBe(step))
})
