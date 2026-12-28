import { fireEvent, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test, vi } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { DuplicateBot } from '../src/shell/DuplicateBot.tsx'
import { fakeRpc } from './fake-rpc.ts'

function mount(f = fakeRpc({ copyInfo: { copyName: 'Bin (bản sao)', notes: 6, skills: 2, routines: 2 } }), onDone = vi.fn(), extra: { onClose?: () => void; onNotice?: (t: string) => void } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}><DuplicateBot bot={{ id: 'b2', name: 'Bin', mascot: 'lam' }} onClose={extra.onClose ?? (() => {})} onDone={onDone} onNotice={extra.onNotice} /></RpcContext.Provider></QueryClientProvider>)
  return { f, onDone }
}

test('điền sẵn tên bản sao, kể phần chép theo, ghi chú mặc định không chép', async () => {
  mount()
  expect(await screen.findByDisplayValue('Bin (bản sao)')).toBeTruthy()
  expect(screen.getByRole('dialog', { name: 'Nhân bản Bin' })).toBeTruthy()
  expect(screen.getByText('chỉ dẫn, model, chế độ duyệt, 2 skill, 2 lịch')).toBeTruthy()
  expect(screen.getByText('lịch sử chat, máy, bí mật, nhóm')).toBeTruthy()
  expect((screen.getByRole('checkbox', { name: 'Chép cả 6 ghi chú riêng' }) as HTMLInputElement).checked).toBe(false)
  expect(screen.getByText('Lịch tự động của bản sao ở trạng thái tạm dừng, bạn bật lại khi cần. Bản sao nằm cùng section với Bin.')).toBeTruthy()
})

test('không có skill, lịch thì Chép theo chỉ còn phần cấu hình', async () => {
  mount(fakeRpc({ copyInfo: { copyName: 'Bin (bản sao)', notes: 0, skills: 0, routines: 0 } }))
  await screen.findByDisplayValue('Bin (bản sao)')
  expect(screen.getByText('chỉ dẫn, model, chế độ duyệt')).toBeTruthy()
})

test('Nhân bản gửi tên và lựa chọn ghi chú, xong thì mở bot mới', async () => {
  const { f, onDone } = mount()
  const name = await screen.findByLabelText('Tên bot mới')
  await userEvent.clear(name); await userEvent.type(name, 'Bin 2')
  await userEvent.click(screen.getByRole('checkbox', { name: 'Chép cả 6 ghi chú riêng' }))
  await userEvent.click(screen.getByRole('button', { name: 'Nhân bản' }))
  expect(f.calls).toContainEqual(['bots.duplicate', { id: 'b2', name: 'Bin 2', withMemory: true }])
  expect(onDone).toHaveBeenCalledWith(expect.any(String))
})

test('trùng tên: lỗi hiện tại chỗ, hộp không đóng', async () => {
  const f = fakeRpc({ copyInfo: { copyName: 'Bin (bản sao)', notes: 0, skills: 0, routines: 0 } })
  f.rpc.bots.duplicate = (async () => { throw new Error('Tên "Bin" trùng một bot trong space, hãy chọn tên khác.') }) as never
  const { onDone } = mount(f)
  await screen.findByDisplayValue('Bin (bản sao)')
  expect(screen.queryByRole('checkbox')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Nhân bản' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Tên "Bin" trùng một bot trong space, hãy chọn tên khác.')
  expect(onDone).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog')).toBeTruthy()
})

test('tên trống thì nút Nhân bản tắt', async () => {
  mount()
  const name = await screen.findByLabelText('Tên bot mới')
  await userEvent.clear(name)
  expect((screen.getByRole('button', { name: 'Nhân bản' }) as HTMLButtonElement).disabled).toBe(true)
})

test('lịch một lần đã quá giờ không chép: báo một dòng ngắn sau khi nhân bản', async () => {
  const f = fakeRpc({ copyInfo: { copyName: 'Bin (bản sao)', notes: 0, skills: 0, routines: 1, skippedRoutines: 1 }, duplicateSkipped: 1 })
  const onNotice = vi.fn()
  const { onDone } = mount(f, vi.fn(), { onNotice })
  await screen.findByDisplayValue('Bin (bản sao)')
  await userEvent.click(screen.getByRole('button', { name: 'Nhân bản' }))
  expect(onDone).toHaveBeenCalled()
  expect(onNotice).toHaveBeenCalledWith('1 lịch chạy một lần đã quá giờ nên không chép.')
})

test('không bỏ lịch nào thì không báo', async () => {
  const onNotice = vi.fn()
  const { onDone } = mount(undefined, vi.fn(), { onNotice })
  await screen.findByDisplayValue('Bin (bản sao)')
  await userEvent.click(screen.getByRole('button', { name: 'Nhân bản' }))
  expect(onDone).toHaveBeenCalled()
  expect(onNotice).not.toHaveBeenCalled()
})

test('Esc và Huỷ đóng hộp, focus trả về chỗ cũ', async () => {
  const back = document.createElement('button'); document.body.appendChild(back); back.focus()
  const onClose = vi.fn()
  mount(undefined, vi.fn(), { onClose })
  await screen.findByDisplayValue('Bin (bản sao)')
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(onClose).toHaveBeenCalledTimes(1)
  await userEvent.click(screen.getByRole('button', { name: 'Huỷ' }))
  expect(onClose).toHaveBeenCalledTimes(2)
  back.remove()
})
