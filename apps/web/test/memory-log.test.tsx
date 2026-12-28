import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { useRoute } from '../src/lib/route.ts'
import { MemoryPage } from '../src/pages/MemoryPage.tsx'
import { batchTitle } from '../src/shell/MemoryLog.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const me = { kind: 'user' as const, id: 'u1', name: 'Minh Anh', mascot: null, me: true }
const review = { kind: 'review' as const, id: 'b1', name: 'Tự nhớ', mascot: null, me: false }
const ago = (h: number) => new Date(Date.now() - h * 3_600_000)
const batches = () => [
  { batchId: 'sw1', at: ago(30), source: 'sweep' as const, by: null, undone: false, ops: [{ kind: 'remove' as const, itemId: 'tr01', before: { text: 'Thích báo cáo ngắn' }, after: null, reason: 'Trùng ý', issue: 'duplicate' as const }] },
  { batchId: 'ex1', at: ago(31), source: 'expire' as const, by: null, undone: true, ops: [
    { kind: 'remove' as const, itemId: 'a1', before: { text: 'Sale 10/10' }, after: null }, { kind: 'remove' as const, itemId: 'a2', before: { text: 'Sự kiện 20/10' }, after: null }] },
  { batchId: 'fg1', at: ago(40), source: 'forget' as const, by: { kind: 'bot' as const, id: 'b1', name: 'Aris', mascot: 'aris', me: false }, undone: false, ops: [
    { kind: 'remove' as const, itemId: 'm1', before: { text: 'Chủ shop thích cà phê sữa đá' }, after: null }, { kind: 'forget_add' as const, itemId: 'q1', before: null, after: { text: 'cà phê sữa đá' } }] },
  { batchId: 'rv1', at: ago(50), source: 'review' as const, by: review, undone: false, ops: [{ kind: 'add' as const, itemId: 'z1', before: null, after: { text: 'Thích họp sáng' } }] },
  { batchId: 'us1', at: ago(60), source: 'user' as const, by: me, undone: false, ops: [{ kind: 'edit' as const, itemId: 'g1', before: { text: 'Giờ mở cửa 8h' }, after: { text: 'Giờ mở cửa 9h' } }] },
]
const seed = (over = {}) => fakeRpc({
  memory: { 'bot:b1': { revision: 9, spaceId: 's1', spaceName: 'Cá nhân', canEdit: true, canAdd: true, last: null, items: [], forgotten: [] } },
  memoryChanges: { 'bot:b1': batches() }, ...over,
})
function Routed() { const r = useRoute(); return r.name === 'app' && r.page?.kind === 'memory' ? <MemoryPage scope={r.page.scope} id={r.page.id} /> : null }
const at = (f = seed()) => { history.replaceState(null, '', '/app/memory/bot/b1'); return mountWith(f, <Routed />) }
afterEach(() => { history.replaceState(null, '', '/') })

test('batchTitle theo bản vẽ', () => {
  const [sw, ex, fg, rv, us] = batches()
  expect(batchTitle(sw!)).toBe('Bỏ 1 mục trùng')
  expect(batchTitle(ex!)).toBe('Xoá 2 mục hết hạn')
  expect(batchTitle(fg!)).toBe('Quên “cà phê sữa đá”')
  expect(batchTitle(rv!)).toBe('Thêm 1 mục')
  expect(batchTitle(us!)).toBe('Sửa 1 mục')
})

test('nút Nhật ký mở ngăn: tiêu đề, câu giải thích, nhãn nguồn, dấu thao tác, Đã hoàn tác; Esc đóng', async () => {
  at()
  await screen.findByRole('heading', { level: 1, name: 'Ghi chú của Aris' })
  expect(screen.queryByRole('button', { name: 'Lịch sử' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Nhật ký' }))
  const dlg = screen.getByRole('dialog', { name: 'Nhật ký · Ghi chú của Aris' })
  expect(within(dlg).getByText('Mỗi lần ghi là một dòng. Hoàn tác chỉ đảo đúng lần đó, không làm mất các sửa sau. Giữ 90 ngày.')).toBeTruthy()
  expect(await within(dlg).findByText('Dọn đêm')).toBeTruthy()
  for (const t of ['Hết hạn', 'Lệnh quên', 'Aris tự nhớ', 'Bạn sửa', 'Bỏ 1 mục trùng', 'Xoá 2 mục hết hạn', 'Quên “cà phê sữa đá”', 'Đã hoàn tác']) expect(within(dlg).getByText(t)).toBeTruthy()
  const minus = within(dlg).getByText('Thích báo cáo ngắn')
  expect(minus.closest('s')).toBeTruthy()
  expect(minus.closest('li')!.querySelector('.mem-op-sign')!.textContent).toBe('−')
  expect(within(dlg).getByText('cà phê sữa đá', { selector: 'li span' }).closest('li')!.querySelector('.mem-op-sign')!.textContent).toBe('⊘')
  expect(within(dlg).getByText('Thích họp sáng').closest('li')!.querySelector('.mem-op-sign')!.textContent).toBe('+')
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('Hoàn tác một lô gọi undoBatch đúng lô; có thao tác bỏ qua thì báo số mục; mục gập 20 bản cũ mở Revisions', async () => {
  const f = at(seed({ undoSkipped: 2 }))
  await screen.findByRole('heading', { level: 1, name: 'Ghi chú của Aris' })
  await userEvent.click(screen.getByRole('button', { name: 'Nhật ký' }))
  const dlg = screen.getByRole('dialog', { name: 'Nhật ký · Ghi chú của Aris' })
  const row = (await within(dlg).findByText('Bỏ 1 mục trùng')).closest('.mem-batch') as HTMLElement
  await userEvent.click(within(row).getByRole('button', { name: 'Hoàn tác: Bỏ 1 mục trùng' }))
  await waitFor(() => expect(f.calls).toContainEqual(['memory.undoBatch', expect.objectContaining({ batchId: 'sw1' })]))
  expect(await screen.findByText('2 mục đã đổi sau đó, không hoàn tác')).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('button', { name: '20 bản cũ của sổ (khôi phục cả sổ)' }))
  expect(await within(dlg).findByText('Chưa có bản nào.')).toBeTruthy()
})

test('Hoàn tác lỗi (FORBIDDEN) hiện chữ lỗi trong ngăn', async () => {
  const f = at()
  const orig = f.rpc.memory.undoBatch
  f.rpc.memory.undoBatch = async () => { throw new Error('Chỉ chủ sở hữu hoặc quản trị space hoàn tác được.') }
  await screen.findByRole('heading', { level: 1, name: 'Ghi chú của Aris' })
  await userEvent.click(screen.getByRole('button', { name: 'Nhật ký' }))
  const dlg = screen.getByRole('dialog')
  await userEvent.click(await within(dlg).findByRole('button', { name: 'Hoàn tác: Bỏ 1 mục trùng' }))
  expect((await within(dlg).findByRole('alert')).textContent).toBe('Chỉ chủ sở hữu hoặc quản trị space hoàn tác được.')
  f.rpc.memory.undoBatch = orig
})
