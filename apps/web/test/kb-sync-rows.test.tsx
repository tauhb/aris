import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { useRoute } from '../src/lib/route.ts'
import { KnowledgePage } from '../src/pages/KnowledgePage.tsx'
import { CitationPanel } from '../src/shell/Citations.tsx'
import { type FakeData, fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

type Src = NonNullable<FakeData['kbSources']>[string][number]
type Sy = NonNullable<FakeData['kbSyncs']>[string][number]
const src = (over: Partial<Src>): Src => ({ id: 's1', collectionId: 'k2', kind: 'file', title: 'Quy chế lương 2026', url: null, mime: 'application/pdf', status: 'ready', error: null, chunkCount: 24, charCount: 18420, addedByName: 'Hà', createdAt: new Date('2026-11-20'), processedAt: new Date('2026-11-20'), size: 30000, syncId: null, externalUrl: null, externalPath: null, ...over })
const sync = (o: Partial<Sy> = {}): Sy => ({ id: 'sy1', collectionId: 'k2', kind: 'drive', title: 'Tài liệu nhân sự', config: { recursive: true }, schedule: { every: 'day', at: '07:00' }, scheduleText: 'Mỗi ngày lúc 07:00',
  paused: false, hasSecret: false, running: false, queued: false, nextRunAt: null, lastRunAt: '2026-11-29T00:00:00.000Z', lastStatus: 'ok', lastError: null,
  lastStats: { added: 3, updated: 2, removed: 1, unchanged: 35, failed: 1 }, sourceCount: 42, chunkCount: 612, createdByName: 'Hà', canEdit: true, canRun: true, canTakeOver: false, ...o })
const seed = (over: Partial<FakeData> = {}) => fakeRpc({
  kbCollections: [{ id: 'k2', scope: 'space', spaceId: 's1', name: 'Quy định nội bộ', description: '', forGuests: false, showSourcesToGuests: false, orgScope: null, sources: 3, chunks: 0, processing: 0, errors: 0, required: false, pages: 0, bots: [], updatedAt: new Date(), canEdit: true, canArchive: true }],
  kbSources: { k2: [] }, ...over,
})
function Routed() { const r = useRoute(); return r.name === 'app' && r.page?.kind === 'kb' ? <KnowledgePage collectionId={r.page.collectionId} sourceId={r.page.sourceId} /> : null }
const at = (f = seed()) => { history.replaceState(null, '', '/app/knowledge/k2'); return mountWith(f, <Routed />) }
const child = (o: Partial<Src> = {}) => src({ id: 's1', title: 'Quy chế lương 2026', syncId: 'sy1', externalPath: 'Chính sách/Quy chế lương 2026', externalUrl: 'https://docs.google.com/document/d/x', ...o })
const withSync = (o: Partial<Sy> = {}, extra: Partial<FakeData> = {}) => seed({ kbSyncs: { k2: [sync(o)] }, kbSources: { k2: [child(), src({ id: 's2', title: 'Quy trình mua sắm.docx', syncId: null })] }, ...extra })
afterEach(() => { history.replaceState(null, '', '/'); vi.unstubAllGlobals() })

test('dòng nhóm đứng đầu, mở ra thấy nguồn con chỉ đọc và link nơi gốc', async () => {
  at(withSync())
  const rows = await screen.findAllByRole('row')
  expect(within(rows[1]!).getByText('Tài liệu nhân sự')).toBeTruthy()
  expect(screen.getByText(/\+3 · sửa 2 · bỏ 1/)).toBeTruthy()
  expect(screen.getByText('Mỗi ngày lúc 07:00 · gồm thư mục con · 42 tệp')).toBeTruthy()
  expect(screen.queryByText('Quy chế lương 2026')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Mở Tài liệu nhân sự' }))
  expect(screen.getByRole('link', { name: 'Mở ở Drive' }).getAttribute('href')).toBe('https://docs.google.com/document/d/x')
  await userEvent.click(screen.getByRole('button', { name: /Thao tác với Quy chế lương 2026/ }))
  expect(screen.queryByRole('menuitem', { name: 'Đổi tên' })).toBeNull()
  expect(screen.queryByRole('menuitem', { name: 'Xoá nguồn' })).toBeNull()
  expect(screen.getByRole('menuitem', { name: 'Tải tệp gốc' })).toBeTruthy()
})

test('mở nhóm chỉ hiện 3 nguồn đầu, Xem tất cả hiện hết', async () => {
  const kids = [1, 2, 3, 4, 5].map((n) => child({ id: `c${n}`, title: `Tệp ${n}`, externalUrl: null }))
  at(seed({ kbSyncs: { k2: [sync({ sourceCount: 5 })] }, kbSources: { k2: kids } }))
  await userEvent.click(await screen.findByRole('button', { name: 'Mở Tài liệu nhân sự' }))
  expect(screen.getByText('Tệp 3')).toBeTruthy()
  expect(screen.queryByText('Tệp 4')).toBeNull()
  expect(screen.getByText(/và 2 tệp khác/)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Xem tất cả' }))
  expect(screen.getByText('Tệp 5')).toBeTruthy()
})

test('trạng thái: Đang đồng bộ, Tạm dừng, Một phần, Lỗi, lần đầu', async () => {
  const f = seed({ kbSyncs: { k2: [
    sync({ id: 'a', title: 'A', running: true }), sync({ id: 'b', title: 'B', paused: true }),
    sync({ id: 'c', title: 'C', lastStatus: 'partial', lastError: '2 trang không mở được, giữ bản cũ.' }),
    sync({ id: 'd', title: 'D', lastStatus: 'error', lastError: 'Không mở được thư mục.' }),
    sync({ id: 'e', title: 'E', lastStatus: null, lastRunAt: null, lastStats: null }),
  ] }, kbSources: { k2: [] } })
  at(f)
  const t = await screen.findByRole('table')
  expect(within(t).getByText('Đang đồng bộ')).toBeTruthy()
  expect(within(t).getByText('Tạm dừng')).toBeTruthy()
  expect(within(t).getByText('Một phần')).toBeTruthy()
  expect(within(t).getByText('2 trang không mở được, giữ bản cũ.')).toBeTruthy()
  expect(within(t).getByText('Lỗi')).toBeTruthy()
  expect(within(t).getByText('Không mở được thư mục.')).toBeTruthy()
  expect(within(t).getByText('Đang đồng bộ lần đầu')).toBeTruthy()
  expect(within(t).getByRole('button', { name: 'Đang chạy' }).hasAttribute('disabled')).toBe(true)
})

test('Đồng bộ ngay, Tạm dừng gọi RPC; người không có quyền sửa không thấy Sửa, Xoá', async () => {
  const f = at(withSync())
  await userEvent.click(await screen.findByRole('button', { name: 'Đồng bộ ngay' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.syncs.runNow', { id: 'sy1' }]))
  await userEvent.click(screen.getByRole('button', { name: 'Thao tác với đồng bộ Tài liệu nhân sự' }))
  expect(screen.getByRole('menuitem', { name: 'Sửa' })).toBeTruthy()
  await userEvent.click(screen.getByRole('menuitem', { name: 'Tạm dừng' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.syncs.pause', { id: 'sy1', paused: true }]))
})
test('không có quyền sửa: menu không có Sửa, Xoá đồng bộ', async () => {
  at(withSync({ canEdit: false, canRun: false }))
  await userEvent.click(await screen.findByRole('button', { name: 'Thao tác với đồng bộ Tài liệu nhân sự' }))
  expect(screen.getByRole('menuitem', { name: 'Nhật ký' })).toBeTruthy()
  expect(screen.queryByRole('menuitem', { name: 'Sửa' })).toBeNull()
  expect(screen.queryByRole('menuitem', { name: 'Xoá đồng bộ' })).toBeNull()
  expect(screen.queryByRole('menuitem', { name: 'Tạm dừng' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Đồng bộ ngay' })).toBeNull()
})
test('Đồng bộ ngay lỗi CONFLICT hiện câu của máy chủ', async () => {
  const f = withSync()
  const run = vi.spyOn(f.rpc.kb.syncs, 'runNow').mockRejectedValue(Object.assign(new Error('Vừa đồng bộ, thử lại sau ít phút.'), { code: 'CONFLICT' }))
  at(f)
  await userEvent.click(await screen.findByRole('button', { name: 'Đồng bộ ngay' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Vừa đồng bộ, thử lại sau ít phút.')
  expect(run).toHaveBeenCalled()
})

test('Sửa mở hộp nhỏ: đổi lịch và tên gọi kb.syncs.update', async () => {
  const f = at(withSync())
  await userEvent.click(await screen.findByRole('button', { name: 'Thao tác với đồng bộ Tài liệu nhân sự' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Sửa' }))
  const d = screen.getByRole('dialog')
  await userEvent.click(within(d).getByRole('radio', { name: 'Mỗi giờ' }))
  await userEvent.click(within(d).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.syncs.update', { id: 'sy1', schedule: { every: 'hour' } }]))
})
test('Sửa đồng bộ GitHub: dán token mới hoặc xoá token', async () => {
  const f = at(withSync({ kind: 'github', hasSecret: true, config: { branch: 'main', path: 'docs/' } }))
  await userEvent.click(await screen.findByRole('button', { name: 'Thao tác với đồng bộ Tài liệu nhân sự' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Sửa' }))
  const d = screen.getByRole('dialog')
  await userEvent.type(within(d).getByLabelText(/Token mới/), 'ghp_abc')
  await userEvent.click(within(d).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.syncs.update', { id: 'sy1', token: 'ghp_abc' }]))
})

test('Xoá đồng bộ hỏi giữ hay xoá nguồn con', async () => {
  const f = at(withSync())
  await userEvent.click(await screen.findByRole('button', { name: 'Thao tác với đồng bộ Tài liệu nhân sự' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Xoá đồng bộ' }))
  const d = screen.getByRole('alertdialog')
  expect((within(d).getByRole('radio', { name: /Xoá cả 42 nguồn đã đồng bộ/ }) as HTMLInputElement).checked).toBe(true)
  await userEvent.click(within(d).getByRole('radio', { name: /Giữ 42 nguồn/ }))
  await userEvent.click(within(d).getByRole('button', { name: 'Xoá đồng bộ' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.syncs.delete', { id: 'sy1', keepSources: true }]))
})

test('Cần nối lại hiện Dùng kết nối của em', async () => {
  const f = at(withSync({ lastStatus: 'needs_reauth', canTakeOver: true, lastError: 'Kết nối Google Drive của Lan không còn dùng được.' }))
  expect(await screen.findByText('Cần nối lại')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Dùng kết nối của em' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.syncs.takeOver', { id: 'sy1' }]))
})

test('Nhật ký liệt kê lần chạy và mục thay đổi', async () => {
  const run = { id: 'r1', trigger: 'schedule' as const, status: 'partial' as const, stats: { added: 1, updated: 0, removed: 1, unchanged: 5, failed: 1 }, error: null,
    items: [{ title: 'Biểu mẫu/Đơn xin nghỉ phép.docx', change: 'added' as const }, { title: 'Quy chế lương 2025', change: 'removed' as const, reason: 'đã xoá ở Drive' }, { title: 'Sổ tay.pdf', change: 'failed' as const, reason: 'Tệp lớn hơn 10 MB, bỏ qua.' }],
    startedAt: '2026-11-29T00:00:00.000Z', finishedAt: '2026-11-29T00:01:12.000Z' }
  const old = { id: 'r0', trigger: 'manual' as const, status: 'error' as const, stats: { added: 0, updated: 0, removed: 0, unchanged: 0, failed: 0 }, error: 'Không gọi được Google Drive (lỗi mạng).', items: [], startedAt: '2026-11-28T00:00:00.000Z', finishedAt: '2026-11-28T00:00:05.000Z' }
  const f = at(withSync({}, { kbSyncRuns: { sy1: [run, old] } }))
  await userEvent.click(await screen.findByRole('button', { name: 'Thao tác với đồng bộ Tài liệu nhân sự' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Nhật ký' }))
  const log = await screen.findByRole('complementary', { name: 'Nhật ký đồng bộ' })
  await waitFor(() => expect(f.calls).toContainEqual(['kb.syncs.runs', { id: 'sy1' }]))
  expect(await within(log).findByText('Bỏ')).toBeTruthy()
  expect(within(log).getByText('Quy chế lương 2025')).toBeTruthy()
  expect(within(log).getByText('Tệp lớn hơn 10 MB, bỏ qua.')).toBeTruthy()
  expect(within(log).getByText('Không gọi được Google Drive (lỗi mạng).')).toBeTruthy()
  expect(within(log).getByText('theo lịch · 1 phút 12 giây')).toBeTruthy()
  expect(within(log).getByText(/Đồng bộ ngay/)).toBeTruthy()
  expect(within(log).getByText(/Mỗi lần chạy ghi tối đa 50 mục/)).toBeTruthy()
  await userEvent.click(within(log).getByRole('button', { name: 'Đóng nhật ký' }))
  expect(screen.queryByRole('complementary', { name: 'Nhật ký đồng bộ' })).toBeNull()
})

test('panel trích dẫn có Mở ở Drive với nguồn đồng bộ', async () => {
  const item = { n: 1, sourceId: 's9', chunkId: 'cx', collectionId: 'k1', title: 'Quy chế lương 2026', loc: {} }
  mountWith(fakeRpc({ kbChunks: { s9: { total: 1, items: [{ id: 'cx', ord: 0, loc: {}, text: 'Lương đóng ngày 5.', externalUrl: 'https://docs.google.com/document/d/x', syncKind: 'drive' }] } } }), <CitationPanel item={item} onClose={() => {}} />)
  expect((await screen.findByRole('link', { name: 'Mở ở Drive' })).getAttribute('href')).toBe('https://docs.google.com/document/d/x')
  expect(screen.getByRole('link', { name: 'Mở tài liệu' })).toBeTruthy()
})

test('link nơi gốc chỉ http(s): javascript: không thành link', async () => {
  at(seed({ kbSyncs: { k2: [sync()] }, kbSources: { k2: [child({ externalUrl: 'javascript:alert(1)' })] } }))
  await userEvent.click(await screen.findByRole('button', { name: 'Mở Tài liệu nhân sự' }))
  expect(screen.getByText('Quy chế lương 2026')).toBeTruthy()
  expect(screen.queryByRole('link', { name: 'Mở ở Drive' })).toBeNull()
  const a = within(screen.getByRole('table')).queryAllByRole('link').filter((l) => l.getAttribute('href')?.startsWith('javascript'))
  expect(a).toHaveLength(0)
})
test('trích dẫn: javascript: không thành link Mở ở Drive; link thật có noreferrer', async () => {
  const item = { n: 1, sourceId: 's9', chunkId: 'cx', collectionId: 'k1', title: 'T', loc: {} }
  mountWith(fakeRpc({ kbChunks: { s9: { total: 1, items: [{ id: 'cx', ord: 0, loc: {}, text: 'Chữ đoạn', externalUrl: 'javascript:alert(1)', syncKind: 'drive' }] } } }), <CitationPanel item={item} onClose={() => {}} />)
  await screen.findByText('Chữ đoạn')
  expect(screen.queryByRole('link', { name: 'Mở ở Drive' })).toBeNull()
})
test('nhật ký: focus vào nút đóng khi mở, về nút ⋯ khi đóng; Esc đóng', async () => {
  at(withSync({}, { kbSyncRuns: { sy1: [] } }))
  const more = await screen.findByRole('button', { name: 'Thao tác với đồng bộ Tài liệu nhân sự' })
  await userEvent.click(more)
  await userEvent.click(screen.getByRole('menuitem', { name: 'Nhật ký' }))
  const close = await screen.findByRole('button', { name: 'Đóng nhật ký' })
  expect(document.activeElement).toBe(close)
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('complementary', { name: 'Nhật ký đồng bộ' })).toBeNull()
  expect(document.activeElement).toBe(more)
})
test('đồng bộ đang chờ chạy: bảng tự hỏi lại tới khi chuyển sang đang chạy', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const over = { kbSyncs: { k2: [sync({ queued: true, lastStatus: null, lastRunAt: null })] }, kbSources: { k2: [] } }
    const f = at(seed(over))
    await screen.findByText('Tài liệu nhân sự')
    expect(screen.queryByText('Đang đồng bộ')).toBeNull()
    const n = () => f.calls.filter((c) => c[0] === 'kb.syncs.list').length
    const before = n()
    over.kbSyncs.k2 = [sync({ queued: false, running: true })]
    await vi.advanceTimersByTimeAsync(5100)
    expect(await screen.findByText('Đang đồng bộ')).toBeTruthy()
    expect(n()).toBeGreaterThan(before)
  } finally { vi.useRealTimers() }
})
test('đồng bộ chạy xong: tải lại nguồn và danh sách bộ đúng một lần', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const over = { kbSyncs: { k2: [sync({ running: true })] }, kbSources: { k2: [] } }
    const f = at(seed(over))
    expect(await screen.findByText('Đang đồng bộ')).toBeTruthy()
    const n = (name: string) => f.calls.filter((c) => c[0] === name).length
    const before = { s: n('kb.sources'), l: n('kb.list') }
    over.kbSyncs.k2 = [sync({ running: false })]
    await vi.advanceTimersByTimeAsync(5100)
    await waitFor(() => expect(screen.queryByText('Đang đồng bộ')).toBeNull())
    await vi.advanceTimersByTimeAsync(1000)
    expect(n('kb.sources') - before.s).toBe(1)
    expect(n('kb.list') - before.l).toBe(1)
  } finally { vi.useRealTimers() }
})
