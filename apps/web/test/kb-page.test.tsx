import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { kbPath, pageListScreen, parseRoute, useRoute } from '../src/lib/route.ts'
import { KnowledgePage } from '../src/pages/KnowledgePage.tsx'
import { type FakeData, fakeRpc } from './fake-rpc.ts'
import { resetWidth, setWidth } from './media.ts'
import { mountWith } from './render-rpc.tsx'

type Col = NonNullable<FakeData['kbCollections']>[number]
const col = (over: Partial<Col>): Col => ({ id: 'k1', scope: 'space', spaceId: 's1', name: 'Sổ tay nhân sự', description: '', forGuests: false, showSourcesToGuests: false, orgScope: null, sources: 14, chunks: 412, processing: 0, errors: 0, required: false, pages: 0, bots: [{ id: 'b1', name: 'Lan' }], updatedAt: new Date(), canEdit: true, canArchive: true, ...over })
const seed = () => fakeRpc({
  kbCollections: [
    col({}),
    col({ id: 'k2', name: 'Sản phẩm và bảng giá', forGuests: true, processing: 1, bots: [] }),
    col({ id: 'k3', scope: 'org', spaceId: null, name: 'Quy chế công ty', orgScope: { all: true, spaceIds: [], departmentIds: [] }, canEdit: false, canArchive: false }),
  ],
  kbHits: [{ chunkId: 'c1', sourceId: 's1', collectionId: 'k1', title: 'Sổ tay nhân sự 2026.pdf', loc: { page: 12, heading: 'Nghỉ phép năm' }, text: 'Nhân viên chính thức được nghỉ phép năm 12 ngày.', score: 0.03, via: 'both', similarity: 0.82 }],
})
function Routed() { const r = useRoute(); return r.name === 'app' && r.page?.kind === 'kb' ? <KnowledgePage collectionId={r.page.collectionId} sourceId={r.page.sourceId} /> : null }
const at = (path: string, f = seed()) => { history.replaceState(null, '', path); return mountWith(f, <Routed />) }
afterEach(() => { resetWidth(); history.replaceState(null, '', '/') })

test('kbPath và parseRoute khớp nhau', () => {
  expect(kbPath()).toBe('/app/knowledge')
  expect(kbPath({ collectionId: 'k1' })).toBe('/app/knowledge/k1')
  expect(kbPath({ collectionId: 'k1', sourceId: 's1' })).toBe('/app/knowledge/k1/s1')
  expect(parseRoute('/app/knowledge')).toEqual({ name: 'app', botId: null, page: { kind: 'kb', collectionId: null, sourceId: null, sub: null } })
  expect(parseRoute('/app/knowledge/k1')).toEqual({ name: 'app', botId: null, page: { kind: 'kb', collectionId: 'k1', sourceId: null, sub: null } })
  expect(parseRoute('/app/knowledge/k1/s1')).toEqual({ name: 'app', botId: null, page: { kind: 'kb', collectionId: 'k1', sourceId: 's1', sub: null } })
  expect(parseRoute('/app/knowledge/k1/s1/x')).toEqual({ name: 'app', botId: null, page: { kind: 'kb', collectionId: null, sourceId: null, sub: null } })
  expect(pageListScreen({ kind: 'kb', collectionId: null, sourceId: null, sub: null })).toBe(true)
  expect(pageListScreen({ kind: 'kb', collectionId: 'k1', sourceId: null, sub: null })).toBe(false)
})

test('danh sách bộ chia hai nhóm, bộ công ty có khoá, nhãn Dành cho khách, số đang xử lý', async () => {
  at('/app/knowledge')
  const space = await screen.findByRole('group', { name: 'Của space này' })
  expect(within(space).getByText('Sổ tay nhân sự')).toBeTruthy()
  expect(within(space).getByText('Dành cho khách')).toBeTruthy()
  expect(within(space).getByText(/1 đang xử lý/)).toBeTruthy()
  const org = screen.getByRole('group', { name: 'Của công ty' })
  expect(within(org).getByLabelText('Chỉ đọc')).toBeTruthy()
})

test('dải báo chưa có model embedding', async () => {
  at('/app/knowledge')
  expect(await screen.findByText(/Đang tìm theo từ khoá/)).toBeTruthy()
})

test('có model embedding thì không hiện dải báo', async () => {
  const f = fakeRpc({ kbStatus: { embedding: true, isAdmin: false }, kbCollections: [col({})] })
  at('/app/knowledge', f)
  expect(await screen.findByRole('heading', { name: 'Thử tìm' })).toBeTruthy()
  await waitFor(() => expect(f.calls.some(([n]) => n === 'kb.status')).toBe(true))
  await new Promise((r) => setTimeout(r, 0))
  expect(screen.queryByText(/Đang tìm theo từ khoá/)).toBeNull()
})

test('Thử tìm gọi kb.trySearch và hiện đoạn kèm nguồn, vị trí, cách khớp', async () => {
  const f = at('/app/knowledge')
  await userEvent.type(await screen.findByLabelText('Câu hỏi thử'), 'nghi phep nam')
  await userEvent.click(screen.getByRole('button', { name: 'Tìm' }))
  expect(await screen.findByText('Sổ tay nhân sự 2026.pdf')).toBeTruthy()
  expect(screen.getByText('tr.12 · Nghỉ phép năm')).toBeTruthy()
  expect(screen.getByText(/từ khoá \+ nghĩa/)).toBeTruthy()
  expect(f.calls).toContainEqual(['kb.trySearch', { spaceId: 's1', query: 'nghi phep nam' }])
})

test('390: "Tạo bộ tài liệu" ở màn danh sách mở được hộp tạo', async () => {
  setWidth(390)
  at('/app/knowledge')
  await screen.findByText('Sổ tay nhân sự')
  await userEvent.click(screen.getByRole('button', { name: 'Tạo bộ tài liệu' }))
  expect(await screen.findByRole('dialog', { name: 'Tạo bộ tài liệu' })).toBeTruthy()
})

test('tạo bộ: hộp có tên, mô tả, Dành cho khách; "Hiện nguồn cho khách" chỉ bật được khi Dành cho khách', async () => {
  const f = at('/app/knowledge')
  await userEvent.click(await screen.findByRole('button', { name: 'Tạo bộ tài liệu' }))
  const dlg = screen.getByRole('dialog', { name: 'Tạo bộ tài liệu' })
  await userEvent.type(within(dlg).getByLabelText('Tên bộ'), 'Quy trình kho')
  expect((within(dlg).getByLabelText('Hiện nguồn cho khách') as HTMLInputElement).disabled).toBe(true)
  await userEvent.click(within(dlg).getByLabelText('Dành cho khách'))
  expect((within(dlg).getByLabelText('Hiện nguồn cho khách') as HTMLInputElement).disabled).toBe(false)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Tạo bộ' }))
  await waitFor(() => expect(f.calls.some(([n, i]) => n === 'kb.create' && (i as { name: string }).name === 'Quy trình kho')).toBe(true))
  await waitFor(() => expect(location.pathname).toBe('/app/knowledge/k4'))
})

test('trạng thái trống: chưa có bộ nào', async () => {
  at('/app/knowledge', fakeRpc({ kbCollections: [] }))
  expect(await screen.findByText('Cho bot đọc tài liệu của công ty')).toBeTruthy()
})

test('điện thoại: danh sách toàn trang, có ô thử tìm', async () => {
  setWidth(375)
  at('/app/knowledge')
  expect(await screen.findByLabelText('Câu hỏi thử')).toBeTruthy()
  expect(screen.getByText('Sổ tay nhân sự')).toBeTruthy()
})

test('bộ không có trong danh sách: về trang không id', async () => {
  at('/app/knowledge/khong-co')
  await waitFor(() => expect(location.pathname).toBe('/app/knowledge'))
})

test('Thử tìm không ra gì: câu báo có câu hỏi', async () => {
  at('/app/knowledge', fakeRpc({ kbCollections: [col({})], kbHits: [] }))
  await userEvent.type(await screen.findByLabelText('Câu hỏi thử'), 'thai san')
  await userEvent.click(screen.getByRole('button', { name: 'Tìm' }))
  expect(await screen.findByText(/Không có đoạn nào liên quan đến "thai san" trong các bộ đang chọn\./)).toBeTruthy()
})

test('dải báo: quản trị có link mở cài đặt model', async () => {
  at('/app/knowledge', fakeRpc({ kbStatus: { embedding: false, isAdmin: true }, kbCollections: [col({})] }))
  await userEvent.click(await screen.findByRole('link', { name: 'Mở cài đặt model' }))
  expect(location.pathname).toBe('/admin')
})

const twoSpaces = () => fakeRpc({ kbCollections: [col({}), col({ id: 'k9', spaceId: 's2', name: 'Kịch bản chăm sóc' })] })
const listCalls = (f: ReturnType<typeof fakeRpc>) => f.calls.filter(([n]) => n === 'kb.list').map(([, i]) => (i as { spaceId: string }).spaceId)

test('chỉ tải danh sách của space đang xem; link tới bộ ở space khác thì tìm space đó và mở', async () => {
  const f = at('/app/knowledge', twoSpaces())
  expect(await screen.findByRole('heading', { name: 'Thử tìm' })).toBeTruthy()
  expect(listCalls(f)).toEqual(['s1'])
})

test('link sâu tới bộ của space khác: gọi kb.list space đó, chuyển sang space đó, không về trang không id', async () => {
  const f = at('/app/knowledge/k9', twoSpaces())
  await waitFor(() => expect((screen.getByLabelText('Space') as HTMLSelectElement).value).toBe('s2'))
  expect(listCalls(f)).toContain('s2')
  expect(location.pathname).toBe('/app/knowledge/k9')
})

test('kb.list của một space lỗi: link sâu không bị đưa về trang không id, có câu lỗi và Thử lại', async () => {
  const f = twoSpaces()
  f.data.kbListError = { s2: new Error('Không đọc được kho của space này.') }
  at('/app/knowledge/k9', f)
  expect((await screen.findByRole('alert')).textContent).toContain('Không đọc được kho của space này.')
  expect(location.pathname).toBe('/app/knowledge/k9')
  delete f.data.kbListError
  await userEvent.click(screen.getByRole('button', { name: 'Thử lại' }))
  await waitFor(() => expect((screen.getByLabelText('Space') as HTMLSelectElement).value).toBe('s2'))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(location.pathname).toBe('/app/knowledge/k9')
})
