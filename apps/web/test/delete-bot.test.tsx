import { screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { DeleteBot } from '../src/shell/DeleteBot.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { memView, mountWith } from './render-rpc.tsx'

const bin = { id: 'b2', name: 'Bin', mascot: 'lam', spaceName: 'Kế toán' }

test('nói rõ không khôi phục được, gợi ý Lưu trữ, chọn cách xử lý ghi chú', async () => {
  const f = fakeRpc({ memory: { 'bot:b2': memView(['a', 'b', 'c', 'd', 'e', 'f']) } })
  const archive = vi.fn()
  mountWith(f, <DeleteBot bot={bin} onClose={() => {}} onDeleted={() => {}} onArchive={archive} />)
  expect(await screen.findByText('Bin và lịch sử chat riêng với Bin bị xoá, không khôi phục được. Tin Bin đã viết trong nhóm vẫn giữ.')).toBeTruthy()
  expect(screen.getByText('Muốn giữ lại để dùng sau thì lưu trữ: Bin ẩn đi và khôi phục được trong Cài đặt.')).toBeTruthy()
  expect(await screen.findByText('Bin có 6 ghi chú riêng')).toBeTruthy()
  expect(screen.getByText('Mọi bot trong Kế toán sẽ đọc được 6 ghi chú này.')).toBeTruthy()
  await userEvent.click(screen.getByRole('radio', { name: /Xoá luôn ghi chú/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Xoá Bin' }))
  await waitFor(() => expect(f.calls).toContainEqual(['bots.remove', { id: 'b2', memory: 'delete' }]))
  expect(archive).not.toHaveBeenCalled()
})

test('Lưu trữ trong hộp xoá gọi onArchive, đóng hộp, không xoá', async () => {
  const f = fakeRpc(); const archive = vi.fn(); const close = vi.fn()
  mountWith(f, <DeleteBot bot={bin} onClose={close} onDeleted={() => {}} onArchive={archive} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Lưu trữ' }))
  expect(archive).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
  expect(f.calls.some(([k]) => k === 'bots.remove')).toBe(false)
})

test('bot đang lưu trữ: không có gợi ý Lưu trữ', async () => {
  mountWith(fakeRpc(), <DeleteBot archived bot={bin} onClose={() => {}} onDeleted={() => {}} />)
  await screen.findByRole('button', { name: 'Xoá Bin' })
  expect(screen.queryByRole('button', { name: 'Lưu trữ' })).toBeNull()
  expect(screen.queryByText(/Muốn giữ lại/)).toBeNull()
})

test('không có ghi chú: không hỏi cách xử lý, bỏ câu lịch sử được giữ cũ', async () => {
  const f = mountWith(fakeRpc(), <DeleteBot bot={bin} onClose={() => {}} onDeleted={() => {}} onArchive={() => {}} />)
  const del = await screen.findByRole('button', { name: 'Xoá Bin' })
  await waitFor(() => expect((del as HTMLButtonElement).disabled).toBe(false))
  expect(screen.queryByRole('radio')).toBeNull()
  expect(screen.queryByText(/Lịch sử trò chuyện được giữ lại/)).toBeNull()
  await userEvent.click(del)
  await waitFor(() => expect(f.calls).toContainEqual(['bots.remove', { id: 'b2', memory: 'delete' }]))
})

test('không tải được ghi chú: báo lỗi tại chỗ, Thử lại tải lại rồi xoá được', async () => {
  const f = fakeRpc({ memory: { 'bot:b2': memView(['a']) } })
  const get = f.rpc.memory.get
  let fail = true
  f.rpc.memory.get = (async (i: never) => { if (fail) throw new Error('mạng lỗi'); return get(i) }) as never
  mountWith(f, <DeleteBot bot={bin} onClose={() => {}} onDeleted={() => {}} onArchive={() => {}} />)
  expect((await screen.findByRole('alert')).textContent).toContain('Không tải được ghi chú của Bin.')
  expect(((screen.getByRole('button', { name: 'Xoá Bin' })) as HTMLButtonElement).disabled).toBe(true)
  fail = false
  await userEvent.click(screen.getByRole('button', { name: 'Thử lại' }))
  expect(await screen.findByText('Bin có 1 ghi chú riêng')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
  expect((screen.getByRole('button', { name: 'Xoá Bin' }) as HTMLButtonElement).disabled).toBe(false)
})
