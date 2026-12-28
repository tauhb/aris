// apps/web/test/kb-librarian.test.tsx
import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { OrgKnowledge } from '../src/admin/OrgKnowledge.tsx'
import { pageTokens } from '../src/kb/librarian/PageView.tsx'
import { useRoute } from '../src/lib/route.ts'
import { KnowledgePage } from '../src/pages/KnowledgePage.tsx'
import { type FakeData, fakeRpc } from './fake-rpc.ts'
import { resetWidth, setWidth } from './media.ts'
import { mountWith } from './render-rpc.tsx'

export const col = { id: 'k2', scope: 'space', spaceId: 's1', name: 'Sản phẩm và bảng giá', description: '', forGuests: false, showSourcesToGuests: false, orgScope: null, sources: 9, pages: 5, required: false, chunks: 41, processing: 0, errors: 0, bots: [], updatedAt: new Date(), canEdit: true, canArchive: true }
const pageItem = (over: object) => ({ sourceId: 'p1', title: 'Chính sách đổi trả và bảo hành', status: 'ready', humanEdited: true, revision: 4, stale: false, hasProposal: true, sourceCount: 2, updatedAt: new Date('2026-11-27'), ...over })
export const seed = (over: Partial<FakeData> = {}) => fakeRpc({
  kbCollections: [col as never],
  libPages: { k2: [pageItem({}), pageItem({ sourceId: 'p2', title: 'Hướng dẫn lắp đặt tại nhà', humanEdited: false, stale: true, hasProposal: false })] },
  libState: { k2: { collectionId: 'k2', enabled: true, lastRun: { startedAt: '2026-11-30T19:14:00Z', finishedAt: '2026-11-30T19:16:00Z', pagesCreated: 1, pagesUpdated: 2, proposals: 1, skipped: [{ topic: 'Khuyến mãi tháng 10', why: 'không có trích dẫn' }], tokensIn: 41200, tokensOut: 6300 },
    distilledAt: new Date('2026-11-30T19:16:00Z'), runRequestedAt: null, running: false, dismissedTopics: ['khuyen-mai'], stewards: [{ userId: 'u1', name: 'Hà Nguyễn' }], hasHelper: true, canWrite: true, canManage: true, scope: 'space' } },
  libProposals: { k2: [{ id: 'pp1', pageId: 'p1', pageTitle: 'Chính sách đổi trả và bảo hành', reason: 'stale', createdAt: new Date('2026-11-30') }] },
  libIssues: { k2: [
    { id: 'i1', kind: 'conflict', subjectId: 'p1', refs: [{ id: 's1', title: 'Chính sách.docx', kind: 'file' }, { id: 's2', title: 'Thông báo.pdf', kind: 'file' }], detail: 'Thời hạn đổi trả 7 hay 10 ngày', status: 'open', firstSeenAt: new Date(), lastSeenAt: new Date() },
    { id: 'i2', kind: 'broken_link', subjectId: 's3', refs: [{ id: 's3', title: 'Câu hỏi thường gặp', kind: 'note' }], detail: 'https://anphat.vn/khuyen-mai-t10', status: 'open', firstSeenAt: new Date(), lastSeenAt: new Date() },
  ] },
  libReviews: { k2: [{ id: 'r1', week: '2026-11-23', sections: {}, notifiedAt: new Date(), createdAt: new Date() }] },
  ...over,
})
function Routed() { const r = useRoute(); return r.name === 'app' && r.page?.kind === 'kb' ? <KnowledgePage collectionId={r.page.collectionId} sourceId={r.page.sourceId} sub={r.page.sub} /> : null }
export const at = (path: string, f = seed()) => { history.replaceState(null, '', path); return mountWith(f, <Routed />) }
afterEach(() => { history.replaceState(null, '', '/'); resetWidth() })

test('tab Trang wiki: nhãn trạng thái, bấm tiêu đề mở trang', async () => {
  at('/app/knowledge/k2/pages')
  const table = await screen.findByRole('table', { name: 'Trang wiki' })
  const row1 = within(table).getByRole('row', { name: /Chính sách đổi trả/ })
  expect(within(row1).getByText('Đã sửa tay')).toBeTruthy()
  expect(within(row1).getByText('Có đề xuất')).toBeTruthy()
  const row2 = within(table).getByRole('row', { name: /Hướng dẫn lắp đặt/ })
  expect(within(row2).getByText('Thủ thư viết')).toBeTruthy()
  expect(within(row2).getByText('Cũ hơn nguồn')).toBeTruthy()
  await userEvent.click(within(table).getByRole('button', { name: 'Hướng dẫn lắp đặt tại nhà' }))
  expect(location.pathname).toBe('/app/knowledge/k2/pages/p2')
})

test('tab Trang wiki trống', async () => {
  at('/app/knowledge/k2/pages', seed({ libPages: { k2: [] } }))
  expect(await screen.findByText('Chưa có trang. Bật Thủ thư ở tab Thủ thư để tự viết trang từ tài liệu.')).toBeTruthy()
})

test('tab Thủ thư: công tắc, lần chạy, đề xuất, vấn đề có lọc và bỏ qua, review, chủ đề đã xoá', async () => {
  const f = at('/app/knowledge/k2/librarian')
  const sw = await screen.findByRole('switch', { name: 'Tự viết trang wiki mỗi đêm' })
  expect(sw).toHaveProperty('checked', true)
  expect(screen.getByText(/1 trang mới · 2 cập nhật · 1 đề xuất/)).toBeTruthy()
  expect(screen.getByText(/Khuyến mãi tháng 10/)).toBeTruthy()
  expect(screen.getByText(/41\.200 token vào · 6\.300 token ra/)).toBeTruthy()
  expect(screen.getByRole('link', { name: /Chính sách đổi trả và bảo hành/ }).getAttribute('href')).toBe('/app/knowledge/k2/pages/p1/proposal')
  await userEvent.selectOptions(screen.getByLabelText('Lọc vấn đề'), 'broken_link')
  expect(screen.queryByText('Thời hạn đổi trả 7 hay 10 ngày')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: /^Bỏ qua: Link hỏng/ }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.librarian.dismissIssue', { id: 'i2' }]))
  expect(screen.getByRole('link', { name: 'Tuần 23/11 – 29/11' }).getAttribute('href')).toBe('/app/knowledge/k2/review/r1')
  await userEvent.click(screen.getByRole('button', { name: 'Khôi phục chủ đề khuyen-mai' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.librarian.restoreTopic', { collectionId: 'k2', topicKey: 'khuyen-mai' }]))
  await userEvent.click(sw)
  await waitFor(() => expect(f.calls).toContainEqual(['kb.librarian.set', { collectionId: 'k2', enabled: false }]))
})

test('"Chưng cất ngay": gọi runNow; vừa chạy thì hiện lý do', async () => {
  const f = at('/app/knowledge/k2/librarian', seed({ libError: { runNow: Object.assign(new Error('Vừa chưng cất, anh đợi 10 phút rồi bấm lại'), { code: 'CONFLICT' }) } }))
  await userEvent.click(await screen.findByRole('button', { name: 'Chưng cất ngay' }))
  expect(await screen.findByText('Vừa chưng cất, anh đợi 10 phút rồi bấm lại')).toBeTruthy()
  expect(f.calls).toContainEqual(['kb.librarian.runNow', { collectionId: 'k2' }])
})

test('chưa có model phụ: công tắc khoá, có hướng dẫn; dừng vì hạn mức thì báo', async () => {
  at('/app/knowledge/k2/librarian', seed({ kbStatus: { embedding: true, isAdmin: true }, libState: { k2: { collectionId: 'k2', enabled: false, lastRun: { startedAt: '2026-11-30T19:00:00Z', finishedAt: null, pagesCreated: 0, pagesUpdated: 0, proposals: 0, skipped: [], tokensIn: 0, tokensOut: 0, stopped: 'budget' }, distilledAt: null, runRequestedAt: null, running: false, dismissedTopics: [], stewards: [], hasHelper: false, canWrite: true, canManage: true, scope: 'space' } } }))
  expect(await screen.findByRole('switch', { name: 'Tự viết trang wiki mỗi đêm' })).toHaveProperty('disabled', true)
  expect(screen.getByText('Chọn model phụ ở Cài đặt → Model để Thủ thư chạy')).toBeTruthy()
  expect(screen.getByText('Dừng vì chạm trần chi tiêu của công ty.')).toBeTruthy()
})

test('đổi người phụ trách: chọn thành viên rồi Lưu gọi set({ stewards })', async () => {
  const f = at('/app/knowledge/k2/librarian')
  await userEvent.click(await screen.findByRole('button', { name: 'Đổi người phụ trách' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls.find((c) => c[0] === 'kb.librarian.set' && (c[1] as any).stewards)).toBeTruthy())
})

test('người không phải admin thấy lời nhờ admin chọn model phụ', async () => {
  at('/app/knowledge/k2/librarian', seed({ kbStatus: { embedding: true, isAdmin: false }, libState: { k2: { collectionId: 'k2', enabled: false, lastRun: null, distilledAt: null, runRequestedAt: null, running: false, dismissedTopics: [], stewards: [], hasHelper: false, canWrite: true, canManage: true, scope: 'space' } } }))
  expect(await screen.findByText('Nhờ admin công ty chọn model phụ')).toBeTruthy()
})

test('lỗi của Bỏ qua và Khôi phục hiện ra; nút Xem và duyệt mở đề xuất', async () => {
  const f = at('/app/knowledge/k2/librarian', seed({ libError: { dismissIssue: new Error('Vấn đề đã đóng'), restoreTopic: new Error('Không khôi phục được') } }))
  await userEvent.click(await screen.findByRole('button', { name: /^Bỏ qua: Link hỏng/ }))
  expect(await screen.findByText('Vấn đề đã đóng')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Khôi phục chủ đề khuyen-mai' }))
  expect(await screen.findByText('Không khôi phục được')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: /Xem và duyệt/ }))
  expect(location.pathname).toBe('/app/knowledge/k2/pages/p1/proposal')
  expect(f.calls.filter((c) => c[0] === 'kb.librarian.dismissIssue')).toHaveLength(1)
})

test('hai vấn đề cùng loại có nút Bỏ qua phân biệt được', async () => {
  const same = (id: string, detail: string) => ({ id, kind: 'broken_link', subjectId: 's3', refs: [], detail, status: 'open', firstSeenAt: new Date(), lastSeenAt: new Date() })
  at('/app/knowledge/k2/librarian', seed({ libIssues: { k2: [same('a', 'https://a.vn'), same('b', 'https://b.vn')] } }))
  expect(await screen.findByRole('button', { name: 'Bỏ qua: Link hỏng https://a.vn' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Bỏ qua: Link hỏng https://b.vn' })).toBeTruthy()
})

test('bấm tab đổi URL; Back về đúng tab; trang trống có nút Mở tab Thủ thư', async () => {
  at('/app/knowledge/k2', seed({ libPages: { k2: [] } }))
  await userEvent.click(await screen.findByRole('tab', { name: /Trang wiki/ }))
  expect(location.pathname).toBe('/app/knowledge/k2/pages')
  await userEvent.click(await screen.findByRole('button', { name: 'Mở tab Thủ thư' }))
  expect(location.pathname).toBe('/app/knowledge/k2/librarian')
  expect(await screen.findByRole('switch', { name: 'Tự viết trang wiki mỗi đêm' })).toBeTruthy()
  await userEvent.click(screen.getByRole('tab', { name: /Nguồn/ }))
  expect(location.pathname).toBe('/app/knowledge/k2')
  history.back()
  await waitFor(() => expect(location.pathname).toBe('/app/knowledge/k2/librarian'))
  expect(await screen.findByRole('switch', { name: 'Tự viết trang wiki mỗi đêm' })).toBeTruthy()
})

// ---- Task 13: xem, sửa, lịch sử trang, so sánh đề xuất ----
const page1 = { sourceId: 'p1', collectionId: 'k2', title: 'Chính sách đổi trả và bảo hành', body: '## Đổi trả\nĐổi trong 7 ngày[^1]. Lõi lọc không bảo hành[^2]. Ghi chú tay[^9].',
  cites: [{ n: 1, sourceId: 's1', loc: { heading: 'Điều kiện đổi trả' }, title: 'Chính sách.docx' }, { n: 2, sourceId: 'sx', loc: {}, title: null }],
  revision: 4, status: 'ready', humanEditedAt: new Date('2026-11-27'), humanEditedByName: 'Hà', stale: false, proposal: { id: 'pp1', reason: 'stale', createdAt: new Date() }, updatedAt: new Date('2026-11-27') }
const prop1 = { id: 'pp1', pageId: 'p1', collectionId: 'k2', title: page1.title, body: '## Đổi trả\nĐổi trong 10 ngày[^1].', cites: [], reason: 'stale', status: 'pending', baseRevision: 3, currentRevision: 4, changed: true, current: { title: page1.title, body: '## Đổi trả\nĐổi trong 7 ngày[^1].' }, createdAt: new Date('2026-11-29T02:12:00') }
const withPage = (over: Partial<FakeData> = {}) => seed({
  libPage: { p1: page1 },
  libRevisions: { p1: [
    { id: 'v4', revision: 4, title: page1.title, author: 'u1', authorName: 'Hà', note: 'Bỏ ý hộp gốc', createdAt: new Date('2026-11-27') },
    { id: 'v3', revision: 3, title: page1.title, author: 'librarian', authorName: null, note: '', createdAt: new Date('2026-11-22') },
  ] },
  libRevision: { v3: { id: 'v3', pageId: 'p1', revision: 3, title: page1.title, body: 'Bản 3 của Thủ thư[^1].', cites: [{ n: 1, sourceId: 's1', loc: {} }], author: 'librarian', authorName: null, note: '', createdAt: new Date('2026-11-22') },
    v4: { id: 'v4', pageId: 'p1', revision: 4, title: page1.title, body: page1.body, cites: [], author: 'u1', authorName: 'Hà', note: 'Bỏ ý hộp gốc', createdAt: new Date('2026-11-27') } },
  libProposal: { pp1: prop1 },
  ...over,
})

test('pageTokens: [^k] có trong cites thành token, còn lại giữ chữ', () => {
  expect(pageTokens('A[^1] B[^9] C[^2]', [{ n: 1 }, { n: 2 }])).toBe('A\uE0001\uE001 B[^9] C\uE0002\uE001')
  expect(pageTokens('X\uE0001\uE001[^1]', [{ n: 1 }])).toBe('X1\uE0001\uE001')
})

test('xem trang: chú thích thành chip, bấm mở nguồn; chú thích lạ là chữ thường', async () => {
  at('/app/knowledge/k2/pages/p1', withPage())
  expect(await screen.findByRole('heading', { name: 'Chính sách đổi trả và bảo hành' })).toBeTruthy()
  expect(screen.getByText('Đã sửa tay')).toBeTruthy()
  expect(screen.getByText(/Bản 4 · Hà sửa 27\/11 · dùng 2 nguồn/)).toBeTruthy()
  expect(screen.getByText(/\[\^9\]/)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Chú thích 1' }))
  const panel = screen.getByRole('complementary', { name: 'Chú thích 1' })
  expect(within(panel).getByText('Chính sách.docx')).toBeTruthy()
  expect(within(panel).getByText(/Điều kiện đổi trả/)).toBeTruthy()
  await userEvent.click(within(panel).getByRole('button', { name: 'Mở tài liệu' }))
  expect(location.pathname).toBe('/app/knowledge/k2/s1')
})

test('xem trang: nguồn đã xoá, trả lại cho Thủ thư, xoá trang', async () => {
  const f = at('/app/knowledge/k2/pages/p1', withPage())
  await userEvent.click(await screen.findByRole('button', { name: 'Chú thích 2' }))
  const panel = screen.getByRole('complementary', { name: 'Chú thích 2' })
  expect(within(panel).getByText('Nguồn này đã bị xoá khỏi bộ')).toBeTruthy()
  expect(within(panel).queryByRole('button', { name: 'Mở tài liệu' })).toBeNull()
  expect(screen.getByRole('link', { name: /Thủ thư có đề xuất mới/ }).getAttribute('href')).toBe('/app/knowledge/k2/pages/p1/proposal')
  await userEvent.click(screen.getByRole('button', { name: 'Trả lại cho Thủ thư' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.librarian.releasePage', { sourceId: 'p1' }]))
  await userEvent.click(screen.getByRole('button', { name: 'Xoá trang' }))
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Xoá' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.librarian.deletePage', { sourceId: 'p1' }]))
  await waitFor(() => expect(location.pathname).toBe('/app/knowledge/k2/pages'))
})

test('xem trang: lỗi trả lại và lỗi xoá hiện ra; Sửa và Lịch sử đổi URL; người chỉ đọc không có nút ghi', async () => {
  const f = at('/app/knowledge/k2/pages/p1', withPage({ libError: { releasePage: new Error('Không trả lại được'), deletePage: new Error('Không xoá được') } }))
  await userEvent.click(await screen.findByRole('button', { name: 'Trả lại cho Thủ thư' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Không trả lại được')
  await userEvent.click(screen.getByRole('button', { name: 'Xoá trang' }))
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Xoá' }))
  expect(await within(screen.getByRole('alertdialog')).findByText('Không xoá được')).toBeTruthy()
  expect(f.calls.filter((c) => c[0] === 'kb.librarian.deletePage')).toHaveLength(1)
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Huỷ' }))
  await userEvent.click(screen.getByRole('button', { name: 'Lịch sử' }))
  expect(location.pathname).toBe('/app/knowledge/k2/pages/p1/history')
})

test('xem trang: không có quyền sửa thì không có Sửa, Trả lại, Xoá', async () => {
  at('/app/knowledge/k2/pages/p1', withPage({ kbCollections: [{ ...col, canEdit: false } as never] }))
  await screen.findByRole('heading', { name: 'Chính sách đổi trả và bảo hành' })
  for (const n of ['Sửa', 'Trả lại cho Thủ thư', 'Xoá trang']) expect(screen.queryByRole('button', { name: n })).toBeNull()
  expect(screen.getByRole('button', { name: 'Lịch sử' })).toBeTruthy()
})

test('xem trang: lỗi tải hiện câu lỗi', async () => {
  at('/app/knowledge/k2/pages/zz', withPage())
  expect((await screen.findByRole('alert')).textContent).toContain('Không tìm thấy trang')
})

test('xem trang trong /admin: đường dẫn và nút dùng /admin/knowledge', async () => {
  history.replaceState(null, '', '/admin/knowledge/k2/pages/p1')
  const f = fakeRpc({ role: 'owner', admin: { kb: [{ ...col, scope: 'org', orgScope: { all: true, spaceIds: [], departmentIds: [] } }] } as never, libPage: { p1: page1 }, libRevisions: {}, libProposal: {} })
  mountWith(f, <OrgKnowledge />)
  expect(await screen.findByRole('heading', { name: 'Chính sách đổi trả và bảo hành' })).toBeTruthy()
  expect(screen.getByRole('link', { name: /Thủ thư có đề xuất mới/ }).getAttribute('href')).toBe('/admin/knowledge/k2/pages/p1/proposal')
  await userEvent.click(screen.getByRole('button', { name: 'Sửa' }))
  expect(location.pathname).toBe('/admin/knowledge/k2/pages/p1/edit')
  await userEvent.click(await screen.findByRole('button', { name: 'Trang wiki' }))
  expect(location.pathname).toBe('/admin/knowledge/k2/pages/p1')
  await userEvent.click(await screen.findByRole('button', { name: 'Chú thích 1' }))
  await userEvent.click(within(screen.getByRole('complementary', { name: 'Chú thích 1' })).getByRole('button', { name: 'Mở tài liệu' }))
  expect(location.pathname).toBe('/admin/knowledge/k2/s1')
})

test('sửa trang: có cảnh báo, gửi baseRevision và ghi chú; xung đột hiện lỗi và giữ chữ đã gõ', async () => {
  const f = at('/app/knowledge/k2/pages/p1/edit', withPage({ libError: { editPage: Object.assign(new Error('Trang đã có bản mới hơn. Tải lại rồi sửa tiếp.'), { code: 'CONFLICT' }) } }))
  expect(await screen.findByText(/Sau khi anh sửa, Thủ thư chỉ đề xuất, không tự ghi đè trang này\. Muốn Thủ thư viết lại như cũ/)).toBeTruthy()
  const body = await screen.findByLabelText('Nội dung (Markdown)')
  await userEvent.clear(body); await userEvent.type(body, 'Đổi trong 10 ngày.')
  await userEvent.type(screen.getByLabelText('Ghi chú bản sửa (không bắt buộc)'), 'Theo thông báo')
  expect(screen.getByText(/đang dùng 18/)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Lưu bản 5' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Trang đã có bản mới hơn. Tải lại rồi sửa tiếp.')
  expect((body as HTMLTextAreaElement).value).toBe('Đổi trong 10 ngày.')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu bản 5' }))
  await waitFor(() => expect(f.calls.filter((c) => c[0] === 'kb.librarian.editPage')).toHaveLength(2))
  expect(f.calls.filter((c) => c[0] === 'kb.librarian.editPage')[1]).toEqual(['kb.librarian.editPage', { sourceId: 'p1', title: page1.title, body: 'Đổi trong 10 ngày.', baseRevision: 4, note: 'Theo thông báo' }])
  await waitFor(() => expect(location.pathname).toBe('/app/knowledge/k2/pages/p1'))
})

test('sửa trang: Huỷ về trang xem; nội dung trống khoá nút Lưu', async () => {
  at('/app/knowledge/k2/pages/p1/edit', withPage())
  const body = await screen.findByLabelText('Nội dung (Markdown)')
  await userEvent.clear(body)
  expect(screen.getByRole('button', { name: 'Lưu bản 5' })).toHaveProperty('disabled', true)
  await userEvent.click(screen.getByRole('button', { name: 'Huỷ' }))
  expect(location.pathname).toBe('/app/knowledge/k2/pages/p1')
})

test('lịch sử: Thủ thư và người, xem bản cũ, khôi phục', async () => {
  const f = at('/app/knowledge/k2/pages/p1/history', withPage())
  const list = await screen.findByRole('list', { name: 'Các bản' })
  expect(await within(list).findByRole('button', { name: /#4.*Hà.*bản hiện tại/ })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Khôi phục bản này' })).toBeNull()
  await userEvent.click(within(list).getByRole('button', { name: /#3.*Thủ thư/ }))
  expect(await screen.findByText(/Bản 3 của Thủ thư/)).toBeTruthy()
  expect(screen.getByRole('heading', { name: 'Bản 3 · Thủ thư · 22/11' })).toBeTruthy()
  expect(screen.getByText(/Khôi phục tạo bản 5 có nội dung bản 3/)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Khôi phục bản này' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.librarian.restoreRevision', { id: 'v3' }]))
  await waitFor(() => expect(location.pathname).toBe('/app/knowledge/k2/pages/p1'))
})

test('lịch sử: lỗi khôi phục hiện ra và nút mở lại được', async () => {
  const f = at('/app/knowledge/k2/pages/p1/history', withPage({ libError: { restoreRevision: new Error('Không khôi phục được') } }))
  await userEvent.click(await screen.findByRole('button', { name: /#3.*Thủ thư/ }))
  await userEvent.click(await screen.findByRole('button', { name: 'Khôi phục bản này' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Không khôi phục được')
  expect(screen.getByRole('button', { name: 'Khôi phục bản này' })).toHaveProperty('disabled', false)
  expect(f.calls.filter((c) => c[0] === 'kb.librarian.restoreRevision')).toHaveLength(1)
})

test('so sánh đề xuất: dòng bớt/thêm, cảnh báo trang đã đổi, Nhận phải xác nhận', async () => {
  const f = at('/app/knowledge/k2/pages/p1/proposal', withPage())
  const warn = await screen.findByRole('alert')
  expect(warn.textContent).toContain('Trang đã có người sửa sau khi Thủ thư viết đề xuất này.')
  expect(warn.textContent).toContain('Nhận đề xuất sẽ thay nội dung bản 4.')
  expect(within(warn).getByRole('link', { name: 'Xem bản 4' }).getAttribute('href')).toBe('/app/knowledge/k2/pages/p1/history')
  expect(screen.getByText(/Nguồn đã đổi từ khi trang được sửa tay\./)).toBeTruthy()
  expect(screen.getByText(/dựa trên bản 3/)).toBeTruthy()
  expect(document.querySelector('.lib-diff .del')!.textContent).toContain('Đổi trong 7 ngày')
  expect(document.querySelector('.lib-diff .add')!.textContent).toContain('Đổi trong 10 ngày')
  expect(screen.getByText('+1')).toBeTruthy()
  expect(screen.getByText('−1')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Nhận đề xuất' }))
  expect(f.calls.filter((c) => c[0] === 'kb.librarian.decide')).toHaveLength(0)
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Nhận' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.librarian.decide', { id: 'pp1', accept: true, confirmChanged: true }]))
  await waitFor(() => expect(location.pathname).toBe('/app/knowledge/k2/pages/p1'))
})

test('so sánh đề xuất: đổi cách xem Hai cột; Từ chối; lỗi hiện ra; trang chưa đổi thì Nhận ngay', async () => {
  const f = at('/app/knowledge/k2/pages/p1/proposal', withPage({ libError: { decide: new Error('Đề xuất đã được xử lý') }, libProposal: { pp1: { ...prop1, changed: false } } }))
  await userEvent.click(await screen.findByRole('button', { name: 'Hai cột' }))
  expect(screen.getByRole('button', { name: 'Hai cột' }).getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByLabelText('Đề xuất').textContent).toContain('10 ngày')
  expect(screen.queryByRole('alert')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Từ chối' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Đề xuất đã được xử lý')
  await userEvent.click(screen.getByRole('button', { name: 'Nhận đề xuất' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.librarian.decide', { id: 'pp1', accept: true }]))
})

test('so sánh đề xuất: điện thoại có Hiện tại / Đề xuất / Thay đổi', async () => {
  setWidth(390)
  at('/app/knowledge/k2/pages/p1/proposal', withPage())
  await userEvent.click(await screen.findByRole('button', { name: 'Hiện tại' }))
  expect(document.querySelector('.lib-one')!.textContent).toContain('7 ngày')
  await userEvent.click(screen.getByRole('button', { name: 'Đề xuất' }))
  expect(document.querySelector('.lib-one')!.textContent).toContain('10 ngày')
  expect(screen.queryByRole('button', { name: 'Theo dòng' })).toBeNull()
})

test('so sánh đề xuất: trang không còn đề xuất thì báo đã xử lý', async () => {
  at('/app/knowledge/k2/pages/p1/proposal', withPage({ libPage: { p1: { ...page1, proposal: null } } }))
  expect(await screen.findByText('Đề xuất này đã được xử lý.')).toBeTruthy()
})

const review1 = { id: 'r1', collectionId: 'k2', week: '2026-11-23', notifiedAt: new Date('2026-11-23T08:00:00'), sections: {
  pages: { created: ['p1', 'p2'], updated: ['p3'], humanEdits: 1 }, proposals: { pending: ['pp1'] }, lint: { open: { stale: 2, conflict: 1 }, opened: ['i1'] },
  searches: { total: 184, withHits: 171 }, librarian: { runs: 7, tokensIn: 41200, tokensOut: 6300, skipped: 1 }, gaps: { count: 4 },
}, labels: { p1: 'Giá bán lẻ', p2: 'Giao hàng', p3: 'Đổi trả', pp1: 'Chính sách đổi trả', i1: 'Mâu thuẫn · Chính sách.docx' } }
const stat = (card: HTMLElement, label: string) => within(card).getByText(label).parentElement!.textContent
const reviewSeed = () => seed({ libReview: { r1: review1, r0: { ...review1, id: 'r0', week: '2026-11-16' } },
  libReviews: { k2: [{ id: 'r1', week: '2026-11-23', sections: {}, notifiedAt: new Date(), createdAt: new Date() }, { id: 'r0', week: '2026-11-16', sections: {}, notifiedAt: null, createdAt: new Date() }] } })

test('review tuần: thẻ theo bản vẽ, dòng tuần một lần, danh sách tên hiện hành, mục lạ hiện bằng tên khoá', async () => {
  at('/app/knowledge/k2/review/r1', reviewSeed())
  expect(await screen.findByText('Tuần 23/11 – 29/11 · Sản phẩm và bảng giá')).toBeTruthy()
  const card = (name: string) => screen.getByRole('group', { name })
  const pages = card('Trang wiki')
  expect(stat(pages, 'trang mới')).toBe('2trang mới')
  expect(stat(pages, 'cập nhật')).toBe('1cập nhật')
  expect(stat(pages, 'sửa tay')).toBe('1sửa tay')
  expect(within(pages).getByRole('link', { name: 'Giá bán lẻ' }).getAttribute('href')).toBe('/app/knowledge/k2/pages/p1')
  expect(within(pages).queryByText('Đổi trả')).toBeNull()
  await userEvent.click(within(pages).getByRole('button', { name: 'Xem cả 3' }))
  expect(within(pages).getByRole('link', { name: 'Đổi trả' })).toBeTruthy()
  const prop = card('Đề xuất chờ duyệt')
  expect(within(prop).getByText('1')).toBeTruthy()
  expect(within(prop).getByRole('link', { name: 'Chính sách đổi trả' }).getAttribute('href')).toBe('/app/knowledge/k2/pages/p1/proposal')
  const lint = card('Vấn đề đang mở')
  expect(stat(lint, 'đang mở')).toBe('3đang mở')
  expect(stat(lint, 'mới trong tuần')).toBe('1mới trong tuần')
  expect(within(lint).getByText('Cũ hơn nguồn 2')).toBeTruthy()
  expect(within(lint).getByText('Mâu thuẫn 1')).toBeTruthy()
  const find = card('Lượt bot tìm trong bộ')
  expect(stat(find, 'lượt tìm')).toBe('184lượt tìm')
  expect(stat(find, 'có kết quả')).toBe('171có kết quả')
  const lib = card('Thủ thư')
  expect(stat(lib, 'lần chạy')).toBe('7lần chạy')
  expect(stat(lib, 'chủ đề bỏ qua')).toBe('1chủ đề bỏ qua')
  expect(within(lib).getByText('41.200 token vào · 6.300 token ra')).toBeTruthy()
  expect(within(card('gaps')).getByText('4 mục')).toBeTruthy()
})

test('review tuần: Tuần trước / Tuần sau đi theo danh sách review; hết thì khoá', async () => {
  at('/app/knowledge/k2/review/r1', reviewSeed())
  await screen.findByText('Tuần 23/11 – 29/11 · Sản phẩm và bảng giá')
  expect(screen.getByRole('button', { name: 'Tuần sau' })).toHaveProperty('disabled', true)
  await userEvent.click(screen.getByRole('button', { name: 'Tuần trước' }))
  await waitFor(() => expect(location.pathname).toBe('/app/knowledge/k2/review/r0'))
  expect(await screen.findByText('Tuần 16/11 – 22/11 · Sản phẩm và bảng giá')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Tuần trước' })).toHaveProperty('disabled', true)
})

test('review tuần: lỗi tải hiện câu lỗi', async () => {
  at('/app/knowledge/k2/review/zz', reviewSeed())
  expect(await screen.findByRole('alert')).toBeTruthy()
})

test('review tuần trong /admin: link dùng /admin/knowledge', async () => {
  history.replaceState(null, '', '/admin/knowledge/k2/review/r1')
  const f = fakeRpc({ role: 'owner', admin: { kb: [{ ...col, scope: 'org', orgScope: { all: true, spaceIds: [], departmentIds: [] } }] } as never,
    libReview: { r1: review1 }, libReviews: { k2: [{ id: 'r1', week: '2026-11-23', sections: {}, notifiedAt: null, createdAt: new Date() }] }, libProposals: { k2: [{ id: 'pp1', pageId: 'p1', pageTitle: 'x', reason: 'stale', createdAt: new Date() }] } })
  mountWith(f, <OrgKnowledge />)
  expect(await screen.findByText('Tuần 23/11 – 29/11 · Sản phẩm và bảng giá')).toBeTruthy()
  expect(within(screen.getByRole('group', { name: 'Trang wiki' })).getByRole('link', { name: 'Giá bán lẻ' }).getAttribute('href')).toBe('/admin/knowledge/k2/pages/p1')
  await userEvent.click(screen.getByRole('button', { name: 'Thủ thư' }))
  expect(location.pathname).toBe('/admin/knowledge/k2/librarian')
})

test('panel trích dẫn của đoạn trang wiki: nhãn Trang wiki và nút Mở trang', async () => {
  const { CitationPanel, SourcesLine } = await import('../src/shell/Citations.tsx')
  const item = { n: 1, sourceId: 'p1', chunkId: 'c1', collectionId: 'k2', title: 'Đổi trả', loc: {}, page: true }
  mountWith(seed({ kbChunks: { p1: { total: 1, items: [{ id: 'c1', ord: 0, loc: {}, text: 'Đổi trong 7 ngày.' }] } } }),
    <><SourcesLine items={[item]} onOpen={() => {}} /><CitationPanel item={item} onClose={() => {}} /></>)
  expect(await screen.findByText('Đổi trong 7 ngày.')).toBeTruthy()
  expect(screen.getByRole('button', { name: '[1] Trang wiki · Đổi trả' })).toBeTruthy()
  expect(screen.getAllByText('Trang wiki · Đổi trả').length).toBeGreaterThan(0)
  expect(screen.getByRole('link', { name: 'Mở trang' }).getAttribute('href')).toBe('/app/knowledge/k2/pages/p1')
})

test('review tuần trên điện thoại: nút Tuần trước / Tuần sau nằm dưới, không lặp nút trên đầu', async () => {
  setWidth(390)
  at('/app/knowledge/k2/review/r1', reviewSeed())
  await screen.findByText('Tuần 23/11 – 29/11 · Sản phẩm và bảng giá')
  expect(screen.getAllByRole('button', { name: 'Tuần trước' })).toHaveLength(1)
  expect(screen.getByRole('button', { name: 'Tuần trước' }).textContent).toBe('Tuần trước')
})
