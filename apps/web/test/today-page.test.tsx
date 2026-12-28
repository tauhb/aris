import { render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RpcContext } from '../src/lib/rpc.ts'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import type { TodayOverview } from '@aris/contracts'
import { TodayPage } from '../src/pages/TodayPage.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const since = '2026-11-24T02:05:00Z'
const overview = (over: Partial<TodayOverview> = {}): TodayOverview => ({
  enabled: true, mine: true, isAdmin: true, night: { night: '2026-11-26', state: 'done' },
  report: {
    day: '2026-11-26',
    body: {
      runs: [{ botId: 'b1', botName: 'Aris', runs: 10, failed: 1 }, { botId: 'b2', botName: 'Lan', runs: 4, failed: 0 }],
      routines: { runs: 6, failed: 1, failedList: [{ routineId: 'r1', name: 'Báo cáo kho tuần' }] },
      cost: { usd: 0.42, limitUsd: 20, share: 0.38 },
      waiting: { cards: 2, suggestions: 1, staleWork: 1 },
      highlights: [
        { text: 'Trả lời 9 khách hỏi giá máy lọc', botId: 'b2', threadId: 't1', runId: 'r1', minutesSaved: 70, why: 'x' },
        { text: 'Gộp doanh số tuần 47 từ 3 file Excel', botId: 'b1', threadId: 't2', runId: 'r2', minutesSaved: 80, why: 'y' },
      ],
    },
  },
  cards: [
    { botId: 'b1', botName: 'Aris', threadId: 't2', messageId: 'm1', runId: 'r2', kind: 'tool-approval', late: false, since: '2026-11-27T00:40:00Z',
      card: { kind: 'tool-approval', id: 'c1', botId: 'b1', tool: 'write_file', summary: '/tmp/bao-cao.md', source: 'bot', reason: null, state: 'waiting', since: '2026-11-27T00:40:00Z' } },
    { botId: 'b2', botName: 'Lan', threadId: 't1', messageId: 'm2', runId: null, kind: 'ask', late: true, since,
      card: { kind: 'ask', id: 'c2', botId: 'b2', question: 'Lịch trực Tết chia theo tuần hay theo ngày?', options: [], multiple: false, allowText: true, state: 'timeout', since } },
  ],
  suggestions: [{
    id: 's1', botId: 'b2', botName: 'Lan', title: 'Nhắc khách Thành Đạt ký hợp đồng bảo trì trước 30/11', draft: 'Nhắc anh Tuấn ký hợp đồng.', night: '2026-11-26', createdAt: '2026-11-27T00:00:00Z',
    evidence: [
      { kind: 'message', sourceId: 'm9', quote: 'anh Tuấn bên Thành Đạt hẹn cuối tháng này ký bản bảo trì', label: 'Bạn nhắn Lan · 21/11', link: '/app/b2#msg-m9' },
      { kind: 'open_work', sourceId: 'w1', quote: 'Hợp đồng Thành Đạt: chờ khách gửi bản ký', label: 'Lan ghi · 22/11', link: null },
    ],
  }],
  openWork: [
    { id: 'w1', botId: 'b2', botName: 'Lan', title: 'Hợp đồng Thành Đạt: chờ khách gửi bản ký', updatedAt: new Date(Date.now() - 9 * 86_400_000).toISOString(), stale: true, dueAt: null, owed: false },
    { id: 'w2', botId: 'b1', botName: 'Aris', title: 'So giá 3 nhà cung cấp lõi lọc', updatedAt: new Date().toISOString(), stale: false, dueAt: null, owed: false },
  ],
  badge: 3, watches: [], watchItems: [], workflowApprovals: [], ...over,
})
const mount = (o: Partial<TodayOverview> = {}) => mountWith(fakeRpc({ todayOverview: overview(o) }), <TodayPage />)
afterEach(() => { history.replaceState(null, '', '/'); localStorage.clear() })

test('đủ bốn khối: báo cáo, giờ tiết kiệm có nhãn AI ước lượng, thẻ chờ, đề xuất, việc dở', async () => {
  mount()
  expect(await screen.findByText('Hôm qua bot đã làm')).toBeTruthy()
  expect(screen.getByText('$0,42')).toBeTruthy()
  expect(screen.getByText('38% trần tháng $20')).toBeTruthy()
  expect(screen.getByText('≈ 2,5 giờ')).toBeTruthy()
  expect(screen.getAllByRole('link', { name: 'Mở luồng' })).toHaveLength(2)
  expect(screen.getAllByText('AI ước lượng').length).toBeGreaterThan(2)
  expect(screen.getByText('Cần bạn trả lời')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Cho phép một lần' })).toBeTruthy()
  expect(screen.getByText('Bot đã thôi chờ', { selector: '.today-tag' })).toBeTruthy()
  expect(screen.getByRole('heading', { name: 'Đề xuất' })).toBeTruthy()
  expect(screen.getByText('Nhắc khách Thành Đạt ký hợp đồng bảo trì trước 30/11')).toBeTruthy()
  expect(screen.getByRole('heading', { name: 'Việc dở' })).toBeTruthy()
  expect(screen.getByText('lâu · 9 ngày')).toBeTruthy()
})

test('việc cần xử lý đứng trên báo cáo hôm qua (Vịnh: việc cần xử lý lên đầu)', async () => {
  mount()
  const report = await screen.findByText('Hôm qua bot đã làm')
  expect(screen.getByText('Cần bạn trả lời').compareDocumentPosition(report) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

test('"Làm việc này": today.accept, nháp vào aris.draft.<bot>, chuyển tới /app/<bot>; dẫn chứng mở ra được', async () => {
  const f = mount()
  await userEvent.click(await screen.findByRole('button', { name: /2 dẫn chứng/ }))
  expect(screen.getByText(/anh Tuấn bên Thành Đạt hẹn cuối tháng/).closest('blockquote')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Mở tin trong hội thoại' })).toBeTruthy()
  // Chỉ một nhãn theo loại nguồn, không lặp dòng "Tin nhắn" nữa.
  expect(screen.getAllByText('Tin nhắn')).toHaveLength(1)
  await userEvent.click(screen.getByRole('button', { name: 'Làm việc này' }))
  await waitFor(() => expect(location.pathname).toBe('/app/b2'))
  expect(f.calls.find(([n]) => n === 'today.accept')?.[1]).toEqual({ id: 's1' })
  expect(localStorage.getItem('aris.draft.b2')).toBe('Nhắc anh Tuấn ký hợp đồng.')
})

test('"Làm việc này" không ghi đè nháp chưa gửi: nối nháp mới xuống dưới sau hai dòng trống', async () => {
  localStorage.setItem('aris.draft.b2', 'Đang gõ dở')
  mount()
  await userEvent.click(await screen.findByRole('button', { name: 'Làm việc này' }))
  await waitFor(() => expect(location.pathname).toBe('/app/b2'))
  expect(localStorage.getItem('aris.draft.b2')).toBe('Đang gõ dở\n\nNhắc anh Tuấn ký hợp đồng.')
})

test('"Bỏ qua" rồi "Sai" rồi "Bỏ qua đề xuất": today.dismiss reason wrong, thẻ biến mất', async () => {
  const f = mount()
  await userEvent.click(await screen.findByRole('button', { name: 'Bỏ qua' }))
  const confirm = screen.getByRole('button', { name: 'Bỏ qua đề xuất' }) as HTMLButtonElement
  expect(confirm.disabled).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: 'Sai' }))
  expect(screen.getByRole('button', { name: 'Sai' }).getAttribute('aria-pressed')).toBe('true')
  await userEvent.click(confirm)
  await waitFor(() => expect(screen.queryByText('Nhắc khách Thành Đạt ký hợp đồng bảo trì trước 30/11')).toBeNull())
  expect(f.calls.find(([n]) => n === 'today.dismiss')?.[1]).toEqual({ id: 's1', reason: 'wrong' })
})

test('câu hỏi đã thôi chờ: gõ trả lời, xem trước, "Gửi" gọi today.answerExpired', async () => {
  const f = mount()
  const box = await screen.findByRole('textbox', { name: 'Câu trả lời' })
  await userEvent.type(box, 'Theo ngày')
  expect(screen.getByText(/Trả lời câu hỏi lúc/).textContent).toContain('Theo ngày')
  await userEvent.click(screen.getByRole('button', { name: 'Gửi cho Lan' }))
  await waitFor(() => expect(f.calls.find(([n]) => n === 'today.answerExpired')?.[1]).toEqual({ messageId: 'm2', cardId: 'c2', answer: 'Theo ngày' }))
  await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Câu trả lời' })).toBeNull())
})

test('thao tác trên thẻ sống (AskCard) xong thì today.overview được gọi lại', async () => {
  const live = { botId: 'b1', botName: 'Aris', threadId: 't2', messageId: 'm7', runId: null, kind: 'ask', late: false, since: null,
    card: { kind: 'ask', id: 'c7', botId: 'b1', question: 'Gửi bản nào?', options: [], multiple: false, allowText: true, state: 'waiting', since } }
  const f = mount({ cards: [live] })
  const box = await screen.findByRole('textbox', { name: 'Câu trả lời' })
  await waitFor(() => expect(f.calls.filter(([n]) => n === 'today.overview')).toHaveLength(1))
  await userEvent.type(box, 'Bản 2')
  await userEvent.click(screen.getByRole('button', { name: 'Gửi' }))
  await waitFor(() => expect(f.calls.find(([n]) => n === 'human.answer')).toBeTruthy())
  await waitFor(() => expect(f.calls.filter(([n]) => n === 'today.overview').length).toBeGreaterThan(1))
})

test('thẻ app-public: Duyệt gọi apps.answerPublic rồi today.overview gọi lại', async () => {
  const live = { botId: 'b1', botName: 'Aris', threadId: 't2', messageId: 'm8', runId: null, kind: 'app-public', late: false, since: null,
    card: { kind: 'app-public', id: 'c8', botId: 'b1', pageId: 'p1', title: 'Doanh số', version: 3, pin: false, expiresAt: null, needPassword: false, tainted: false, state: 'waiting', since } }
  const f = fakeRpc({ todayOverview: overview({ cards: [live] }) })
  const answered: unknown[] = []
  f.rpc.apps = { answerPublic: async (i: unknown) => { answered.push(i); return { ok: true } }, get: async () => ({ page: { id: 'p1', public: false, hasPassword: false, expiresAt: null, expired: false }, versions: [] }) } as never
  mountWith(f, <TodayPage />)
  await userEvent.click(await screen.findByRole('button', { name: 'Duyệt và mở link' }))
  await waitFor(() => expect(answered).toEqual([{ cardId: 'c8', decision: 'approved' }]))
  await waitFor(() => expect(f.calls.filter(([n]) => n === 'today.overview').length).toBeGreaterThan(1))
})

test('công ty chưa bật: quản trị có link Bật ở Quản trị, người khác thì không', async () => {
  const { unmount } = (() => { mount({ enabled: false, isAdmin: true, report: null, night: null, cards: [], suggestions: [], openWork: [] }); return { unmount: () => {} } })()
  expect(await screen.findByText('Trợ lý chủ động chưa bật cho công ty')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Bật ở Quản trị' }).getAttribute('href')).toBe('/admin')
  unmount()
})

test('công ty chưa bật, không phải admin: không có link', async () => {
  mount({ enabled: false, isAdmin: false, report: null, night: null, cards: [], suggestions: [], openWork: [] })
  expect(await screen.findByText('Trợ lý chủ động chưa bật cho công ty')).toBeTruthy()
  expect(screen.queryByRole('link', { name: 'Bật ở Quản trị' })).toBeNull()
})

test('đêm qua chạm trần: dải cảnh báo, báo cáo chỉ có số liệu (không giờ tiết kiệm)', async () => {
  const o = overview()
  o.report!.body.highlights = undefined
  mount({ night: { night: '2026-11-26', state: 'skipped_budget' }, report: o.report, suggestions: [] })
  expect(await screen.findByText(/Đêm qua trợ lý không chạy vì bạn đã dùng hết trần chi phí/)).toBeTruthy()
  expect(screen.queryByText('Giờ tiết kiệm')).toBeNull()
})

test('không có gì: "Không có gì cần bạn" và dòng tóm tắt', async () => {
  mount({ cards: [], suggestions: [], openWork: [], badge: 0 })
  expect(await screen.findByText('Không có gì cần bạn')).toBeTruthy()
  expect(screen.getByText(/Hôm qua bot làm 14 lượt/)).toBeTruthy()
  expect(within(document.body).queryByText('Cần bạn trả lời')).toBeNull()
})

test('phụ đề trang chào bằng nguyên tên hiển thị, không lấy cuối tên', async () => {
  mount()
  expect(await screen.findByText(/chào buổi (sáng|chiều|tối), Minh Anh$/)).toBeTruthy()
})

test('thẻ còn sống: link "Mở trong hội thoại" nằm trong cùng khung với thẻ', async () => {
  mount()
  const link = (await screen.findAllByRole('link', { name: 'Mở trong hội thoại' }))[0]!
  expect(link.closest('.today-card.live')).toBeTruthy()
})

test('NC21b: có Theo dõi thì hiện khối "Theo dõi của tôi" và trang không còn là trống', async () => {
  mountWith(fakeRpc({ todayOverview: overview({ cards: [], suggestions: [], openWork: [], watches: [{ id: 'w1', name: 'x', instruction: 'mail khách', botId: 'b1', botName: 'Aris', schedule: { kind: 'every3h' }, enabled: true, lastRunAt: null }] }) }), <TodayPage />)
  expect(await screen.findByRole('heading', { name: 'Theo dõi của tôi' })).toBeTruthy()
  expect(screen.queryByText('Không có gì cần bạn')).toBeNull()
})

const owed = { id: 'p1', botId: 'b2', botName: 'Lan', title: 'Gửi bảng giá cho chị Mai', updatedAt: new Date().toISOString(), stale: false, dueAt: new Date(Date.now() - 3 * 86_400_000).toISOString(), owed: true }

test('GĐ 4: "Bot còn nợ bạn" tách khỏi Việc dở; Xong thì dòng biến mất; trang không còn là trống', async () => {
  const f = mount({ cards: [], suggestions: [], openWork: [owed], badge: 0 })
  const sec = await screen.findByRole('region', { name: 'Bot còn nợ bạn' })
  expect(within(sec).getByText('Gửi bảng giá cho chị Mai')).toBeTruthy()
  expect(within(sec).getByText(/^trễ từ /)).toBeTruthy()
  expect(within(sec).getByRole('link', { name: 'Mở chat' }).getAttribute('href')).toBe('/app/b2')
  expect(screen.queryByRole('region', { name: 'Việc dở' })).toBeNull()
  expect(screen.queryByText('Không có gì cần bạn')).toBeNull()
  await userEvent.click(within(sec).getByRole('button', { name: 'Xong: Gửi bảng giá cho chị Mai' }))
  await waitFor(() => expect(screen.queryByText('Gửi bảng giá cho chị Mai')).toBeNull())
  expect(f.calls).toContainEqual(['openWork.update', { botId: 'b2', id: 'p1', state: 'done' }])
})

test('GĐ 4: không có việc bot nợ thì không có khối', async () => {
  mount()
  await screen.findByRole('region', { name: 'Việc dở' })
  expect(screen.queryByRole('region', { name: 'Bot còn nợ bạn' })).toBeNull()
})

test('GĐ 4: Xong bị lỗi thì dòng ở lại kèm lời báo', async () => {
  const f = fakeRpc({ todayOverview: overview({ openWork: [owed] }) })
  f.rpc.openWork.update = async () => { throw new Error('Không lưu được.') }
  mountWith(f, <TodayPage />)
  await userEvent.click(await screen.findByRole('button', { name: 'Xong: Gửi bảng giá cho chị Mai' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Không lưu được.')
  expect(screen.getByText('Gửi bảng giá cho chị Mai')).toBeTruthy()
})
