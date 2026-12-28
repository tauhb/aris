import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { expect, test } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { DeleteBot } from '../src/shell/DeleteBot.tsx'
import { MemoryPanel } from '../src/shell/MemoryPanel.tsx'
import { fakeRpc } from './fake-rpc.ts'

const aris = { kind: 'bot' as const, id: 'b1', name: 'Aris', mascot: 'aris', me: false }
const me = { kind: 'user' as const, id: 'u1', name: 'Minh Anh', mascot: null, me: true }
const seed = () => fakeRpc({
  memory: {
    'bot:b1': { revision: 14, spaceId: 's1', spaceName: 'Cá nhân', canEdit: true, canAdd: true, last: null, items: [
      { id: 'bao0', text: 'Báo cáo gửi anh Tầu luôn làm dạng bảng.', by: aris, at: new Date(), canEdit: true },
      { id: 'kcs0', text: 'Kỳ chốt sổ là ngày 25 hằng tháng.', by: me, at: new Date(2026, 9, 28, 9), canEdit: true },
    ] },
    'shared:s1': { revision: 31, spaceId: 's1', spaceName: 'Phòng Kế toán', canEdit: false, canAdd: true, last: { by: { ...aris, name: 'Thu Ngân', mascot: 'mai' }, at: new Date(2026, 9, 30, 16, 2) }, items: [
      { id: 'mst0', text: 'Mã số thuế công ty: 0312 456 789.', by: { ...aris, id: 'b3', name: 'Thu Ngân', mascot: 'mai' }, at: new Date(2026, 9, 30), canEdit: true },
      { id: 'gio0', text: 'Giờ làm việc 8h–17h30.', by: { ...me, id: 'u3', name: 'Chị Lan', me: false }, at: new Date(2026, 9, 20), canEdit: false },
    ] },
  },
  openWork: { b1: { canEdit: true, items: [
    { id: 'w1', title: 'Đối soát hoá đơn tháng 10 với An Phát', note: 'Còn 3 hoá đơn chưa khớp', state: 'open', createdAt: new Date(), doneAt: null, dueAt: new Date(2026, 11, 2, 9, 0), mine: false },
    { id: 'w2', title: 'Tra công nợ An Phát tháng 9', note: null, state: 'done', createdAt: new Date(), doneAt: new Date(), dueAt: new Date(2026, 11, 1, 9, 0), mine: false },
  ] } },
})

function wrap(f: ReturnType<typeof fakeRpc>, ui: ReactNode) {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)
  return f
}
const bot = { id: 'b1', name: 'Aris', mascot: 'aris' }

test('ghi chú của bot: hiện mục kèm người ghi; sửa và lưu gửi đúng baseRevision', async () => {
  const f = wrap(seed(), <MemoryPanel bot={bot} tick={0} />)
  const card = await screen.findByRole('region', { name: 'Ghi chú của bạn' })
  expect(await within(card).findByText('Aris ghi · vừa xong')).toBeTruthy()
  expect(within(card).getByText('Bạn sửa · 28/10')).toBeTruthy()
  expect(within(card).getByText('2')).toBeTruthy()
  await userEvent.click(within(card).getAllByRole('button', { name: 'Sửa' })[1]!)
  const box = within(card).getByLabelText('Sửa ghi chú')
  await userEvent.clear(box); await userEvent.type(box, 'Kỳ chốt sổ là ngày 26.')
  await userEvent.click(within(card).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls).toContainEqual(['memory.update', { scope: 'bot', botId: 'b1', baseRevision: 14, items: [
    { id: 'bao0', text: 'Báo cáo gửi anh Tầu luôn làm dạng bảng.' }, { id: 'kcs0', text: 'Kỳ chốt sổ là ngày 26.' },
  ] }]))
  await userEvent.type(within(card).getByLabelText('Thêm ghi chú'), 'Gửi báo cáo trước 8h sáng.')
  await userEvent.click(within(card).getByRole('button', { name: 'Thêm' }))
  await waitFor(() => expect((f.calls.filter(([k]) => k === 'memory.update').at(-1)![1] as { baseRevision: number; items: unknown[] })).toMatchObject({ baseRevision: 15, items: [{ id: 'bao0' }, { id: 'kcs0' }, { text: 'Gửi báo cáo trước 8h sáng.' }] }))
})

test('lỗi xung đột hiện thông báo; "Giữ bản của tôi" lưu lại trên bản mới nhất', async () => {
  const f = seed(); f.data.conflicts = 1
  wrap(f, <MemoryPanel bot={bot} tick={0} />)
  const card = await screen.findByRole('region', { name: 'Ghi chú của bạn' })
  await userEvent.click((await within(card).findAllByRole('button', { name: 'Xoá' }))[0]!)
  const alert = await within(card).findByRole('alert')
  expect(alert.textContent).toContain('Ghi chú vừa đổi ở nơi khác.')
  expect(alert.textContent).toContain('Aris thêm 1 mục')
  await userEvent.click(within(alert).getByRole('button', { name: 'Giữ bản của tôi' }))
  await waitFor(() => expect(f.calls.filter(([k]) => k === 'memory.update').at(-1)![1]).toMatchObject({ baseRevision: 15, items: [{ id: 'kcs0' }, { id: 'zz00' }] }))
  await waitFor(() => expect(within(card).queryByRole('alert')).toBeNull())
})

test('việc đang làm: tick xong gọi openWork.update; việc đã xong thu gọn', async () => {
  const f = wrap(seed(), <MemoryPanel bot={bot} tick={0} />)
  const card = await screen.findByRole('region', { name: 'Việc đang làm' })
  await within(card).findByText('Đối soát hoá đơn tháng 10 với An Phát')
  expect(within(card).queryByText('Tra công nợ An Phát tháng 9')).toBeNull()
  expect(within(card).getByText('hạn 09:00 02/12')).toBeTruthy()
  await userEvent.click(within(card).getByRole('button', { name: 'Đã xong · 1' }))
  expect(within(card).getByText('Tra công nợ An Phát tháng 9')).toBeTruthy()
  await userEvent.click(within(card).getByRole('checkbox', { name: 'Đối soát hoá đơn tháng 10 với An Phát' }))
  await waitFor(() => expect(f.calls).toContainEqual(['openWork.update', { botId: 'b1', id: 'w1', state: 'done' }]))
})

test('GĐ 4: không điều khiển bot vẫn đánh dấu xong được việc của mình, không đụng việc khác', async () => {
  const f = seed(); const view = f.data.openWork.b1!
  view.canEdit = false; view.items[0]!.mine = true
  view.items.push({ ...view.items[0]!, id: 'w3', title: 'Việc cũ chưa gắn ai', mine: false })
  wrap(f, <MemoryPanel bot={bot} tick={0} />)
  const card = await screen.findByRole('region', { name: 'Việc đang làm' })
  expect(((await within(card).findByRole('checkbox', { name: 'Việc cũ chưa gắn ai' })) as HTMLInputElement).disabled).toBe(true)
  await userEvent.click(within(card).getByRole('checkbox', { name: 'Đối soát hoá đơn tháng 10 với An Phát' }))
  await waitFor(() => expect(f.calls).toContainEqual(['openWork.update', { botId: 'b1', id: 'w1', state: 'done' }]))
})

test('hộp xoá bot: chọn chuyển ghi chú vào memory chung rồi xoá', async () => {
  let deleted = false
  const f = wrap(seed(), <DeleteBot bot={{ ...bot, spaceName: 'Cá nhân' }} onClose={() => {}} onDeleted={() => { deleted = true }} />)
  const dlg = await screen.findByRole('alertdialog', { name: 'Xoá Aris?' })
  expect(await within(dlg).findByText('Aris có 2 ghi chú riêng')).toBeTruthy()
  expect((within(dlg).getByRole('radio', { name: /Chuyển ghi chú vào memory chung/ }) as HTMLInputElement).checked).toBe(true)
  await userEvent.click(within(dlg).getByRole('radio', { name: /Xoá luôn ghi chú/ }))
  await userEvent.click(within(dlg).getByRole('radio', { name: /Chuyển ghi chú vào memory chung/ }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Xoá Aris' }))
  await waitFor(() => expect(f.calls).toContainEqual(['bots.remove', { id: 'b1', memory: 'move' }]))
  await waitFor(() => expect(deleted).toBe(true))
})
