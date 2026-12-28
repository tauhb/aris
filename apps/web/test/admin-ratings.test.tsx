import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { AdminPage } from '../src/admin/AdminPage.tsx'
import { Ratings } from '../src/admin/Ratings.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { ADMIN_DATA, mountWith } from './admin-helpers.tsx'

afterEach(() => history.replaceState(null, '', '/'))

const summary = {
  total: 20, up: 15, down: 5, withComment: 4, satisfaction: 0.75, failed: 1,
  byDay: [{ day: '2026-11-29', up: 3, down: 1 }, { day: '2026-11-30', up: 5, down: 0 }],
  byBot: [{ botId: 'b1', name: 'Tín', up: 5, down: 4, failed: 1, needsReview: true }, { botId: 'b2', name: 'Lan', up: 10, down: 1, failed: 0, needsReview: false }],
  bySurface: [{ surface: 'web' as const, up: 12, down: 4 }, { surface: 'slack' as const, up: 3, down: 1 }],
  needsReviewBots: 1,
}
const row = { id: 'r1', botId: 'b1', botName: 'Tín', value: -1 as const, comment: 'Sai giá', surface: 'web' as const, createdAt: new Date(2026, 10, 30, 9, 0), rater: { kind: 'user' as const, name: 'Hà' }, answer: 'Giá 100k', link: null, testCaseId: null }

test('thẻ số liệu, biểu đồ, bảng theo bot có nhãn Cần xem và link tab Đánh giá', async () => {
  const f = fakeRpc({ adminRatings: { summary, rows: [row] } })
  mountWith(f, <Ratings />)
  await screen.findByRole('table', { name: 'Đánh giá theo bot' })
  const strip = document.querySelector('.adm-strip')!
  expect(strip.textContent).toContain('Hài lòng75%')
  expect(strip.textContent).toContain('Tổng đánh giá20')
  expect(strip.textContent).toContain('Có nhận xét4')
  expect(strip.querySelector('.adm-stat-warn')!.textContent).toBe('Bot cần xem1')
  expect(screen.getByRole('img', { name: /15 tốt, 5 chưa ổn/ })).toBeTruthy()
  const bots = screen.getByRole('table', { name: 'Đánh giá theo bot' })
  expect(within(bots).getByText('Cần xem')).toBeTruthy()
  expect(within(bots).getByRole('link', { name: 'Tín' }).getAttribute('href')).toBe('/app/b1?tab=ratings')
  expect(within(screen.getByRole('table', { name: 'Đánh giá theo nơi chấm' })).getByText('Slack')).toBeTruthy()
  expect(await screen.findByText('Sai giá')).toBeTruthy()
})

test('đổi 7 ngày gọi lại summary và list', async () => {
  const f = fakeRpc({ adminRatings: { summary } })
  mountWith(f, <Ratings />)
  fireEvent.click(await screen.findByRole('radio', { name: '7 ngày' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.ratings.summary', { days: 7 }]))
  await waitFor(() => expect(f.calls.some(([n, a]) => n === 'admin.ratings.list' && (a as { filter: { days: number } }).filter.days === 7)).toBe(true))
})

test('lọc bot và nơi chấm gửi filter', async () => {
  const f = fakeRpc({ adminRatings: { summary, rows: [row] } })
  mountWith(f, <Ratings />)
  await screen.findByRole('table', { name: 'Đánh giá theo bot' })
  fireEvent.change(screen.getByLabelText('Bot'), { target: { value: 'b2' } })
  fireEvent.change(screen.getByLabelText('Nơi chấm'), { target: { value: 'slack' } })
  await waitFor(() => expect(f.calls.some(([n, a]) => n === 'admin.ratings.list' && (a as { filter: Record<string, unknown> }).filter.botId === 'b2' && (a as { filter: Record<string, unknown> }).filter.surface === 'slack')).toBe(true))
})

test('chưa có đánh giá: câu trống', async () => {
  mountWith(fakeRpc({}), <Ratings />)
  expect(await screen.findByText('Chưa có đánh giá nào trong khoảng này.')).toBeTruthy()
})

test('90 ngày: đủ 90 cột, cuộn ngang được', async () => {
  const byDay = Array.from({ length: 90 }, (_, i) => ({ day: `d${i}`, up: 1, down: i % 2 }))
  mountWith(fakeRpc({ adminRatings: { summary: { ...summary, byDay } } }), <Ratings />)
  fireEvent.click(await screen.findByRole('radio', { name: '90 ngày' }))
  const img = await screen.findByRole('img', { name: /trong 90 ngày/ })
  expect(img.children).toHaveLength(90)
  expect(img.parentElement!.className).toBe('adm-rt-scroll')
})

test('trang quản trị: mục Đánh giá có chấm số bot cần xem; thành viên thường không vào được', async () => {
  const f = fakeRpc({ role: 'owner', admin: ADMIN_DATA, adminRatings: { summary } })
  mountWith(f, <AdminPage section="ratings" />)
  const nav = await screen.findByRole('navigation', { name: 'Mục quản trị' })
  const link = within(nav).getByRole('link', { name: /^Đánh giá/ })
  await waitFor(() => expect(link.textContent).toBe('Đánh giá1'))
  expect(link.getAttribute('aria-current')).toBe('page')
})

test('thành viên thường không gọi admin.ratings', async () => {
  const f = fakeRpc({ role: 'member' })
  mountWith(f, <AdminPage section="ratings" />)
  expect(await screen.findByText('Chỉ chủ sở hữu và quản trị mới vào trang quản trị.')).toBeTruthy()
  expect(f.calls.some(([n]) => n.startsWith('admin.'))).toBe(false)
})

test('đổi 90 → 7 ngày mà bot đang chọn rơi khỏi byBot: ô chọn vẫn hiện bot đó', async () => {
  const f = fakeRpc({ adminRatings: { summary, rows: [row] } })
  const orig = f.rpc.admin.ratings.summary
  f.rpc.admin.ratings.summary = (async (i: { days: 7 | 30 | 90 }) => { const r = await orig(i); return i.days === 7 ? { ...r, byBot: r.byBot.filter((b) => b.botId !== 'b1') } : r }) as typeof orig
  mountWith(f, <Ratings />)
  await screen.findByRole('table', { name: 'Đánh giá theo bot' })
  fireEvent.click(screen.getByRole('radio', { name: '90 ngày' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.ratings.summary', { days: 90 }]))
  fireEvent.change(screen.getByLabelText('Bot'), { target: { value: 'b1' } })
  fireEvent.click(screen.getByRole('radio', { name: '7 ngày' }))
  await waitFor(() => expect(within(screen.getByRole('table', { name: 'Đánh giá theo bot' })).queryByText('Tín')).toBeNull())
  const sel = screen.getByLabelText('Bot') as HTMLSelectElement
  expect(sel.value).toBe('b1')
  expect(within(sel).getByRole('option', { name: 'Tín' })).toBeTruthy()
})

test('đang tải thì ghi Đang tải…, không hiện câu chưa có đánh giá', () => {
  mountWith(fakeRpc({ adminRatings: { summary, rows: [row] } }), <Ratings />)
  expect(screen.getAllByText('Đang tải…').length).toBeGreaterThan(0)
  expect(screen.queryByText('Chưa có đánh giá nào trong khoảng này.')).toBeNull()
})
