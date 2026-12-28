import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { kbPath, kbTabOf, useRoute } from '../src/lib/route.ts'
import { KnowledgePage } from '../src/pages/KnowledgePage.tsx'
import { type FakeData, fakeRpc } from './fake-rpc.ts'
import { resetWidth, setWidth } from './media.ts'
import { mountWith } from './render-rpc.tsx'

type Col = NonNullable<FakeData['kbCollections']>[number]
const col = (over: Partial<Col>): Col => ({ id: 'k1', scope: 'space', spaceId: 's1', name: 'Sổ tay nhân sự', description: '', forGuests: false, showSourcesToGuests: false, orgScope: null, sources: 9, chunks: 212, processing: 0, errors: 0, required: false, pages: 0, bots: [], updatedAt: new Date(), canEdit: true, canArchive: true, facts: null, openGaps: 0, ...over })
const topic = (id: string, collectionIds: string[], over: Record<string, unknown> = {}) => ({
  id, spaceId: 's1', title: `Chủ đề ${id}`, status: 'open', collectionIds, questionCount: 5, runCount: 3, botIds: [], lastAskedAt: new Date().toISOString(),
  createdAt: new Date(Date.now() - 86_400_000).toISOString(), examples: [], guest: false, coveredSourceId: null, draftState: 'none', newSinceCovered: 0, ...over,
})
function Routed() { const r = useRoute(); return r.name === 'app' && r.page?.kind === 'kb' ? <KnowledgePage collectionId={r.page.collectionId} sourceId={r.page.sourceId} /> : null }
const at = (path: string, f: ReturnType<typeof fakeRpc>) => { history.replaceState(null, '', path); return mountWith(f, <Routed />) }
afterEach(() => { resetWidth(); history.replaceState(null, '', '/') })

test('kbPath có tab và kbTabOf đọc lại; tab lạ bị bỏ', () => {
  expect(kbPath({ collectionId: 'k1', tab: 'gaps' })).toBe('/app/knowledge/k1?tab=gaps')
  expect(kbPath({ collectionId: 'k1', tab: 'facts' })).toBe('/app/knowledge/k1?tab=facts')
  expect(kbPath({ collectionId: 'k1', sourceId: 's1', tab: 'gaps' })).toBe('/app/knowledge/k1/s1')
  expect(kbTabOf('?tab=gaps')).toBe('gaps')
  expect(kbTabOf('?tab=facts')).toBe('facts')
  expect(kbTabOf('?tab=bots')).toBeNull()
  expect(kbTabOf('')).toBeNull()
})

test('thẻ bộ: Độ phủ x/y theo màu (đỏ khi có dữ kiện chưa phủ, cam khi còn một phần, xanh khi phủ hết), N lỗ hổng mở', async () => {
  at('/app/knowledge', fakeRpc({ kbCollections: [
    col({ facts: { total: 15, covered: 12, partial: 2, missing: 1 }, openGaps: 4 }),
    col({ id: 'k2', name: 'Bảng giá', facts: { total: 9, covered: 5, partial: 4, missing: 0 } }),
    col({ id: 'k3', name: 'Kho vận', facts: { total: 3, covered: 3, partial: 0, missing: 0 } }),
    col({ id: 'k4', name: 'Chưa chấm', facts: { total: 3, covered: 0, partial: 0, missing: 0 } }),
    col({ id: 'k5', name: 'Trống' }),
  ] }))
  expect((await screen.findByText('Độ phủ 12/15')).className).toContain('neg')
  expect(screen.getByText('4 lỗ hổng mở').className).toContain('warn')
  expect(screen.getByText('Độ phủ 5/9').className).toContain('warn')
  expect(screen.getByText('Độ phủ 3/3').className).toContain('pos')
  const unchecked = screen.getByText('Độ phủ 0/3')
  expect(unchecked.className).not.toMatch(/pos|warn|neg/)
  expect(screen.getAllByText(/Độ phủ/)).toHaveLength(4)
  expect(screen.getAllByText(/lỗ hổng mở/)).toHaveLength(1)
})

test('thẻ Lỗ hổng 7 ngày qua: đếm chủ đề mở mới trong 7 ngày, bấm sang bộ nhiều chủ đề nhất, tab Lỗ hổng', async () => {
  const old = new Date(Date.now() - 9 * 86_400_000).toISOString()
  const f = fakeRpc({
    kbCollections: [col({}), col({ id: 'k2', name: 'Bảng giá' })],
    kbGapTopics: [topic('a', ['k2']), topic('b', ['k2', 'k1']), topic('c', ['k2']), topic('cũ', ['k1'], { createdAt: old }), topic('d', [])],
  })
  at('/app/knowledge', f)
  const card = await screen.findByRole('link', { name: /Lỗ hổng 7 ngày qua: 4 chủ đề mới/ })
  expect(card.textContent).toContain('nhiều nhất ở Bảng giá')
  expect(card.textContent).toContain('20 câu hỏi')
  expect(f.calls).toContainEqual(['kb.gaps.list', { spaceId: 's1', status: 'open', createdSince: expect.any(String), limit: 500 }])
  await userEvent.click(card)
  expect(location.pathname + location.search).toBe('/app/knowledge/k2?tab=gaps')
  expect(await screen.findByRole('tab', { name: /Lỗ hổng/ })).toBeTruthy()
  await waitFor(() => expect(screen.getByRole('tab', { name: /Lỗ hổng/ }).getAttribute('aria-selected')).toBe('true'))
})

test('thẻ Lỗ hổng ẩn khi 7 ngày qua không có chủ đề mới', async () => {
  const old = new Date(Date.now() - 9 * 86_400_000).toISOString()
  const f = fakeRpc({ kbCollections: [col({})], kbGapTopics: [topic('cũ', ['k1'], { createdAt: old })] })
  at('/app/knowledge', f)
  expect(await screen.findByRole('heading', { name: 'Thử tìm' })).toBeTruthy()
  await waitFor(() => expect(f.calls.some(([n]) => n === 'kb.gaps.list')).toBe(true))
  expect(screen.queryByText(/Lỗ hổng 7 ngày qua/)).toBeNull()
})

test('điện thoại: thẻ Lỗ hổng hiện ở đầu danh sách', async () => {
  setWidth(375)
  at('/app/knowledge', fakeRpc({ kbCollections: [col({})], kbGapTopics: [topic('a', ['k1'])] }))
  expect(await screen.findByRole('link', { name: /Lỗ hổng 7 ngày qua: 1 chủ đề mới/ })).toBeTruthy()
})

test('mở bộ bằng ?tab=facts thì tab Độ phủ được chọn sẵn', async () => {
  at('/app/knowledge/k1?tab=facts', fakeRpc({ kbCollections: [col({})] }))
  await waitFor(() => expect(screen.getByRole('tab', { name: /Độ phủ/ }).getAttribute('aria-selected')).toBe('true'))
})

test('Thử tìm có hai ô lọc: tên tài liệu (tối đa 5, cách nhau dấu phẩy) và ngày; không lọc thì không gửi', async () => {
  const f = fakeRpc({ kbCollections: [col({})], kbHits: [] })
  at('/app/knowledge', f)
  await userEvent.type(await screen.findByLabelText('Câu hỏi thử'), 'nghỉ phép')
  await userEvent.type(screen.getByLabelText('Tên tài liệu chứa'), ' sổ tay , quy chế ,, ')
  await userEvent.type(screen.getByLabelText('Cập nhật từ ngày'), '2026-01-01')
  await userEvent.click(screen.getByRole('button', { name: 'Tìm' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.trySearch', { spaceId: 's1', query: 'nghỉ phép', sources: ['sổ tay', 'quy chế'], updatedAfter: '2026-01-01' }]))
  expect(await screen.findByText(/Không có tài liệu nào khớp bộ lọc/)).toBeTruthy()
})

test('Thử tìm: quá 5 tên tài liệu thì khoá nút Tìm và báo bằng tiếng Việt', async () => {
  at('/app/knowledge', fakeRpc({ kbCollections: [col({})] }))
  await userEvent.type(await screen.findByLabelText('Câu hỏi thử'), 'x')
  await userEvent.type(screen.getByLabelText('Tên tài liệu chứa'), 'a,b,c,d,e,f')
  expect((screen.getByRole('button', { name: 'Tìm' }) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.getByText('Nhập tối đa 5 tên tài liệu.')).toBeTruthy()
})

const HIT = { chunkId: 'c1', sourceId: 's1', collectionId: 'k1', title: 'Sổ tay.pdf', loc: {}, text: 'Nghỉ 12 ngày.', score: 0.03, via: 'both' as const, similarity: 0.8 }
test.each([[true, 'Đã xếp lại bằng Model phụ'], [false, 'Xếp lại lỗi, giữ thứ tự gốc'], [null, null]] as const)('Thử tìm: reranked %s thì nhãn %s', async (reranked, text) => {
  at('/app/knowledge', fakeRpc({ kbCollections: [col({})], kbHits: [HIT], kbReranked: reranked }))
  await userEvent.type(await screen.findByLabelText('Câu hỏi thử'), 'nghỉ')
  await userEvent.click(screen.getByRole('button', { name: 'Tìm' }))
  expect(await screen.findByText('Sổ tay.pdf')).toBeTruthy()
  if (text) expect(screen.getByText(text)).toBeTruthy()
  else expect(screen.queryByText(/xếp lại/i)).toBeNull()
})

test('Thử tìm kiểu điện thoại (compact) không có ô lọc', async () => {
  setWidth(375)
  at('/app/knowledge', fakeRpc({ kbCollections: [col({})] }))
  expect(await screen.findByLabelText('Câu hỏi thử')).toBeTruthy()
  expect(screen.queryByLabelText('Tên tài liệu chứa')).toBeNull()
  expect(within(screen.getByRole('region', { name: 'Thử tìm' })).queryByLabelText('Cập nhật từ ngày')).toBeNull()
})

const SRC = { id: 's1', collectionId: 'k1', kind: 'note' as const, title: 'Phép năm chưa dùng', url: null, mime: null, status: 'ready' as const, error: null, chunkCount: 1, charCount: 40, addedByName: 'Hà', createdAt: new Date('2026-11-29'), processedAt: new Date('2026-11-29'), size: null, gapTopicId: null, syncId: null, externalUrl: null, externalPath: null }
const withSrc = (over: Record<string, unknown>) => fakeRpc({ kbCollections: [col({})], kbSources: { k1: [{ ...SRC, ...over }] }, kbChunks: { s1: { total: 1, items: [{ id: 'c1', ord: 0, loc: {}, text: 'Chuyển tối đa 5 ngày.' }] } } })

test('xem nguồn tạo từ lỗ hổng: dòng "Thêm từ lỗ hổng: <tên chủ đề>" là link sang tab Lỗ hổng', async () => {
  at('/app/knowledge/k1/s1', withSrc({ gapTopicId: 'g1', gapTopicTitle: 'Nghỉ phép năm có được cộng dồn sang năm sau không?' }))
  const link = await screen.findByRole('link', { name: 'Nghỉ phép năm có được cộng dồn sang năm sau không?' })
  expect(link.closest('p,span,div')!.textContent).toContain('Thêm từ lỗ hổng:')
  expect(link.getAttribute('href')).toBe('/app/knowledge/k1?tab=gaps')
})

test('xem nguồn tạo từ lỗ hổng mà chủ đề đã mất: vẫn có dòng, không có tên', async () => {
  at('/app/knowledge/k1/s1', withSrc({ gapTopicId: 'g1' }))
  expect(await screen.findByText('Thêm từ lỗ hổng tri thức')).toBeTruthy()
})

test('xem nguồn thường: không có dòng Thêm từ lỗ hổng', async () => {
  at('/app/knowledge/k1/s1', withSrc({}))
  expect(await screen.findByText('Chuyển tối đa 5 ngày.')).toBeTruthy()
  expect(screen.queryByText(/Thêm từ lỗ hổng/)).toBeNull()
})
