import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { Settings } from '../src/settings/Settings.tsx'
import { fakeRpc } from './fake-rpc.ts'

const cred = (over: Record<string, unknown> = {}) => ({ id: 'c1', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-flash', 'mock-a'], ...over })
const openEdit = async (f = fakeRpc({ models: [cred()] })) => {
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}><Settings section="models" onClose={() => {}} /></RpcContext.Provider></QueryClientProvider>)
  await userEvent.click(await screen.findByRole('button', { name: 'Thao tác với DeepSeek' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Sửa khoá và model' }))
  await screen.findByLabelText('Khoá API mới')
  return f
}
const updates = (f: ReturnType<typeof fakeRpc>) => f.calls.filter(([k]) => k === 'models.update').map(([, v]) => v)
const save = () => screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement

test('thêm model: danh sách tự lấy bằng khoá đang lưu, không gửi khoá, lưu xong về danh sách', async () => {
  const f = await openEdit()
  expect(save().disabled).toBe(true)
  await userEvent.click(await screen.findByRole('checkbox', { name: /deepseek-v4-pro/ }))
  await userEvent.click(save())
  await waitFor(() => expect(updates(f)).toEqual([{ credentialId: 'c1', from: ['deepseek-flash', 'mock-a'], models: ['deepseek-flash', 'mock-a', 'deepseek-v4-pro'] }]))
  expect(f.calls).toContainEqual(['models.available', { credentialId: 'c1' }])
  expect(await screen.findByRole('button', { name: 'Thêm nhà cung cấp' })).toBeTruthy()
})

test('đổi khoá: kiểm tra bằng khoá mới, lưu kèm danh sách model cũ', async () => {
  const f = await openEdit()
  expect(screen.getByText(/giữ khoá đang dùng \(…7c3d\)/)).toBeTruthy()
  await userEvent.type(screen.getByLabelText('Khoá API mới'), 'sk-moi')
  await userEvent.click(screen.getByRole('button', { name: 'Kiểm tra' }))
  expect(await screen.findByText(/Kết nối được · 2 model/)).toBeTruthy()
  expect(f.calls).toContainEqual(['models.available', { credentialId: 'c1', apiKey: 'sk-moi' }])
  await userEvent.click(save())
  await waitFor(() => expect(updates(f)).toEqual([{ credentialId: 'c1', apiKey: 'sk-moi', from: ['deepseek-flash', 'mock-a'], models: ['deepseek-flash', 'mock-a'] }]))
})

test('bỏ model đang dùng: hiện câu cảnh báo của máy chủ, Huỷ thì không đổi, xác nhận mới gửi detach', async () => {
  const f = await openEdit(fakeRpc({ models: [cred()], updateWarning: '3 bot đang có model bị bỏ trong chuỗi' }))
  await userEvent.click(screen.getByRole('checkbox', { name: /mock-a/ }))
  await userEvent.click(save())
  let dialog = await screen.findByRole('alertdialog')
  expect(dialog.textContent).toContain('3 bot đang có model bị bỏ trong chuỗi')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Huỷ' }))
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect((screen.getByRole('checkbox', { name: /mock-a/ }) as HTMLInputElement).checked).toBe(false)
  await userEvent.click(save())
  dialog = await screen.findByRole('alertdialog')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Bỏ model' }))
  await waitFor(() => expect(updates(f).at(-1)).toEqual({ credentialId: 'c1', from: ['deepseek-flash', 'mock-a'], models: ['deepseek-flash'], detach: true }))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
})

test('không lấy được danh sách thì gõ tên model; bỏ hết model thì không lưu được', async () => {
  const f = await openEdit(fakeRpc({ models: [cred({ models: ['mock-a'] })], availableError: new Error('hỏng') }))
  await userEvent.click(screen.getByRole('checkbox', { name: /mock-a/ }))
  expect(save().disabled).toBe(true)
  await userEvent.type(await screen.findByLabelText('Thêm model'), 'm-moi')
  await userEvent.click(save())
  await waitFor(() => expect(updates(f)).toEqual([{ credentialId: 'c1', from: ['mock-a'], models: ['m-moi'] }]))
})

test('gói đăng nhập và nhà cung cấp đang tắt không có mục sửa', async () => {
  const f = fakeRpc({ models: [cred({ authKind: 'chatgpt' }), cred({ id: 'c2', label: 'Riêng', scope: 'personal', active: false })] })
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}><Settings section="models" onClose={() => {}} /></RpcContext.Provider></QueryClientProvider>)
  for (const name of ['Thao tác với DeepSeek', 'Thao tác với Riêng']) {
    await userEvent.click(await screen.findByRole('button', { name }))
    expect(screen.getByRole('menuitem', { name: 'Xoá nhà cung cấp' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'Sửa khoá và model' })).toBeNull()
    await userEvent.keyboard('{Escape}')
  }
})

test('đang lưu thì không huỷ hay quay lại được, kẻo tưởng đã huỷ mà vẫn đổi', async () => {
  const f = fakeRpc({ models: [cred()] })
  let done = () => {}
  const real = f.rpc.models.update
  f.rpc.models.update = (async (i: never) => { await new Promise<void>((r) => { done = r }); return real(i) }) as never
  await openEdit(f)
  await userEvent.type(screen.getByLabelText('Khoá API mới'), 'sk-moi')
  await userEvent.click(save())
  expect((await screen.findByRole('button', { name: 'Đang lưu' }) as HTMLButtonElement).disabled).toBe(true)
  expect((screen.getByRole('button', { name: 'Huỷ' }) as HTMLButtonElement).disabled).toBe(true)
  done()
  expect(await screen.findByRole('button', { name: 'Thêm nhà cung cấp' })).toBeTruthy()
})
