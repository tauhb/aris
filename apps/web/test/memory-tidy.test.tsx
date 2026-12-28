import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { useRoute } from '../src/lib/route.ts'
import { MemoryPage } from '../src/pages/MemoryPage.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const me = { kind: 'user' as const, id: 'u1', name: 'Minh Anh', mascot: null, me: true }
const review = { kind: 'review' as const, id: 'b1', name: 'Tự nhớ', mascot: null, me: false }
const day = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const dm = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}`
const seed = () => fakeRpc({
  memory: { 'bot:b1': { revision: 5, spaceId: 's1', spaceName: 'Cá nhân', canEdit: true, canAdd: true, last: null,
    items: [
      { id: 'km11', text: 'Khuyến mãi 11/11 giảm 20%', by: me, at: new Date(2026, 10, 5), canEdit: true, exp: day(2) },
      { id: 'zalo', text: 'Chủ shop thích nhận báo cáo qua Zalo', by: review, at: new Date(2026, 10, 1), canEdit: true, exp: day(30) },
      { id: 'cu00', text: 'Giờ mở cửa: 8h sáng', by: me, at: new Date(2026, 9, 2), canEdit: true },
      { id: 'moi0', text: 'Giờ mở cửa: 9h sáng (thay cho 8h)', by: me, at: new Date(2026, 10, 20), canEdit: true },
    ],
    forgotten: [{ id: 'q7k2', topic: 'cà phê sữa đá', by: me, at: new Date(2026, 10, 21), canEdit: true }] } },
  memorySuggestions: { 'bot:b1': [{ id: 'sg1', reason: 'Giờ mở cửa mới thay cho 8h', issue: 'conflict',
    keep: { id: 'moi0', text: 'Giờ mở cửa: 9h sáng (thay cho 8h)', by: me, at: new Date(2026, 10, 20) },
    drop: [{ id: 'cu00', text: 'Giờ mở cửa: 8h sáng', by: me, at: new Date(2026, 9, 2) }] }] },
  memoryChanges: { 'bot:b1': [
    { batchId: 'sw1', at: new Date(Date.now() - 3_600_000), source: 'sweep', by: null, undone: false, ops: [{ kind: 'remove', itemId: 'tr01', before: { text: 'Thích báo cáo ngắn' }, after: null, reason: 'Trùng ý', issue: 'duplicate' }] },
    { batchId: 'ex1', at: new Date(Date.now() - 3_700_000), source: 'expire', by: null, undone: false, ops: [
      { kind: 'remove', itemId: 'a1', before: { text: 'Sale 10/10', exp: '2026-10-10' }, after: null },
      { kind: 'remove', itemId: 'a2', before: { text: 'Sự kiện 20/10', exp: '2026-10-20' }, after: null }] },
  ] },
})
function Routed() { const r = useRoute(); return r.name === 'app' && r.page?.kind === 'memory' ? <MemoryPage scope={r.page.scope} id={r.page.id} /> : null }
const at = (f = seed()) => { history.replaceState(null, '', '/app/memory/bot/b1'); return mountWith(f, <Routed />) }
afterEach(() => { history.replaceState(null, '', '/') })

test('nhãn hạn "hết DD/MM": sắp hết trong 3 ngày có lớp is-soon; Ai ghi "Aris tự nhớ"', async () => {
  at()
  await screen.findByRole('heading', { level: 1, name: 'Ghi chú của Aris' })
  const soon = screen.getByText(`hết ${dm(day(2))}`)
  expect(soon.className).toContain('is-soon')
  expect(screen.getByText(`hết ${dm(day(30))}`).className).not.toContain('is-soon')
  expect(within(screen.getByText('Chủ shop thích nhận báo cáo qua Zalo').closest('tr') as HTMLElement).getByText(/^Aris tự nhớ/)).toBeTruthy()
})

test('dòng "Đêm qua đã dọn 3 mục · 2 hết hạn, 1 trùng"; Hoàn tác gọi undoBatch cho cả hai lô, lô mới trước', async () => {
  const f = at()
  expect(await screen.findByText('Đêm qua đã dọn 3 mục · 2 hết hạn, 1 trùng')).toBeTruthy()
  await userEvent.click(within(screen.getByText('Đêm qua đã dọn 3 mục · 2 hết hạn, 1 trùng').closest('.mem-swept') as HTMLElement).getByRole('button', { name: 'Hoàn tác' }))
  await waitFor(() => expect(f.calls.filter(([k]) => k === 'memory.undoBatch').map(([, a]) => (a as { batchId: string }).batchId)).toEqual(['sw1', 'ex1']))
})

test('Cần xem: tiêu đề và số, dòng phụ, hai thẻ, lý do; Xoá mục cũ gọi resolveSuggestion drop; cột trái "1 cần xem"', async () => {
  const f = at()
  const box = (await screen.findByRole('heading', { name: 'Cần xem' })).closest('section') as HTMLElement
  expect(within(box).getByText('1')).toBeTruthy()
  expect(within(box).getByText('Aris không tự xoá ghi chú bạn dặn')).toBeTruthy()
  expect(within(box).getByText('Hai ghi chú có vẻ mâu thuẫn')).toBeTruthy()
  expect(within(box).getByText('Mục cũ')).toBeTruthy()
  expect(within(box).getByText('Mục mới')).toBeTruthy()
  expect(within(box).getByText('Giờ mở cửa: 8h sáng').closest('s')).toBeTruthy()
  expect(within(box).getByText('Bạn · 20/11')).toBeTruthy()
  expect(within(box).getByText('Lý do: Giờ mở cửa mới thay cho 8h')).toBeTruthy()
  expect(screen.getByText('1 cần xem')).toBeTruthy()
  await userEvent.click(within(box).getByRole('button', { name: 'Xoá mục cũ' }))
  await waitFor(() => expect(f.calls).toContainEqual(['memory.resolveSuggestion', expect.objectContaining({ id: 'sg1', action: 'drop' })]))
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'Cần xem' })).toBeNull())
})

test('Đã quên: câu giải thích, dòng "Bạn bảo quên · 21/11", Gỡ gọi unforget', async () => {
  const f = at()
  const box = (await screen.findByRole('heading', { name: 'Đã quên' })).closest('section') as HTMLElement
  expect(within(box).getByText('Aris không tự học lại các chủ đề này. Bạn dặn nhớ lại thì dòng tự gỡ.')).toBeTruthy()
  expect(within(box).getByText('cà phê sữa đá')).toBeTruthy()
  expect(within(box).getByText('Bạn bảo quên · 21/11')).toBeTruthy()
  await userEvent.click(within(box).getByRole('button', { name: 'Gỡ cà phê sữa đá' }))
  await waitFor(() => expect(f.calls).toContainEqual(['memory.unforget', expect.objectContaining({ id: 'q7k2' })]))
})

test('sửa mục: "Hết hạn sau ngày", câu phụ, Lưu gửi exp; Bỏ hạn gửi exp null', async () => {
  const f = at()
  await screen.findByRole('heading', { level: 1, name: 'Ghi chú của Aris' })
  const row = screen.getByText('Giờ mở cửa: 9h sáng (thay cho 8h)', { selector: 'td .mem-text' }).closest('tr') as HTMLElement
  await userEvent.click(within(row).getByRole('button', { name: 'Sửa' }))
  expect(screen.getByText('Để trống thì giữ mãi. Sau ngày này, đêm dọn sẽ xoá mục (có trong Nhật ký, hoàn tác được).')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Hết hạn sau ngày'), { target: { value: day(10) } })
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls.some(([k, a]) => k === 'memory.update' && (a as { items: Array<{ id?: string; exp?: string | null }> }).items.some((i) => i.id === 'moi0' && i.exp === day(10)))).toBe(true))
  const row2 = screen.getByText('Khuyến mãi 11/11 giảm 20%', { selector: 'td .mem-text' }).closest('tr') as HTMLElement
  await userEvent.click(within(row2).getByRole('button', { name: 'Sửa' }))
  await userEvent.click(screen.getByRole('button', { name: 'Bỏ hạn' }))
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls.some(([k, a]) => k === 'memory.update' && (a as { items: Array<{ id?: string; exp?: string | null }> }).items.some((i) => i.id === 'km11' && i.exp === null))).toBe(true))
})

const lan = { kind: 'user' as const, id: 'u3', name: 'Chị Lan', mascot: null, me: false }
const memberSeed = () => fakeRpc({
  memory: { 'shared:s1': { revision: 7, spaceId: 's1', spaceName: 'Cá nhân', canEdit: false, canAdd: true, last: null,
    items: [
      { id: 'cu00', text: 'Giờ mở cửa: 8h sáng', by: lan, at: new Date(2026, 9, 2), canEdit: false },
      { id: 'moi0', text: 'Giờ mở cửa: 9h sáng', by: lan, at: new Date(2026, 10, 20), canEdit: false },
      { id: 'my01', text: 'Tôi nghỉ thứ bảy', by: me, at: new Date(2026, 10, 20), canEdit: true },
      { id: 'my02', text: 'Tôi nghỉ thứ bảy hằng tuần', by: me, at: new Date(2026, 10, 21), canEdit: true },
    ],
    forgotten: [{ id: 'qlan', topic: 'lương thưởng', by: lan, at: new Date(2026, 10, 21), canEdit: false }] } },
  memorySuggestions: { 'shared:s1': [
    { id: 'sgA', reason: 'Giờ mới', issue: 'conflict', keep: { id: 'moi0', text: 'Giờ mở cửa: 9h sáng', by: lan, at: new Date(2026, 10, 20) }, drop: [{ id: 'cu00', text: 'Giờ mở cửa: 8h sáng', by: lan, at: new Date(2026, 9, 2) }] },
    { id: 'sgB', reason: 'Trùng', issue: 'duplicate', keep: { id: 'my02', text: 'Tôi nghỉ thứ bảy hằng tuần', by: me, at: new Date(2026, 10, 21) }, drop: [{ id: 'my01', text: 'Tôi nghỉ thứ bảy', by: me, at: new Date(2026, 10, 20) }] },
  ] },
  memoryChanges: { 'shared:s1': [
    { batchId: 'sw9', at: new Date(Date.now() - 3_600_000), source: 'sweep', by: null, undone: false, ops: [{ kind: 'remove', itemId: 'tr01', before: { text: 'Thích báo cáo ngắn' }, after: null, reason: 'Trùng ý', issue: 'duplicate' }] },
  ] },
})

test('F6: thành viên thường ở sổ chung không thấy Hoàn tác (dòng dọn đêm và từng lô), không thấy Gỡ dòng người khác; Cần xem chỉ có nút ở đề xuất mình xoá được', async () => {
  history.replaceState(null, '', '/app/memory/space/s1')
  mountWith(memberSeed(), <Routed />)
  const line = (await screen.findByText('Đêm qua đã dọn 1 mục · 1 trùng')).closest('.mem-swept') as HTMLElement
  expect(within(line).queryByRole('button', { name: 'Hoàn tác' })).toBeNull()
  const box = screen.getByRole('heading', { name: 'Cần xem' }).closest('section') as HTMLElement
  const items = [...box.querySelectorAll('.mem-need-item')] as HTMLElement[]
  expect(within(items[0]!).queryByRole('button', { name: 'Xoá mục cũ' })).toBeNull()
  expect(within(items[0]!).queryByRole('button', { name: 'Giữ cả hai' })).toBeNull()
  expect(within(items[1]!).getByRole('button', { name: 'Xoá mục cũ' })).toBeTruthy()
  expect(within(items[1]!).getByRole('button', { name: 'Giữ cả hai' })).toBeTruthy()
  const forgot = screen.getByRole('heading', { name: 'Đã quên' }).closest('section') as HTMLElement
  expect(within(forgot).queryByRole('button', { name: 'Gỡ lương thưởng' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Nhật ký' }))
  const dlg = screen.getByRole('dialog')
  expect(await within(dlg).findByText('Bỏ 1 mục trùng')).toBeTruthy()
  expect(within(dlg).queryByRole('button', { name: /^Hoàn tác/ })).toBeNull()
})

test('F6: Xoá mục cũ hay Gỡ bị từ chối thì hiện chữ lỗi, không im lặng', async () => {
  const f = at()
  f.rpc.memory.resolveSuggestion = async () => { throw new Error('Chỉ owner/admin space sửa hoặc xoá được mục của người khác') }
  f.rpc.memory.unforget = async () => { throw new Error('Chỉ owner/admin space hoặc người bảo quên gỡ được dòng này') }
  const box = (await screen.findByRole('heading', { name: 'Cần xem' })).closest('section') as HTMLElement
  await userEvent.click(within(box).getByRole('button', { name: 'Xoá mục cũ' }))
  expect((await screen.findByText('Chỉ owner/admin space sửa hoặc xoá được mục của người khác')).getAttribute('role')).toBe('alert')
  await userEvent.click(screen.getByRole('button', { name: 'Gỡ cà phê sữa đá' }))
  expect((await screen.findByText('Chỉ owner/admin space hoặc người bảo quên gỡ được dòng này')).getAttribute('role')).toBe('alert')
})

test('F8: sổ chỉ còn dòng "Đã quên" vẫn tải được MEMORY.md', async () => {
  at(fakeRpc({ memory: { 'bot:b1': { revision: 2, spaceId: 's1', spaceName: 'Cá nhân', canEdit: true, canAdd: true, last: null, items: [], forgotten: [{ id: 'q7k2', topic: 'cà phê sữa đá', by: me, at: new Date(2026, 10, 21), canEdit: true }] } } }))
  await screen.findByRole('heading', { level: 1, name: 'Ghi chú của Aris' })
  expect(screen.getByRole('button', { name: /Tải MEMORY.md/ })).toHaveProperty('disabled', false)
})
