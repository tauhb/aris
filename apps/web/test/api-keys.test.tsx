import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { ApiKeys } from '../src/settings/ApiKeys.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const key = (o: Partial<any> = {}) => ({ id: 'k1', name: 'CI báo giá', prefix: 'k7Qm2xPa', spaceId: 's1', spaceName: 'Công ty RMK', level: 'run' as const, createdAt: new Date('2026-11-20'), lastUsedAt: null, expiresAt: null, revokedAt: null, status: 'active' as const, userId: 'u1', userName: 'Minh Anh', ...o })
const spaces = [{ id: 's1', name: 'Công ty RMK', isPersonal: false, role: 'admin' as const }, { id: 's2', name: 'Cá nhân', isPersonal: true }]

test('chưa có khoá: trạng thái trống có nút tạo', async () => {
  mountWith(fakeRpc({ spaces, apiKeys: [] }), <ApiKeys />)
  expect(await screen.findByText('Anh chưa có khoá API')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Tạo khoá đầu tiên' })).toBeTruthy()
})

test('danh sách khoá: tên, prefix, mức, trạng thái; khoá đã thu hồi không có nút Thu hồi', async () => {
  mountWith(fakeRpc({ spaces, apiKeys: [key(), key({ id: 'k2', name: 'Thử Cursor', prefix: 'Zx9Lp4Qd', status: 'revoked', revokedAt: new Date('2026-11-21') })] }), <ApiKeys />)
  expect(await screen.findByText('CI báo giá')).toBeTruthy()
  expect(screen.getByText('aris_k7Qm2xPa…', { exact: false })).toBeTruthy()
  expect(screen.getAllByText('Chạy bot').length).toBeGreaterThan(0)
  const row2 = screen.getByText('Thử Cursor').closest('tr')!
  expect(within(row2).queryByRole('button', { name: /Thu hồi/ })).toBeNull()
})

test('tạo khoá: cần đăng nhập lại thì mở hộp xác nhận; xong thì hiện khoá một lần kèm đoạn mẫu', async () => {
  const f = fakeRpc({ spaces, apiKeys: [], apiKeyCreateNeedsReauth: true })
  mountWith(f, <ApiKeys />)
  await userEvent.click(await screen.findByRole('button', { name: 'Tạo khoá đầu tiên' }))
  await userEvent.type(screen.getByLabelText('Tên khoá'), 'CI báo giá')
  await userEvent.click(screen.getByLabelText(/Chạy bot/))
  await userEvent.click(screen.getByRole('button', { name: 'Tạo khoá' }))
  expect(await screen.findByRole('dialog', { name: /Xác nhận để tạo khoá API/ })).toBeTruthy() // ReauthDialog
  f.data.apiKeyCreateNeedsReauth = false
  await userEvent.type(screen.getByLabelText('Mật khẩu tài khoản'), 'mat-khau-dai-123')
  await userEvent.click(screen.getByRole('button', { name: 'Xác nhận' }))
  expect(await screen.findByDisplayValue(/^aris_/)).toBeTruthy()
  expect(screen.getByText(/chỉ hiện một lần/)).toBeTruthy()
  expect(screen.getByRole('tab', { name: 'Claude Desktop' })).toBeTruthy()
  expect(f.calls.some(([n, i]: any) => n === 'apiKeys.create' && i.level === 'run' && i.expiresInDays === 90)).toBe(true)
  expect(f.calls.filter(([n]: any) => n === 'apiKeys.create').length).toBe(2) // một lần hỏng, đúng một lần thử lại
})

test('thu hồi hỏi lại rồi gọi apiKeys.revoke', async () => {
  const f = fakeRpc({ spaces, apiKeys: [key()] })
  mountWith(f, <ApiKeys />)
  await userEvent.click(await screen.findByRole('button', { name: 'Thu hồi khoá CI báo giá' }))
  expect(screen.getByText(/Không hoàn tác được/)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Thu hồi' }))
  await waitFor(() => expect(f.calls).toContainEqual(['apiKeys.revoke', { id: 'k1' }]))
})

test('admin space thấy tab Mọi khoá trong space, có cột người tạo', async () => {
  mountWith(fakeRpc({ spaces, apiKeys: [key()], apiKeysSpace: [key({ id: 'k9', name: 'Zapier đơn hàng', userName: 'Lan Nguyễn' })] }), <ApiKeys />)
  await userEvent.click(await screen.findByRole('tab', { name: 'Mọi khoá trong space' }))
  expect(await screen.findByText('Lan Nguyễn')).toBeTruthy()
  expect(screen.getByText('Zapier đơn hàng')).toBeTruthy()
})

async function createKey(f: ReturnType<typeof fakeRpc>) {
  mountWith(f, <ApiKeys />)
  await userEvent.click(await screen.findByRole('button', { name: 'Tạo khoá đầu tiên' }))
  await userEvent.type(screen.getByLabelText('Tên khoá'), 'CI báo giá')
  await userEvent.click(screen.getByRole('button', { name: 'Tạo khoá' }))
  await screen.findByDisplayValue(/^aris_/)
}

test('hộp khoá một lần: Esc và bấm nền không đóng; chỉ nút Xong đóng và khoá biến khỏi DOM', async () => {
  await createKey(fakeRpc({ spaces, apiKeys: [] }))
  await userEvent.keyboard('{Escape}')
  expect(screen.getByDisplayValue(/^aris_/)).toBeTruthy()
  fireEvent.pointerDown(document.querySelector('.ng-overlay')!)
  expect(screen.getByDisplayValue(/^aris_/)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Xong, anh đã lưu khoá' }))
  expect(screen.queryByDisplayValue(/^aris_/)).toBeNull()
  expect(document.body.textContent).not.toContain('aris_Nw8xYz12_')
})

test('tạo khoá: space đến muộn vẫn được chọn, gọi create với space đầu', async () => {
  const f = fakeRpc({ spaces, apiKeys: [] })
  await createKey(f)
  expect(f.calls.find(([n]: any) => n === 'apiKeys.create')![1]).toMatchObject({ spaceId: 's1' })
})

test('thu hồi được từ tab Mọi khoá trong space', async () => {
  const f = fakeRpc({ spaces, apiKeys: [], apiKeysSpace: [key({ id: 'k9', name: 'Zapier đơn hàng', userName: 'Lan Nguyễn' })] })
  mountWith(f, <ApiKeys />)
  await userEvent.click(await screen.findByRole('tab', { name: 'Mọi khoá trong space' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Thu hồi khoá Zapier đơn hàng' }))
  await userEvent.click(screen.getByRole('button', { name: 'Thu hồi' }))
  await waitFor(() => expect(f.calls).toContainEqual(['apiKeys.revoke', { id: 'k9' }]))
})
