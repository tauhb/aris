import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { expect, test, vi } from 'vitest'
import { type Rpc, RpcContext } from '../src/lib/rpc.ts'
import { BotPanel } from '../src/shell/BotPanel.tsx'
import { BotRatings } from '../src/shell/BotRatings.tsx'
import { ratingHref } from '../src/ratings/RatingList.tsx'
import { fakeRpc } from './fake-rpc.ts'

const summary = { total: 12, up: 8, down: 4, withComment: 3, satisfaction: 0.67, failed: 2, byDay: [], byBot: [], bySurface: [], needsReviewBots: 1 }
const row = (o: Record<string, unknown> = {}) => ({
  id: 'r1', botId: 'b1', botName: 'Aris', value: -1 as const, comment: 'Sai giá', surface: 'web' as const, createdAt: new Date(), rater: { kind: 'user' as const, name: 'Minh' },
  answer: 'Giá là 100k', link: { kind: 'thread' as const, botId: 'b1', userId: 'u9' }, testCaseId: null, ...o,
})
const needs = { down: 3, failed: 2, since: new Date(2026, 10, 24), version: 5 as number | null }

function ratingsRpc(over: Record<string, unknown> = {}) {
  const ratings = {
    summary: vi.fn(async () => summary), list: vi.fn(async () => ({ rows: [row()], next: null })), clear: vi.fn(async () => ({ ok: true as const })),
    prefill: vi.fn(async () => ({ message: 'Giá bao nhiêu?', rubric: 'Nêu đúng giá', testCaseId: null })), ...over,
  }
  const create = vi.fn(async (a: { input: object }) => ({ id: 't1', position: 0, mustInclude: [], mustExclude: [], rubric: '', source: 'feedback', message: '', ...a.input }))
  const rpc = {
    bots: {
      ratings, improve: { get: async () => null, history: async () => [] },
      tests: { create },
    },
  } as unknown as Rpc
  return { rpc, ratings, create }
}
const mount = (rpc: Rpc, ui: ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={qc}><RpcContext.Provider value={rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)
  return qc
}
const botOf = (extra = {}) => ({ ...fakeRpc().data.bots[0]!, needsReview: null, ...extra })

test('tab Đánh giá chỉ hiện với người quản lý; phím mũi tên đi qua 3 tab', async () => {
  const f = fakeRpc()
  const r = ratingsRpc()
  Object.assign(f.rpc.bots, r.rpc.bots)
  mount(f.rpc, <BotPanel bot={botOf()} spaceName="S" onPatch={async () => {}} />)
  const tabs = () => within(screen.getByRole('tablist', { name: /^Ngăn của/ })).getAllByRole('tab').map((t) => t.textContent)
  expect(tabs()).toEqual(['Cài đặt', 'Hoạt động', 'Đánh giá'])
  screen.getByRole('tab', { name: 'Cài đặt' }).focus()
  await userEvent.keyboard('{ArrowRight}{ArrowRight}')
  expect(screen.getByRole('tab', { name: 'Đánh giá' }).getAttribute('aria-selected')).toBe('true')
  await userEvent.keyboard('{ArrowRight}')
  expect(screen.getByRole('tab', { name: 'Cài đặt' }).getAttribute('aria-selected')).toBe('true')
  await userEvent.keyboard('{ArrowLeft}')
  expect(screen.getByRole('tab', { name: 'Đánh giá' }).getAttribute('aria-selected')).toBe('true')
  expect(await screen.findByText('Sai giá')).toBeTruthy()
})

test('không quản lý được thì không có tab Đánh giá và không tải gì', () => {
  const r = ratingsRpc()
  const f = fakeRpc(); Object.assign(f.rpc.bots, r.rpc.bots)
  mount(f.rpc, <BotPanel bot={botOf({ canManage: false })} spaceName="S" onPatch={async () => {}} />)
  expect(within(screen.getByRole('tablist', { name: /^Ngăn của/ })).getAllByRole('tab').map((t) => t.textContent)).toEqual(['Cài đặt', 'Hoạt động'])
  expect(r.ratings.summary).not.toHaveBeenCalled()
})

test('chấm Cần xem trên tab khi chưa mở tab; mở tab thì mất; initialTab mở thẳng Đánh giá', async () => {
  const f = fakeRpc(); const r = ratingsRpc(); Object.assign(f.rpc.bots, r.rpc.bots)
  const b = botOf({ needsReview: needs })
  mount(f.rpc, <BotPanel bot={b} spaceName="S" onPatch={async () => {}} initialTab={{ tab: 'ratings', n: 1 }} />)
  expect(screen.getByRole('tab', { name: 'Đánh giá' }).getAttribute('aria-selected')).toBe('true')
  expect(screen.queryByRole('img', { name: 'Cần xem' })).toBeNull()
  await userEvent.click(screen.getByRole('tab', { name: 'Cài đặt' }))
  expect(screen.getByRole('img', { name: 'Cần xem' })).toBeTruthy()
})

test('băng Cần xem: Đã xem gọi clear; Cải thiện bot gọi onImprove', async () => {
  const r = ratingsRpc(); const onImprove = vi.fn()
  const qc = mount(r.rpc, <BotRatings bot={botOf({ needsReview: needs })} meId="u1" onImprove={onImprove} />)
  const inval = vi.spyOn(qc, 'invalidateQueries')
  expect(await screen.findByText(/3 👎 và 2 lượt lỗi từ khi áp phiên bản 5 \(24\/11\)/)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Đã xem' }))
  await waitFor(() => expect(r.ratings.clear).toHaveBeenCalledWith({ botId: 'b1' }))
  await waitFor(() => expect(inval).toHaveBeenCalledWith({ queryKey: ['bots'] }))
  await userEvent.click(screen.getByRole('button', { name: 'Cải thiện bot' }))
  expect(onImprove).toHaveBeenCalled()
})

test('băng Cần xem không có phiên bản: chỉ ghi từ ngày', async () => {
  const r = ratingsRpc()
  mount(r.rpc, <BotRatings bot={botOf({ needsReview: { ...needs, version: null } })} />)
  expect(await screen.findByText('3 👎 và 2 lượt lỗi từ 24/11')).toBeTruthy()
})

test('không có nhãn: chỉ nút Cải thiện bot; không truyền onImprove thì không có nút', async () => {
  const r = ratingsRpc()
  mount(r.rpc, <BotRatings bot={botOf()} onImprove={() => {}} />)
  expect(await screen.findByRole('button', { name: 'Cải thiện bot' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Đã xem' })).toBeNull()
  expect(await screen.findByText('Hài lòng · 30 ngày')).toBeTruthy()
})

test('có phiên mở: thẻ trạng thái với nút Mở thay cho băng', async () => {
  const r = ratingsRpc(); const onImprove = vi.fn()
  ;(r.rpc.bots.improve as unknown as { get: () => Promise<unknown> }).get = async () => ({ id: 'i1', status: 'testing' })
  mount(r.rpc, <BotRatings bot={botOf({ needsReview: needs })} onImprove={onImprove} />)
  expect(await screen.findByText('Đang chạy thử đề xuất…')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Đã xem' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Mở' }))
  expect(onImprove).toHaveBeenCalled()
})

test('mặc định lọc 👎 có nhận xét; trống thì báo không có đánh giá', async () => {
  const r = ratingsRpc({ list: vi.fn(async () => ({ rows: [], next: null })) })
  mount(r.rpc, <BotRatings bot={botOf()} />)
  expect(await screen.findByText('Chưa có đánh giá nào trong 30 ngày.')).toBeTruthy()
  expect(r.ratings.list).toHaveBeenCalledWith({ botId: 'b1', filter: { days: 30, value: -1, withComment: true }, cursor: null })
})

test('Thêm vào bộ câu thử: prefill rồi lưu gửi ratingId; dòng đã có câu hiện chữ xanh', async () => {
  const r = ratingsRpc({ list: vi.fn(async () => ({ rows: [row(), row({ id: 'r2', testCaseId: 't9', comment: 'Lạc đề' })], next: null })) })
  mount(r.rpc, <BotRatings bot={botOf()} meId="u1" />)
  await screen.findByText('Sai giá')
  expect(screen.getByText('Đã ở bộ câu thử')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Thêm vào bộ câu thử' }))
  await waitFor(() => expect(r.ratings.prefill).toHaveBeenCalledWith({ botId: 'b1', ratingId: 'r1' }))
  const dlg = await screen.findByRole('dialog')
  expect((within(dlg).getByLabelText('Tin nhắn của khách') as HTMLTextAreaElement).value).toBe('Giá bao nhiêu?')
  expect((within(dlg).getByLabelText(/Tiêu chí chấm/) as HTMLTextAreaElement).value).toBe('Nêu đúng giá')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(r.create).toHaveBeenCalledWith({ botId: 'b1', input: { message: 'Giá bao nhiêu?', mustInclude: [], mustExclude: [], rubric: 'Nêu đúng giá' }, ratingId: 'r1' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('link Mở hội thoại theo loại', () => {
  expect(ratingHref({ kind: 'thread', botId: 'b1', userId: 'u1' }, 'u1')).toBe('/app/b1')
  expect(ratingHref({ kind: 'thread', botId: 'b1', userId: 'u9' }, 'u1')).toBe('/app/b1?xem=u9')
  expect(ratingHref({ kind: 'group', groupId: 'g1' })).toBe('/app/g/g1')
  expect(ratingHref({ kind: 'channel', channelThreadId: 'c1' })).toBe('/app/inbox/c1')
  expect(ratingHref(null)).toBeNull()
})
