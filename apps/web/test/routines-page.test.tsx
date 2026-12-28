import { cleanup, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { requestIntent } from '../src/lib/intent.ts'
import { useRoute } from '../src/lib/route.ts'
import { RoutinesPage } from '../src/pages/RoutinesPage.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { resetWidth, setWidth } from './media.ts'
import { mountWith } from './render-rpc.tsx'

const SPACE = [{ id: 's1', name: 'Cá nhân', isPersonal: true }]
const base = (over: Record<string, unknown> = {}) => ({
  id: 'r1', botId: 'b1', botName: 'Aris', botMascot: 'aris', spaceId: 's1', name: 'Báo cáo công nợ sáng thứ Hai', enabled: true,
  trigger: { kind: 'schedule', every: 'week', weekday: '1', at: '07:00' }, describe: 'Mỗi thứ Hai lúc 07:00', notify: 'always', timezone: 'Asia/Ho_Chi_Minh',
  nextRunAt: new Date(Date.now() + 86_400_000), failCount: 0, last: null, canEdit: true, createdByName: null,
  instruction: 'Tổng hợp công nợ quá hạn theo nhà cung cấp, gửi vào chat.', model: null, hasKey: false, ...over,
})
const ROUTINES = [
  base(),
  base({ id: 'r2', name: 'Email nhà cung cấp mới', describe: 'Khi có thay đổi', trigger: { kind: 'watch' }, nextRunAt: null, last: { status: 'failed', trigger: 'watch', at: new Date(), note: 'hết hạn mức' } }),
  base({ id: 'r3', name: 'Kiểm đơn COD chưa về', enabled: false, describe: 'Mỗi ngày lúc 17:00' }),
]
const t0 = Date.parse('2026-11-10T00:00:00Z')
const RUNS = Array.from({ length: 25 }, (_, i) => ({ id: `x${i}`, scheduledFor: new Date(t0 - i * 7 * 86_400_000), startedAt: new Date(t0 - i * 7 * 86_400_000), status: i === 3 ? 'failed' : 'done', trigger: i === 2 ? 'manual' : 'schedule', missedCount: 0, note: i === 3 ? 'model hết hạn mức' : null, messageId: `m${i}` }))

function Routed() { const r = useRoute(); return r.name === 'app' && r.page?.kind === 'routines' ? <RoutinesPage id={r.page.id} /> : null }
const at = (path: string, f = fakeRpc({ spaces: SPACE, routines: structuredClone(ROUTINES) as never, routineRuns: RUNS as never })) => { history.replaceState(null, '', path); return mountWith(f, <Routed />) }
afterEach(() => { resetWidth(); history.replaceState(null, '', '/') })
const col = () => screen.getByRole('region', { name: 'Danh sách lịch việc' })
const rowOf = (name: string) => within(col()).getByText(name).closest('a') as HTMLElement

test('cột: nhóm Đang bật / Đã tắt, linh vật, dòng phụ lịch + lần tới, chấm lỗi; /app/routines mở mục đầu', async () => {
  at('/app/routines')
  await waitFor(() => expect(location.pathname).toBe('/app/routines/r1'))
  expect([...col().querySelectorAll('.space-head')].map((e) => e.textContent)).toEqual(['Đang bật', 'Đã tắt'])
  expect([...col().querySelectorAll('.pg-row .name')].map((e) => e.textContent)).toEqual(['Báo cáo công nợ sáng thứ Hai', 'Email nhà cung cấp mới', 'Kiểm đơn COD chưa về'])
  const first = rowOf('Báo cáo công nợ sáng thứ Hai')
  expect(first.getAttribute('aria-current')).toBe('page')
  expect(first.querySelector('.mascot')).toBeTruthy()
  expect(first.querySelector('.sub')!.textContent).toMatch(/^Mỗi thứ Hai lúc 07:00 · lần tới /)
  expect(rowOf('Email nhà cung cấp mới').querySelector('.rt-dot.fail')).toBeTruthy()
  expect(rowOf('Báo cáo công nợ sáng thứ Hai').querySelector('.rt-dot')).toBeNull()
  expect(rowOf('Kiểm đơn COD chưa về').querySelector('.sub')!.textContent).toBe('Mỗi ngày lúc 17:00')
})

test('ô Tìm lịch việc… lọc tại chỗ không dấu; không khớp thì câu và Xoá tìm kiếm', async () => {
  at('/app/routines/r1')
  await within(col()).findByText('Kiểm đơn COD chưa về')
  await userEvent.type(screen.getByRole('searchbox', { name: 'Tìm lịch việc…' }), 'kiem don')
  expect([...col().querySelectorAll('.pg-row .name')].map((e) => e.textContent)).toEqual(['Kiểm đơn COD chưa về'])
  expect([...col().querySelectorAll('.space-head')].map((e) => e.textContent)).toEqual(['Đã tắt'])
  await userEvent.clear(screen.getByRole('searchbox', { name: 'Tìm lịch việc…' }))
  await userEvent.type(screen.getByRole('searchbox', { name: 'Tìm lịch việc…' }), 'xyz')
  expect(within(col()).getByText('Không có mục nào khớp')).toBeTruthy()
  await userEvent.click(within(col()).getByRole('button', { name: 'Xoá tìm kiếm' }))
  expect(col().querySelectorAll('.pg-row')).toHaveLength(3)
})

test('nội dung: thanh trên (linh vật, tên, Bot · Space, Đang bật, Chạy thử, Sửa); sẽ làm gì; lịch sử 20 dòng + Xem thêm; cột phải Lịch, 5 lần chạy tới, Báo kết quả, Model', async () => {
  const f = at('/app/routines/r1')
  expect(await screen.findByRole('heading', { level: 1, name: 'Báo cáo công nợ sáng thứ Hai' })).toBeTruthy()
  const top = document.querySelector('.pg-top') as HTMLElement
  expect(top.querySelector('.mascot')).toBeTruthy()
  expect(within(top).getByText('Aris · Cá nhân')).toBeTruthy()
  const sw = within(top).getByRole('switch', { name: 'Bật Báo cáo công nợ sáng thứ Hai' })
  expect(sw.closest('label')!.textContent).toContain('Đang bật')
  expect(await screen.findByText('Tổng hợp công nợ quá hạn theo nhà cung cấp, gửi vào chat.')).toBeTruthy()
  expect(screen.getByRole('heading', { name: 'Aris sẽ làm gì' })).toBeTruthy()
  const hist = screen.getByRole('region', { name: 'Lịch sử chạy' })
  expect([...hist.querySelectorAll('.rt-hhead > span')].map((s) => s.textContent)).toEqual(['Hẹn', 'Chạy', 'Nguồn', 'Kết quả', 'Xem'])
  const rows = () => hist.querySelectorAll('.rt-hrow:not(.rt-hhead)')
  await waitFor(() => expect(rows()).toHaveLength(20))
  expect(within(hist).getByText('Chạy thử')).toBeTruthy()
  expect(within(hist).getByText('Lỗi: model hết hạn mức')).toBeTruthy()
  expect(within(hist).getAllByRole('link', { name: 'Xem' })[0]!.getAttribute('href')).toBe('/app/b1#msg-m0')
  await userEvent.click(within(hist).getByRole('button', { name: 'Xem thêm' }))
  await waitFor(() => expect(rows()).toHaveLength(25))
  expect(within(hist).queryByRole('button', { name: 'Xem thêm' })).toBeNull()
  const last = f.calls.filter(([n]) => n === 'routines.runs').at(-1)![1] as { before: Date }
  expect(new Date(last.before).getTime()).toBe(t0 - 19 * 7 * 86_400_000)
  const side = document.querySelector('.rtp-side') as HTMLElement
  expect(within(side).getByText('Mỗi thứ Hai lúc 07:00')).toBeTruthy()
  expect(within(side).getByText('Giờ Việt Nam (GMT+7)')).toBeTruthy()
  expect(await within(side).findByText('5 lần chạy tới')).toBeTruthy()
  expect(side.querySelectorAll('.rt-next li')).toHaveLength(5)
  expect(within(side).getByText('Luôn đăng vào chat')).toBeTruthy()
  expect(await within(side).findByText('Như Aris (DeepSeek · mock-a)')).toBeTruthy()
  expect(within(side).queryByText('Tạo')).toBeNull()
})

test('công tắc gọi setEnabled; Chạy thử gọi runNow và báo; Sửa mở hộp sửa lịch việc có sẵn', async () => {
  const f = at('/app/routines/r1')
  await userEvent.click(await screen.findByRole('switch', { name: 'Bật Báo cáo công nợ sáng thứ Hai' }))
  await waitFor(() => expect(f.calls).toContainEqual(['routines.setEnabled', { id: 'r1', enabled: false }]))
  await userEvent.click(screen.getByRole('button', { name: 'Chạy thử' }))
  expect(await screen.findByText('Đã gửi cho Aris. Kết quả sẽ hiện trong chat.')).toBeTruthy()
  expect(f.calls).toContainEqual(['routines.runNow', { id: 'r1' }])
  await userEvent.click(screen.getByRole('button', { name: 'Sửa' }))
  expect(await screen.findByRole('dialog', { name: 'Báo cáo công nợ sáng thứ Hai' })).toBeTruthy()
})

test('không có quyền sửa: không công tắc, Chạy thử, Sửa; lịch việc do bot đặt có dòng Tạo', async () => {
  at('/app/routines/r3', fakeRpc({ spaces: SPACE, routines: [base({ id: 'r3', name: 'Kiểm đơn COD chưa về', enabled: false, canEdit: false, createdByName: 'Tín' })] as never }))
  expect(await screen.findByRole('heading', { level: 1, name: 'Kiểm đơn COD chưa về' })).toBeTruthy()
  expect(screen.queryByRole('switch')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Chạy thử' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Sửa' })).toBeNull()
  expect(screen.getByText('Do Tín đặt')).toBeTruthy()
})

test('chưa có lịch việc: câu hướng dẫn và nút Lịch việc mới; chọn bot thì mở hộp tạo có sẵn', async () => {
  at('/app/routines', fakeRpc({ spaces: SPACE, routines: [] }))
  expect(await screen.findByText('Chưa có lịch việc nào. Nhờ bot làm việc lặp lại, ví dụ mỗi sáng tóm tắt tin.')).toBeTruthy()
  await userEvent.click(await within(document.querySelector('.pg-empty') as HTMLElement).findByRole('button', { name: 'Lịch việc mới' }))
  const menu = screen.getByRole('menu', { name: 'Lịch việc mới' })
  expect(within(menu).getAllByRole('menuitem').map((b) => b.textContent)).toEqual(['Aris', 'Lan'])
  await userEvent.click(within(menu).getByRole('menuitem', { name: 'Aris' }))
  expect(await screen.findByRole('dialog', { name: 'Lịch việc mới' })).toBeTruthy()
  expect(location.pathname).toBe('/app/routines')
})

test('id sai hay không có quyền: về trang không id rồi mở mục đầu, không lộ gì', async () => {
  at('/app/routines/khong-co')
  await waitFor(() => expect(location.pathname).toBe('/app/routines/r1'))
  expect(screen.queryByText('khong-co')).toBeNull()
})

test('390: /app/routines là màn danh sách (tiêu đề Lịch việc, không có nội dung); chọn một dòng thì sang màn chi tiết có Quay lại danh sách', async () => {
  setWidth(390)
  at('/app/routines')
  expect(await screen.findByRole('heading', { level: 1, name: 'Lịch việc' })).toBeTruthy()
  await within(col()).findByText('Báo cáo công nợ sáng thứ Hai')
  expect(location.pathname).toBe('/app/routines')
  expect(document.querySelector('.pg-main')).toBeNull()
  await userEvent.click(rowOf('Báo cáo công nợ sáng thứ Hai'))
  expect(location.pathname).toBe('/app/routines/r1')
  expect(await screen.findByRole('button', { name: 'Quay lại danh sách' })).toBeTruthy()
  expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Báo cáo công nợ sáng thứ Hai'])
})

test('390: "Lịch việc mới" ở màn danh sách mở được hộp tạo', async () => {
  setWidth(390)
  at('/app/routines', fakeRpc({ spaces: SPACE, routines: structuredClone(ROUTINES) as never, bots: ONE_BOT as never }))
  await within(col()).findByText('Báo cáo công nợ sáng thứ Hai')
  await userEvent.click(screen.getByRole('button', { name: 'Lịch việc mới' }))
  expect(await screen.findByRole('dialog', { name: 'Lịch việc mới' })).toBeTruthy()
})

test('máy tính chưa có lịch việc: thanh trên có h1 Lịch việc, khối trống nằm trong vùng cuộn .pg-body (không rơi vào hàng thanh trên)', async () => {
  setWidth(1440)
  at('/app/routines', fakeRpc({ spaces: SPACE, routines: [] }))
  expect(await screen.findByText('Chưa có lịch việc nào. Nhờ bot làm việc lặp lại, ví dụ mỗi sáng tóm tắt tin.')).toBeTruthy()
  expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Lịch việc'])
  const main = document.querySelector('.pg-main') as HTMLElement
  expect(main.firstElementChild!.classList.contains('pg-top')).toBe(true)
  expect(document.querySelector('.pg-empty')!.parentElement!.classList.contains('pg-body')).toBe(true)
  expect(document.querySelector('.pg-empty')!.parentElement!.parentElement).toBe(main)
})

const twoSpaces = (failS2: boolean, failS1 = false) => {
  const f = fakeRpc({ spaces: [...SPACE, { id: 's2', name: 'Kế toán', isPersonal: false }], routines: structuredClone(ROUTINES) as never, routineRuns: RUNS as never })
  const orig = f.rpc.routines.list
  f.rpc.routines.list = (async (i: { spaceId: string }) => {
    if ((i.spaceId === 's2' && failS2) || (i.spaceId === 's1' && failS1)) throw new Error('Không có quyền')
    return orig(i as never)
  }) as typeof orig
  return f
}

test('một space lỗi không làm kẹt trang: vẫn hiện lịch việc của space đọc được, id sai vẫn về trang không id', async () => {
  at('/app/routines/khong-co', twoSpaces(true))
  await waitFor(() => expect(location.pathname).toBe('/app/routines/r1'))
  expect(col().querySelectorAll('.pg-row')).toHaveLength(3)
  expect(screen.queryByRole('alert')).toBeNull()
})

test('mọi space lỗi: hiện câu lỗi, không hiện câu chưa có lịch việc', async () => {
  setWidth(1440)
  at('/app/routines', twoSpaces(true, true))
  expect((await screen.findByRole('alert')).textContent).toBe('Không có quyền')
  expect(screen.queryByText('Chưa có lịch việc nào. Nhờ bot làm việc lặp lại, ví dụ mỗi sáng tóm tắt tin.')).toBeNull()
  expect(screen.getByRole('heading', { level: 1, name: 'Lịch việc' })).toBeTruthy()
})

test('menu Lịch việc mới (nhiều bot): mở thì focus mục đầu, mũi tên đi giữa các mục, Esc đóng và trả focus về nút', async () => {
  at('/app/routines/r1')
  await within(col()).findByText('Kiểm đơn COD chưa về')
  const btn = within(col()).getByRole('button', { name: 'Lịch việc mới' })
  await userEvent.click(btn)
  const menu = screen.getByRole('menu', { name: 'Lịch việc mới' })
  const items = within(menu).getAllByRole('menuitem')
  await waitFor(() => expect(document.activeElement).toBe(items[0]))
  await userEvent.keyboard('{ArrowDown}')
  expect(document.activeElement).toBe(items[1])
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(btn)
})

const ONE_BOT = [{ id: 'b1', spaceId: 's1', name: 'Aris', mascot: 'aris', modelUsable: true, description: '', instructions: '', modelProvider: 'c1', modelId: 'mock-a', thinking: null, engine: 'dsh' as const, agent: null, agentComputerId: null, agentModel: null, needsReview: null, pinned: false, unread: 0, notify: 'all', waiting: null, lastRun: null, last: null, fleetEnabled: false, sectionId: null, parent: null, linked: false, approvalMode: 'ask', canManage: true }]

test('ý định Lịch việc mới: một bot quản lý được thì mở thẳng hộp tạo; nhiều bot thì mở menu chọn bot', async () => {
  requestIntent({ kind: 'new-routine' })
  at('/app/routines', fakeRpc({ spaces: SPACE, routines: structuredClone(ROUTINES) as never, bots: ONE_BOT as never }))
  expect(await screen.findByRole('dialog', { name: 'Lịch việc mới' })).toBeTruthy()
  expect(screen.queryByRole('menu')).toBeNull()
  cleanup()
  requestIntent({ kind: 'new-routine' })
  at('/app/routines/r1')
  const menu = await screen.findByRole('menu', { name: 'Lịch việc mới' })
  const items = within(menu).getAllByRole('menuitem')
  await waitFor(() => expect(document.activeElement).toBe(items[0]))
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('ý định kèm draft từ tin: hộp tạo mở với tên, chỉ dẫn điền sẵn, Lưu khoá tới khi chọn kiểu chạy', async () => {
  requestIntent({ kind: 'new-routine', draft: { botId: 'b1', name: 'Tổng hợp công nợ', instruction: 'Tổng hợp công nợ quá hạn' } })
  at('/app/routines', fakeRpc({ spaces: SPACE, routines: structuredClone(ROUTINES) as never, bots: ONE_BOT as never }))
  const dlg = await screen.findByRole('dialog', { name: 'Tổng hợp công nợ' })
  expect((within(dlg).getByLabelText('Tên') as HTMLInputElement).value).toBe('Tổng hợp công nợ')
  expect((within(dlg).getByLabelText('Aris sẽ làm gì') as HTMLTextAreaElement).value).toBe('Tổng hợp công nợ quá hạn')
  expect((within(dlg).getByRole('button', { name: 'Lưu' }) as HTMLButtonElement).disabled).toBe(true)
})

test('không có ý định thì không mở gì; ý định chỉ chạy một lần', async () => {
  at('/app/routines/r1')
  await within(col()).findByText('Kiểm đơn COD chưa về')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('menu')).toBeNull()
  cleanup()
  requestIntent({ kind: 'new-routine' })
  at('/app/routines/r1')
  await screen.findByRole('menu', { name: 'Lịch việc mới' })
  cleanup()
  at('/app/routines/r1')
  await within(col()).findByText('Kiểm đơn COD chưa về')
  expect(screen.queryByRole('menu')).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('ý định Lịch việc mới ở trang trống (nhiều bot): chỉ mở một menu; đóng rồi không tự bật lại', async () => {
  requestIntent({ kind: 'new-routine' })
  at('/app/routines', fakeRpc({ spaces: SPACE, routines: [] as never }))
  await screen.findByRole('menu', { name: 'Lịch việc mới' })
  expect(screen.getAllByRole('menu')).toHaveLength(1)
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  await new Promise((r) => setTimeout(r, 50))
  expect(screen.queryByRole('menu')).toBeNull()
})
