import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { Archived, dayLabel } from '../src/settings/Archived.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const now = new Date('2026-11-06T10:00:00+07:00')
const make = () => ({
  archivedBots: [
    { id: 'x1', name: 'Hà (bản sao)', mascot: 'ha', archivedAt: new Date('2026-11-05T09:00:00+07:00'), pausedRoutines: 1, groups: [], canEdit: true },
    { id: 'x2', name: 'Mai', mascot: 'mai', archivedAt: new Date('2026-11-02T09:00:00+07:00'), pausedRoutines: 0, groups: ['Báo cáo tuần'], canEdit: true },
  ],
  archivedGroups: [{ id: 'g9', name: 'Báo cáo tuần', archivedAt: new Date('2026-11-02T09:00:00+07:00'), canManage: true,
    members: [{ botId: 't', name: 'Tín', mascot: 'tin', archived: false }, { botId: 'a', name: 'Aris', mascot: 'aris', archived: false }, { botId: 'x2', name: 'Mai', mascot: 'mai', archived: true }] }],
})
const data = make() as never

test('dayLabel: hôm nay, hôm qua, còn lại dd/MM', () => {
  const n = new Date(2026, 10, 6, 10)
  expect(dayLabel(new Date(2026, 10, 6, 1), n)).toBe('hôm nay')
  expect(dayLabel(new Date(2026, 10, 5, 23), n)).toBe('hôm qua')
  expect(dayLabel(new Date(2026, 10, 2, 9), n)).toBe('02/11')
})

test('dòng bot và nhóm theo bản vẽ', async () => {
  vi.setSystemTime(now)
  mountWith(fakeRpc(make() as never), <Archived />)
  expect(await screen.findByText('Lưu trữ hôm qua · 1 lịch tạm dừng')).toBeTruthy()
  expect(screen.getByText('Lưu trữ 02/11 · trong nhóm Báo cáo tuần')).toBeTruthy()
  expect(screen.getByText('Tín, Aris, Mai · lưu trữ 02/11 · Mai đang lưu trữ, không nhận việc')).toBeTruthy()
  expect(screen.getByText('Xoá hẳn bot thì không khôi phục được. Nhóm chỉ khôi phục được khi còn ít nhất 2 bot chưa bị xoá.')).toBeTruthy()
  expect(screen.getByText('Bot và nhóm đã lưu trữ trong Cá nhân. Lịch tự động của bot khôi phục ở trạng thái tạm dừng.')).toBeTruthy()
  vi.useRealTimers()
})

test('khôi phục bot đổi dòng thành Đã khôi phục; tên mới thì ghi tên', async () => {
  const f = fakeRpc(make() as never)
  f.rpc.bots.restore = (async (i: { id: string }) => { f.calls.push(['bots.restore', i]); return { name: 'Mai (2)' } }) as never
  mountWith(f, <Archived />)
  const row = (await screen.findByText('Mai')).closest('li')!
  await userEvent.click(within(row).getByRole('button', { name: 'Khôi phục' }))
  expect(await within(row).findByText('Đã khôi phục với tên Mai (2)')).toBeTruthy()
  expect(within(row).queryByRole('button', { name: 'Xoá hẳn' })).toBeNull()
})

test('khôi phục bot giữ tên thì chỉ ghi Đã khôi phục, dòng còn tới khi tải lại', async () => {
  const f = fakeRpc(make() as never)
  mountWith(f, <Archived />)
  const row = (await screen.findByText('Hà (bản sao)')).closest('li')!
  await userEvent.click(within(row).getByRole('button', { name: 'Khôi phục' }))
  expect(await within(row).findByText('Đã khôi phục')).toBeTruthy()
  expect(f.calls).toContainEqual(['bots.restore', { id: 'x1' }])
})

test('Xoá hẳn mở hộp xoá không có gợi ý Lưu trữ', async () => {
  mountWith(fakeRpc(data), <Archived />)
  const row = (await screen.findByText('Hà (bản sao)')).closest('li')!
  await userEvent.click(within(row).getByRole('button', { name: 'Xoá hẳn' }))
  expect(await screen.findByRole('button', { name: 'Xoá Hà (bản sao)' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Lưu trữ' })).toBeNull()
})

test('khôi phục nhóm gọi groups.restore', async () => {
  const f = fakeRpc(make() as never)
  mountWith(f, <Archived />)
  const row = (await screen.findByText('Báo cáo tuần', { selector: '.arc-name' })).closest('li')!
  await userEvent.click(within(row).getByRole('button', { name: 'Khôi phục' }))
  await waitFor(() => expect(f.calls).toContainEqual(['groups.restore', { id: 'g9' }]))
  expect(await within(row).findByText('Đã khôi phục')).toBeTruthy()
})

test('nhóm khôi phục lỗi: hiện lời máy chủ dưới dòng', async () => {
  const f = fakeRpc(make() as never)
  f.rpc.groups.restore = (async () => { throw Object.assign(new Error('Nhóm cần ít nhất 2 bot chưa bị xoá.'), { code: 'BAD_REQUEST' }) }) as never
  mountWith(f, <Archived />)
  const row = (await screen.findByText('Báo cáo tuần', { selector: '.arc-name' })).closest('li')!
  await userEvent.click(within(row).getByRole('button', { name: 'Khôi phục' }))
  expect((await within(row).findByRole('alert')).textContent).toBe('Nhóm cần ít nhất 2 bot chưa bị xoá.')
})

test('nhóm dưới 2 thành viên: nút Khôi phục mờ; không quyền thì không có nút', async () => {
  const d = make()
  d.archivedGroups = [{ ...d.archivedGroups[0]!, members: [d.archivedGroups[0]!.members[0]!] }]
  d.archivedBots = [{ ...d.archivedBots[0]!, canEdit: false }]
  mountWith(fakeRpc(d as never), <Archived />)
  const row = (await screen.findByText('Báo cáo tuần', { selector: '.arc-name' })).closest('li')!
  expect((within(row).getByRole('button', { name: 'Khôi phục' }) as HTMLButtonElement).disabled).toBe(true)
  const bot = screen.getByText('Hà (bản sao)').closest('li')!
  expect(within(bot).queryByRole('button')).toBeNull()
})

test('trống: báo chưa có bot, chưa có nhóm', async () => {
  mountWith(fakeRpc(), <Archived />)
  expect(await screen.findByText('Chưa có bot nào lưu trữ.')).toBeTruthy()
  expect(await screen.findByText('Chưa có nhóm nào lưu trữ.')).toBeTruthy()
})

test('khôi phục bot làm mới danh sách bot lưu trữ', async () => {
  const f = fakeRpc(make() as never)
  mountWith(f, <Archived />)
  const row = (await screen.findByText('Hà (bản sao)')).closest('li')!
  const before = f.calls.filter(([k]) => k === 'bots.listArchived').length
  await userEvent.click(within(row).getByRole('button', { name: 'Khôi phục' }))
  await waitFor(() => expect(f.calls.filter(([k]) => k === 'bots.listArchived').length).toBeGreaterThan(before))
})

test('nhóm dưới 2 thành viên: nút Khôi phục mờ có lời giải thích', async () => {
  const d = make()
  d.archivedGroups = [{ ...d.archivedGroups[0]!, members: [d.archivedGroups[0]!.members[0]!] }]
  mountWith(fakeRpc(d as never), <Archived />)
  const row = (await screen.findByText('Báo cáo tuần', { selector: '.arc-name' })).closest('li')!
  expect(within(row).getByRole('button', { name: 'Khôi phục' }).getAttribute('title')).toBe('Nhóm cần ít nhất 2 bot chưa bị xoá.')
})
