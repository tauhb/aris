import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { useRoute } from '../src/lib/route.ts'
import { KnowledgePage } from '../src/pages/KnowledgePage.tsx'
import { type FakeData, fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

type Src = NonNullable<FakeData['kbSources']>[string][number]
const src = (over: Partial<Src>): Src => ({ id: 's1', collectionId: 'k2', kind: 'file', title: 'Chính sách đổi trả và bảo hành.docx', url: null, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', status: 'ready', error: null, chunkCount: 24, charCount: 18420, addedByName: 'Hà', createdAt: new Date('2026-11-20'), processedAt: new Date('2026-11-20'), size: 30000, syncId: null, externalUrl: null, externalPath: null, ...over })
const seed = () => fakeRpc({
  kbCollections: [{ id: 'k2', scope: 'space', spaceId: 's1', name: 'Sản phẩm và bảng giá', description: 'Giá, thông số, chính sách đổi trả.', forGuests: true, showSourcesToGuests: false, orgScope: null, sources: 4, chunks: 41, processing: 1, errors: 1, required: false, pages: 0, bots: [{ id: 'b1', name: 'Bé Na' }], updatedAt: new Date(), canEdit: true, canArchive: true }],
  kbSources: { k2: [
    src({}),
    src({ id: 's2', kind: 'url', title: 'anphat.vn/huong-dan-lap-dat', url: 'https://anphat.vn/huong-dan-lap-dat', mime: null, status: 'ready_lexical', chunkCount: 11 }),
    src({ id: 's3', kind: 'file', title: 'Tờ rơi (scan).pdf', mime: 'application/pdf', status: 'error', error: 'PDF chỉ có ảnh, chưa đọc được (cần OCR).', chunkCount: 0 }),
    src({ id: 's4', kind: 'note', title: 'Câu hỏi giao hàng', mime: 'text/markdown', status: 'processing', chunkCount: 0 }),
  ] },
  kbChunks: { s1: { total: 2, items: [{ id: 'c6', ord: 5, loc: { heading: 'Mục 2. Điều kiện đổi trả' }, text: 'Sản phẩm được đổi khi còn nguyên tem.' }, { id: 'c7', ord: 6, loc: { heading: 'Mục 3. Đổi trả trong 7 ngày' }, text: 'Trong 7 ngày kể từ ngày nhận hàng…' }] } },
})
function Routed() { const r = useRoute(); return r.name === 'app' && r.page?.kind === 'kb' ? <KnowledgePage collectionId={r.page.collectionId} sourceId={r.page.sourceId} /> : null }
const at = (path: string, f = seed()) => { history.replaceState(null, '', path); return mountWith(f, <Routed />) }
afterEach(() => { history.replaceState(null, '', '/'); vi.unstubAllGlobals() })

test('bảng nguồn hiện đủ trạng thái và lý do lỗi', async () => {
  at('/app/knowledge/k2')
  const table = await screen.findByRole('table')
  expect(within(table).getByText('Xong')).toBeTruthy()
  expect(within(table).getByText('Xong, chỉ từ khoá')).toBeTruthy()
  expect(within(table).getByText('PDF chỉ có ảnh, chưa đọc được (cần OCR).')).toBeTruthy()
  expect(within(table).getByText('Đang xử lý')).toBeTruthy()
})

test('thêm URL và soạn tay gọi đúng RPC', async () => {
  const f = at('/app/knowledge/k2')
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nguồn' }))
  await userEvent.click(screen.getByRole('tab', { name: 'Trang web' }))
  await userEvent.type(screen.getByLabelText('Đường dẫn trang web'), 'https://anphat.vn/bao-hanh')
  await userEvent.click(screen.getByRole('button', { name: 'Lấy trang' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.addUrl', { collectionId: 'k2', url: 'https://anphat.vn/bao-hanh' }]))
  await userEvent.click(screen.getByRole('tab', { name: 'Soạn tay' }))
  await userEvent.type(screen.getByLabelText('Tiêu đề'), 'Giờ mở cửa')
  await userEvent.type(screen.getByLabelText('Nội dung (Markdown)'), '8h–17h')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.addNote', { collectionId: 'k2', title: 'Giờ mở cửa', body: '8h–17h' }]))
})

test('tải tệp: gửi form tới /api/kb/upload; tệp quá 10 MB báo ngay, không gửi', async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 'sx' }), { status: 201 }))
  vi.stubGlobal('fetch', fetchMock)
  at('/app/knowledge/k2')
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nguồn' }))
  const input = screen.getByLabelText(/Kéo thả tệp/) as HTMLInputElement
  await userEvent.upload(input, [new File(['xin chào'], 'a.txt', { type: 'text/plain' }), new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'lon.pdf', { type: 'application/pdf' })])
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
  expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toContain('/api/kb/upload')
  expect(await screen.findByText(/lon\.pdf.*vượt 10 MB/)).toBeTruthy()
})

test('menu dòng: Thử lại với nguồn lỗi, Xoá nguồn có xác nhận', async () => {
  const f = at('/app/knowledge/k2')
  await userEvent.click(await screen.findByRole('button', { name: 'Thao tác với Tờ rơi (scan).pdf' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Thử lại' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.retrySource', { id: 's3' }]))
  await userEvent.click(screen.getByRole('button', { name: 'Thao tác với Câu hỏi giao hàng' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Xoá nguồn' }))
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Xoá' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.deleteSource', { id: 's4' }]))
})

test('xem nguồn: đoạn có vị trí, đoạn mở từ trích dẫn được đánh dấu', async () => {
  history.replaceState(null, '', '/app/knowledge/k2/s1#chunk-c7')
  mountWith(seed(), <Routed />)
  expect(await screen.findByText('Đoạn 6 · Mục 2. Điều kiện đổi trả')).toBeTruthy()
  const marked = document.getElementById('chunk-c7')!
  expect(marked.getAttribute('data-current')).toBe('true')
})

test('nguồn soạn tay sửa tại chỗ', async () => {
  const f = seed()
  f.data.kbChunks!.s4 = { total: 1, items: [{ id: 'c9', ord: 0, loc: { heading: 'Giao hàng' }, text: 'Nội thành 1–2 ngày.' }] }
  history.replaceState(null, '', '/app/knowledge/k2/s4')
  mountWith(f, <Routed />)
  const body = await screen.findByLabelText('Nội dung (Markdown)')
  await userEvent.clear(body); await userEvent.type(body, 'Nội thành 1 ngày.')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.updateNote', { id: 's4', title: 'Câu hỏi giao hàng', body: 'Nội thành 1 ngày.' }]))
})

test('tab Bot dùng bộ này: chỉ bot quản lý được, bỏ gán đọc bots.kb.get trước, báo khi tắt Chỉ trả lời theo tài liệu', async () => {
  const f = seed()
  f.data.bots = [{ ...f.data.bots[0]!, id: 'b1', name: 'Bé Na', canManage: true }, { ...f.data.bots[0]!, id: 'b9', name: 'Bot người khác', canManage: false }]
  f.data.botKb = { b1: { collectionIds: ['k2'], docsOnly: true } }
  at('/app/knowledge/k2', f)
  await userEvent.click(await screen.findByRole('tab', { name: /Bot dùng bộ này/ }))
  const sw = await screen.findByRole('switch', { name: 'Bé Na dùng bộ này' })
  expect(screen.queryByRole('switch', { name: 'Bot người khác dùng bộ này' })).toBeNull()
  await userEvent.click(sw)
  await waitFor(() => expect(f.calls).toContainEqual(['bots.kb.set', { botId: 'b1', collectionIds: [] }]))
  expect(f.calls.findIndex((c) => c[0] === 'bots.kb.get')).toBeLessThan(f.calls.findIndex((c) => c[0] === 'bots.kb.set'))
  expect(await screen.findByText('Bot "Bé Na" không còn bộ tài liệu nào nên đã tắt "Chỉ trả lời theo tài liệu".')).toBeTruthy()
})

test('bộ công ty chỉ đọc: không có nút sửa, thêm, xoá; menu dòng chỉ còn Tải tệp gốc', async () => {
  const f = seed()
  Object.assign(f.data.kbCollections![0]!, { scope: 'org', spaceId: null, orgScope: { all: true, spaceIds: [], departmentIds: [] }, canEdit: false, canArchive: false })
  at('/app/knowledge/k2', f)
  await screen.findByRole('table')
  expect(screen.queryByRole('button', { name: 'Thêm nguồn' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Sửa bộ' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Xoá bộ' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Thao tác với Câu hỏi giao hàng' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Thao tác với Tờ rơi (scan).pdf' }))
  expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Tải tệp gốc'])
})

test('Xoá bộ có xác nhận ghi số nguồn và đoạn', async () => {
  const f = at('/app/knowledge/k2')
  await userEvent.click(await screen.findByRole('button', { name: 'Xoá bộ' }))
  const dlg = screen.getByRole('alertdialog')
  expect(within(dlg).getByText('4 nguồn và 41 đoạn sẽ bị xoá hẳn sau 30 ngày. Bot đang dùng bộ này sẽ không tìm được nữa.')).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Xoá' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.archive', { id: 'k2' }]))
})

test('đoạn mở từ trích dẫn nằm sau 100 đoạn đầu: hỏi kb.chunk rồi tải trang chứa nó và đánh dấu', async () => {
  const f = seed()
  f.data.kbChunks!.s1 = { total: 200, items: Array.from({ length: 200 }, (_, k) => ({ id: `c${k}`, ord: k, loc: {}, text: `Đoạn số ${k}` })) }
  history.replaceState(null, '', '/app/knowledge/k2/s1#chunk-c150')
  mountWith(f, <Routed />)
  await waitFor(() => expect(document.getElementById('chunk-c150')?.getAttribute('data-current')).toBe('true'))
  expect(f.calls).toContainEqual(['kb.chunk', { chunkId: 'c150' }])
  expect(f.calls).toContainEqual(['kb.chunks', { sourceId: 's1', offset: 100 }])
  expect(screen.getByText('Đoạn 101–200 của 200')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Xem đoạn trước' }))
  expect(await screen.findByText('Đoạn 1–200 của 200')).toBeTruthy()
})

test('tab bot: FORBIDDEN của máy chủ hiện đúng câu; bots.kb.get FORBIDDEN không làm hỏng tab', async () => {
  const f = seed()
  f.data.bots = [{ ...f.data.bots[0]!, id: 'b1', name: 'Bé Na', canManage: true }, { ...f.data.bots[0]!, id: 'b3', name: 'Tí', canManage: true }]
  f.data.botKbSetError = { b1: Object.assign(new Error('Có bộ tài liệu anh không dùng được cho bot này'), { code: 'FORBIDDEN' }) }
  f.data.botKbGetError = { b3: Object.assign(new Error(''), { code: 'FORBIDDEN' }) }
  at('/app/knowledge/k2', f)
  await userEvent.click(await screen.findByRole('tab', { name: /Bot dùng bộ này/ }))
  const sw = await screen.findByRole('switch', { name: 'Bé Na dùng bộ này' }) as HTMLInputElement
  await userEvent.click(sw)
  expect(await screen.findByText('Có bộ tài liệu anh không dùng được cho bot này')).toBeTruthy()
  await waitFor(() => expect(sw.checked).toBe(true))
  const sw3 = screen.getByRole('switch', { name: 'Tí dùng bộ này' }) as HTMLInputElement
  await userEvent.click(sw3)
  expect(await screen.findByText('Anh không có quyền đổi bộ tài liệu của bot "Tí".')).toBeTruthy()
  await waitFor(() => expect(sw3.checked).toBe(false))
  expect(f.calls.some((c) => c[0] === 'bots.kb.set' && (c[1] as { botId: string }).botId === 'b3')).toBe(false)
})

test('menu dòng vẽ ngoài khung cuộn của bảng, Esc đóng và trả focus về nút ⋯', async () => {
  at('/app/knowledge/k2')
  const btn = await screen.findByRole('button', { name: 'Thao tác với Tờ rơi (scan).pdf' })
  await userEvent.click(btn)
  const menu = screen.getByRole('menu')
  expect(menu.closest('.kb-table-wrap')).toBeNull()
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(btn)
})

test('tải lên mất mạng báo câu dễ hiểu', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
  at('/app/knowledge/k2')
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nguồn' }))
  await userEvent.upload(screen.getByLabelText(/Kéo thả tệp/) as HTMLInputElement, new File(['x'], 'a.txt', { type: 'text/plain' }))
  expect(await screen.findByText('a.txt: Mất kết nối, tải lên chưa xong. Thử lại sau.')).toBeTruthy()
})
