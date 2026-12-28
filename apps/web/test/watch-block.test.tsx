import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import type { WatchBot, WatchItemRow, WatchRow } from '@aris/contracts'
import { WatchBlock } from '../src/today/WatchBlock.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const now = new Date().toISOString()
const item = (o: Partial<WatchItemRow>): WatchItemRow => ({ id: 'i1', routineId: 'r1', botId: 'b1', botName: 'Aris', title: 'Mail thường', summary: 'Tóm tắt thường', urgent: false, createdAt: now, ...o })
const watch = (o: Partial<WatchRow> = {}): WatchRow => ({ id: 'w1', name: 'Theo dõi', instruction: 'mail từ khách có chữ hợp đồng', botId: 'b1', botName: 'Aris', schedule: { kind: 'hourly' }, enabled: true, lastRunAt: null, ...o })
const bots: WatchBot[] = [{ id: 'b1', name: 'Aris', gmail: true, calendar: false }, { id: 'b2', name: 'Lan', gmail: false, calendar: false }]
const mount = (o: { items?: WatchItemRow[]; watches?: WatchRow[]; bots?: WatchBot[]; error?: string } = {}) => {
  const f = fakeRpc({ todayWatches: { watches: o.watches ?? [], bots: o.bots ?? bots }, todayWatchError: o.error })
  return mountWith(f, <WatchBlock items={o.items ?? []} />)
}
afterEach(() => { vi.restoreAllMocks() })

test('mục gấp có nhãn Gấp và đứng trước mục thường', async () => {
  mount({ items: [item({ id: 'i1', title: 'Mail thường' }), item({ id: 'i2', title: 'Khách đòi gấp', urgent: true })] })
  const rows = await screen.findAllByRole('listitem')
  expect(within(rows[0]!).getByText('Khách đòi gấp')).toBeTruthy()
  expect(within(rows[0]!).getByText('Gấp')).toBeTruthy()
  expect(within(rows[1]!).queryByText('Gấp')).toBeNull()
  expect(within(rows[1]!).getByText('Tóm tắt thường')).toBeTruthy()
  expect(within(rows[1]!).getByText('Aris')).toBeTruthy()
})

test('bấm Xong gọi watchItems.done với id', async () => {
  const f = mount({ items: [item({ id: 'i9' })] })
  await userEvent.click(await screen.findByRole('button', { name: 'Xong' }))
  await waitFor(() => expect(f.calls).toContainEqual(['today.watchItems.done', { id: 'i9' }]))
})

test('danh sách Theo dõi: lời, bot, lịch; công tắc tắt gọi update enabled:false', async () => {
  const f = mount({ watches: [watch({ schedule: { kind: 'daily', at: '07:30' } })] })
  expect(await screen.findByText('mail từ khách có chữ hợp đồng')).toBeTruthy()
  expect(screen.getByText('Bot: Aris')).toBeTruthy()
  expect(screen.getByText('Mỗi ngày lúc 07:30')).toBeTruthy()
  await userEvent.click(screen.getByRole('switch'))
  await waitFor(() => expect(f.calls).toContainEqual(['today.watches.update', { id: 'w1', enabled: false }]))
})

test('Xoá có xác nhận; từ chối thì không gọi remove', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
  const f = mount({ watches: [watch()] })
  const btn = await screen.findByRole('button', { name: 'Xoá' })
  await userEvent.click(btn)
  expect(confirm).toHaveBeenCalledWith('Xoá Theo dõi này?')
  expect(f.calls.some((c) => c[0] === 'today.watches.remove')).toBe(false)
  await userEvent.click(btn)
  await waitFor(() => expect(f.calls).toContainEqual(['today.watches.remove', { id: 'w1' }]))
})

test('form tạo gửi đúng botId, instruction và lịch daily 08:00; bot không có Gmail/Lịch không chọn được', async () => {
  const f = mount()
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm theo dõi' }))
  const lan = screen.getByRole('radio', { name: /Lan/ })
  expect(lan).toHaveProperty('disabled', true)
  expect(screen.getByText(/chưa có Gmail\/Lịch/)).toBeTruthy()
  await userEvent.type(screen.getByLabelText('Canh gì?'), 'mail từ khách có chữ hợp đồng')
  await userEvent.click(screen.getByRole('radio', { name: 'Mỗi ngày' }))
  expect(screen.getByLabelText('Giờ')).toHaveProperty('value', '08:00')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls).toContainEqual(['today.watches.create', { botId: 'b1', instruction: 'mail từ khách có chữ hợp đồng', schedule: { kind: 'daily', at: '08:00' } }]))
})

test('không bot nào dùng được: báo và có link tới kết nối', async () => {
  mount({ bots: [{ id: 'b2', name: 'Lan', gmail: false, calendar: false }] })
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm theo dõi' }))
  expect(screen.getByText('Chưa có bot nào nối Gmail hoặc Lịch cho bạn.')).toBeTruthy()
  expect(screen.getByRole('link', { name: /kết nối/i })).toHaveProperty('pathname', '/app/skills/connections')
})

test('lỗi từ máy chủ hiện ngay dưới form', async () => {
  mount({ error: 'Bot này chưa nối Google' })
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm theo dõi' }))
  await userEvent.type(screen.getByLabelText('Canh gì?'), 'mail khách')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Bot này chưa nối Google')
})
