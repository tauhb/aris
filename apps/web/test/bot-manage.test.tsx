import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { BotMoreMenu } from '../src/shell/BotManage.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

vi.mock('../src/lib/download.ts', () => ({ downloadText: vi.fn() }))

const open = async (name: string) => {
  await userEvent.click(screen.getByRole('button', { name: `Thêm thao tác với ${name}` }))
  return screen.getByRole('menu', { name: `Thao tác với ${name}` })
}

test('nút ⋯ mở menu theo bản vẽ: Nhân bản…, Export cấu hình…, Lưu trữ, Xoá …; mỗi mục gọi đúng việc rồi đóng menu', async () => {
  const h = { onDuplicate: vi.fn(), onArchive: vi.fn(), onDelete: vi.fn() }
  mountWith(fakeRpc(), <BotMoreMenu bot={{ id: 'b2', name: 'Bin' }} notes={0} canArchive {...h} />)
  const menu = await open('Bin')
  expect(within(menu).getAllByRole('menuitem').map((b) => b.textContent)).toEqual(['Nhân bản…', 'Export cấu hình…', 'Lưu trữkhôi phục được', 'Xoá Bin…'])
  expect(screen.getByRole('button', { name: 'Thêm thao tác với Bin' }).getAttribute('aria-expanded')).toBe('true')
  await userEvent.click(within(menu).getByRole('menuitem', { name: /Nhân bản/ })); expect(h.onDuplicate).toHaveBeenCalled()
  expect(screen.queryByRole('menu')).toBeNull()
  await userEvent.click(within(await open('Bin')).getByRole('menuitem', { name: /Lưu trữ/ })); expect(h.onArchive).toHaveBeenCalled()
  await userEvent.click(within(await open('Bin')).getByRole('menuitem', { name: 'Xoá Bin…' })); expect(h.onDelete).toHaveBeenCalled()
})

test('Aris: menu chỉ có Nhân bản và Export, không có Lưu trữ, Xoá', async () => {
  mountWith(fakeRpc(), <BotMoreMenu bot={{ id: 'b1', name: 'Aris' }} notes={0} canArchive={false} onDuplicate={() => {}} onArchive={() => {}} onDelete={() => {}} />)
  const menu = await open('Aris')
  expect(within(menu).getAllByRole('menuitem').map((b) => b.textContent)).toEqual(['Nhân bản…', 'Export cấu hình…'])
})

test('Export cấu hình… mở hộp: ô kèm ghi chú, Tải về tải tệp rồi đóng hộp', async () => {
  const f = fakeRpc()
  f.rpc.bots.export = (async (i: { id: string; withMemory: boolean }) => { f.calls.push(['bots.export', i]); return { fileName: 'bin.aris.json', content: '{}' } }) as never
  const dl = vi.mocked((await import('../src/lib/download.ts')).downloadText)
  mountWith(f, <BotMoreMenu bot={{ id: 'b2', name: 'Bin' }} notes={6} canArchive onDuplicate={() => {}} onArchive={() => {}} onDelete={() => {}} />)
  await userEvent.click(within(await open('Bin')).getByRole('menuitem', { name: /Export/ }))
  const dlg = screen.getByRole('dialog', { name: 'Export cấu hình Bin' })
  expect(within(dlg).getByText(/gồm tên, linh vật, chỉ dẫn và model\. Không có bí mật\./)).toBeTruthy()
  expect(within(dlg).getByText('bin.aris.json')).toBeTruthy()
  const box = within(dlg).getByRole('checkbox', { name: /Kèm 6 ghi chú riêng/ }) as HTMLInputElement
  expect(box.checked).toBe(false)
  await userEvent.click(box)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Tải về' }))
  await waitFor(() => expect(dl).toHaveBeenCalledWith('bin.aris.json', '{}', 'application/json'))
  expect(f.calls).toContainEqual(['bots.export', { id: 'b2', withMemory: true }])
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('hộp Export: không có ghi chú thì không có ô tick; Huỷ đóng hộp', async () => {
  mountWith(fakeRpc(), <BotMoreMenu bot={{ id: 'b2', name: 'Bin' }} notes={0} canArchive onDuplicate={() => {}} onArchive={() => {}} onDelete={() => {}} />)
  await userEvent.click(within(await open('Bin')).getByRole('menuitem', { name: /Export/ }))
  const dlg = screen.getByRole('dialog', { name: 'Export cấu hình Bin' })
  expect(within(dlg).queryByRole('checkbox')).toBeNull()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Huỷ' }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('lỗi export hiện trong hộp, hộp không đóng', async () => {
  const f = fakeRpc()
  f.rpc.bots.export = (async () => { throw new Error('Bot có quá nhiều skill để export') }) as never
  mountWith(f, <BotMoreMenu bot={{ id: 'b2', name: 'Bin' }} notes={0} canArchive onDuplicate={() => {}} onArchive={() => {}} onDelete={() => {}} />)
  await userEvent.click(within(await open('Bin')).getByRole('menuitem', { name: /Export/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Tải về' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Bot có quá nhiều skill để export')
  expect(screen.getByRole('dialog', { name: 'Export cấu hình Bin' })).toBeTruthy()
})

test('skill của người khác không vào tệp: tải xong hộp ở lại báo số skill bị bỏ, nút thành Xong', async () => {
  const f = fakeRpc()
  f.rpc.bots.export = (async () => ({ fileName: 'bin.aris.json', content: '{}', otherSkills: 2 })) as never
  mountWith(f, <BotMoreMenu bot={{ id: 'b2', name: 'Bin' }} notes={0} canArchive onDuplicate={() => {}} onArchive={() => {}} onDelete={() => {}} />)
  await userEvent.click(within(await open('Bin')).getByRole('menuitem', { name: /Export/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Tải về' }))
  expect((await screen.findByRole('status')).textContent).toBe('Đã tải về. 2 skill của người khác không được export.')
  await userEvent.click(screen.getByRole('button', { name: 'Xong' }))
  expect(screen.queryByRole('dialog')).toBeNull()
})
