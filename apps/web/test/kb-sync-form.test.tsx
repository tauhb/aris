import { screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { useRoute } from '../src/lib/route.ts'
import { KnowledgePage } from '../src/pages/KnowledgePage.tsx'
import { type FakeData, fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const seed = (over: Partial<FakeData> = {}, forGuests = false) => fakeRpc({
  kbCollections: [{ id: 'k2', scope: 'space', spaceId: 's1', name: 'Quy định nội bộ', description: '', forGuests, showSourcesToGuests: false, orgScope: null, sources: 0, chunks: 0, processing: 0, errors: 0, required: false, pages: 0, bots: [], updatedAt: new Date(), canEdit: true, canArchive: true }],
  kbSources: { k2: [] },
  ...over,
})
function Routed() { const r = useRoute(); return r.name === 'app' && r.page?.kind === 'kb' ? <KnowledgePage collectionId={r.page.collectionId} sourceId={r.page.sourceId} /> : null }
const at = (f = seed()) => { history.replaceState(null, '', '/app/knowledge/k2'); return mountWith(f, <Routed />) }
const open = async () => {
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nguồn' }))
  await userEvent.click(screen.getByRole('tab', { name: 'Đồng bộ' }))
}
afterEach(() => { history.replaceState(null, '', '/'); vi.unstubAllGlobals() })

test('website: Kiểm rồi mới tạo được; tạo gọi đúng RPC', async () => {
  const f = at()
  await open()
  await userEvent.click(screen.getByRole('radio', { name: /Trang web/ }))
  await userEvent.type(screen.getByLabelText('Địa chỉ bắt đầu'), 'https://anphat.vn/ho-tro')
  const create = screen.getByRole('button', { name: 'Tạo và đồng bộ' })
  expect((create as HTMLButtonElement).disabled).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: 'Kiểm' }))
  expect(await screen.findByText(/Thấy 2 trang/)).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Kiểm lại' })).toBeTruthy()
  await userEvent.click(screen.getByRole('radio', { name: 'Mỗi tuần' }))
  expect((create as HTMLButtonElement).disabled).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: 'Kiểm' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Tạo và đồng bộ' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.syncs.create', expect.objectContaining({ collectionId: 'k2', kind: 'website', link: 'https://anphat.vn/ho-tro', schedule: { every: 'week', at: '07:00', weekday: 1 } })]))
  expect(await screen.findByText('Đã tạo, đang đồng bộ lần đầu.')).toBeTruthy()
})

test('Drive chưa nối hiện nút Nối Google Drive; công ty chưa có ứng dụng Google thì báo nhờ quản trị', async () => {
  const open1 = vi.fn(() => ({}))
  vi.stubGlobal('open', open1)
  at(seed({ kbDriveStatus: { googleReady: true, connectorId: 'cd1', connection: null } }))
  await open()
  await userEvent.click(screen.getByRole('button', { name: 'Nối Google Drive' }))
  expect(open1).toHaveBeenCalledWith('/api/connect/start?connector=cd1', 'aris-connect', expect.any(String))
})
test('công ty chưa có ứng dụng Google', async () => {
  at(seed({ kbDriveStatus: { googleReady: false, connectorId: null, connection: null } }))
  await open()
  expect(await screen.findByText(/Nhờ quản trị thêm ứng dụng Google/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Nối Google Drive' })).toBeNull()
})
test('Drive đã nối hiện tài khoản và ô link', async () => {
  at()
  await open()
  expect(await screen.findByText(/ha\.nguyen@anphat\.vn/)).toBeTruthy()
  expect(screen.getByLabelText('Link thư mục hoặc tệp trên Drive')).toBeTruthy()
  expect((screen.getByRole('checkbox', { name: 'Gồm thư mục con' }) as HTMLInputElement).checked).toBe(true)
})

test('GitHub: dán link tree tự điền nhánh và thư mục; Kiểm lỗi hiện câu lỗi', async () => {
  const f = at(seed({ kbSyncProbe: { ok: false, message: 'Không tìm thấy repo hoặc nhánh' } }))
  await open()
  await userEvent.click(screen.getByRole('radio', { name: /GitHub/ }))
  await userEvent.click(screen.getByLabelText('Link repo'))
  await userEvent.paste('https://github.com/an-phat/tai-lieu/tree/main/docs/ky-thuat')
  expect((screen.getByLabelText('Nhánh') as HTMLInputElement).value).toBe('main')
  expect((screen.getByLabelText('Thư mục (để trống là cả repo)') as HTMLInputElement).value).toBe('docs/ky-thuat')
  expect(screen.getByLabelText('Token (chỉ cần cho repo riêng)').getAttribute('type')).toBe('password')
  await userEvent.click(screen.getByRole('button', { name: 'Kiểm' }))
  expect(await screen.findByText('Không tìm thấy repo hoặc nhánh')).toBeTruthy()
  expect((screen.getByRole('button', { name: 'Tạo và đồng bộ' }) as HTMLButtonElement).disabled).toBe(true)
  expect(f.calls).toContainEqual(['kb.syncs.probe', expect.objectContaining({ kind: 'github', config: expect.objectContaining({ branch: 'main', path: 'docs/ky-thuat', exts: ['md', 'mdx', 'txt', 'pdf', 'docx'] }) })])
})

test('cảnh báo quyền luôn hiện; bộ dành cho khách có thêm cảnh báo khách', async () => {
  at()
  await open()
  expect(screen.getByText(/Mọi thành viên space và bot được gán bộ này đọc được nội dung đồng bộ/)).toBeTruthy()
  expect(screen.queryByText(/Khách hỏi bot cũng có thể nhận nội dung này/)).toBeNull()
})
test('bộ dành cho khách', async () => {
  at(seed({}, true))
  await open()
  expect(screen.getByText(/Khách hỏi bot cũng có thể nhận nội dung này/)).toBeTruthy()
})

test('lỗi Kiểm ném ra bị xoá khi đổi trường; gợi ý 6 giờ; tài khoản khác', async () => {
  const f = at()
  f.rpc.kb.syncs.probe = async () => { throw new Error('Máy chủ bận') }
  const open1 = vi.fn(() => ({}))
  vi.stubGlobal('open', open1)
  await open()
  await userEvent.click(await screen.findByRole('button', { name: 'Dùng tài khoản khác' }))
  expect(open1).toHaveBeenCalled()
  await userEvent.type(screen.getByLabelText('Link thư mục hoặc tệp trên Drive'), 'https://drive.google.com/drive/folders/x')
  await userEvent.click(screen.getByRole('button', { name: 'Kiểm' }))
  expect(await screen.findByText('Máy chủ bận')).toBeTruthy()
  await userEvent.click(screen.getByRole('radio', { name: 'Mỗi 6 giờ' }))
  expect(screen.queryByText('Máy chủ bận')).toBeNull()
  expect(screen.getByText('Chạy lúc 00:00, 06:00, 12:00, 18:00.')).toBeTruthy()
})
