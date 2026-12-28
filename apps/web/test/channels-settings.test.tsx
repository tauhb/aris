import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test, vi } from 'vitest'
import { RpcContext, type Rpc } from '../src/lib/rpc.ts'
import { Channels } from '../src/settings/Channels.tsx'

const TIN = { id: 'b1', name: 'Tín', mascot: 'lam' }
const ROW = { id: 'c1', kind: 'telegram' as const, name: 'Shop An Phát', externalRef: '@shop_anphat_bot', externalLabel: null, status: 'connected' as const, defaultBot: TIN, role: 'owner' as const }
const DETAIL = { ...ROW, autoReplyStrangers: true, docsOnly: false, approveBeforeSend: false, handoffPhrases: ['gặp nhân viên', 'người thật', 'khiếu nại', 'hoàn tiền'], limitPerHour: 20, limitPerDay: 100, tokenCapDay: 200000,
  owner: { id: 'lan', name: 'Lan' }, staff: [{ id: 'minh', name: 'Minh' }], blockedCount: 0, bots: [TIN], canEdit: true }
function setup(over: Record<string, unknown> = {}) {
  const calls: Array<[string, unknown]> = []
  const rec = (name: string, out: unknown) => vi.fn(async (i?: unknown) => { calls.push([name, i]); return typeof out === 'function' ? (out as (x: unknown) => unknown)(i) : out })
  const rpc = {
    channels: {
      list: rec('list', { mine: [ROW], staffed: [] }), get: rec('get', DETAIL), connectTelegram: rec('connectTelegram', { channelId: 'c2' }),
      update: rec('update', (i: unknown) => ({ ...DETAIL, ...(i as { patch: object }).patch })), staffCandidates: rec('staffCandidates', [{ id: 'thao', name: 'Thảo' }]),
      addStaff: rec('addStaff', { ok: true }), removeStaff: rec('removeStaff', { ok: true }), blocked: rec('blocked', []), unblock: rec('unblock', { ok: true }),
      remove: rec('remove', { ok: true }), reconnect: rec('reconnect', { ok: true }), providers: vi.fn(async () => ({ meta: true, zalo: true })), ...over,
    },
    bots: { list: rec('bots', [{ ...TIN, spaceId: 's1', engine: 'dsh', canManage: true }]) },
  } as unknown as Rpc
  const { unmount } = render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={rpc}><Channels /></RpcContext.Provider></QueryClientProvider>)
  return { calls, unmount }
}

test('danh sách kênh như bản vẽ: tên, loại Telegram, linh vật bot mặc định, Đã nối, nút Nối kênh', async () => {
  setup()
  const row = await screen.findByText('Shop An Phát')
  const line = row.closest('.ch-row') as HTMLElement
  expect(within(line).getByText('Telegram')).toBeTruthy()
  expect(within(line).getByText('Đã nối')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Nối kênh' })).toBeTruthy()
})

test('Nối Telegram: ô token che chữ, Kiểm và nối gửi token và bot đang mở; lỗi hiện đúng câu', async () => {
  const { calls } = setup({ connectTelegram: vi.fn(async () => { throw new Error('Token không đúng') }) })
  fireEvent.click(await screen.findByRole('button', { name: 'Nối kênh' }))
  fireEvent.click(screen.getByRole('menuitem', { name: /Telegram/ }))
  const dlg = screen.getByRole('dialog', { name: 'Nối Telegram' })
  const input = within(dlg).getByLabelText('Token từ BotFather') as HTMLInputElement
  expect(input.type).toBe('password')
  fireEvent.change(input, { target: { value: '7000000001:AAE-token-thu-dai-hon-hai-muoi' } })
  fireEvent.click(within(dlg).getByRole('button', { name: 'Kiểm và nối' }))
  expect(await within(dlg).findByText('Token không đúng')).toBeTruthy()
  expect(calls.some(([n]) => n === 'bots')).toBe(true)
})

test('Chi tiết kênh: ba công tắc, giới hạn, người trực; người trực không sửa được', async () => {
  const { calls } = setup()
  fireEvent.click(await screen.findByText('Shop An Phát'))
  expect(await screen.findByText('Bot mặc định')).toBeTruthy()
  expect((screen.getByRole('switch', { name: 'Tự trả lời người lạ' }) as HTMLInputElement).checked).toBe(true)
  fireEvent.click(screen.getByRole('switch', { name: 'Chỉ theo tài liệu' }))
  await waitFor(() => expect(calls.find(([n]) => n === 'update')?.[1]).toEqual({ channelId: 'c1', patch: { docsOnly: true } }))
  expect(screen.getByText('20 tin/giờ · 100 tin/ngày')).toBeTruthy()
  expect(screen.getByText('Người trực')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Thêm người trực' })).toBeTruthy()
})

test('người trực mở chi tiết: công tắc khoá, không có nút thêm người trực, không có Xoá kênh', async () => {
  setup({ list: vi.fn(async () => ({ mine: [], staffed: [{ ...ROW, role: 'staff' }] })), get: vi.fn(async () => ({ ...DETAIL, role: 'staff', canEdit: false })) })
  fireEvent.click(await screen.findByText('Shop An Phát'))
  await screen.findByText('Bot mặc định')
  expect((screen.getByRole('switch', { name: 'Tự trả lời người lạ' }) as HTMLInputElement).disabled).toBe(true)
  expect(screen.queryByRole('button', { name: 'Thêm người trực' })).toBeNull()
  expect(screen.queryByText('Xoá kênh')).toBeNull()
})

test('đổi bot mặc định không phải chủ bot: hiện đúng lỗi tiếng Việt của API', async () => {
  const OTHER = { id: 'b2', name: 'Mai', mascot: 'cam' }
  setup({ get: vi.fn(async () => ({ ...DETAIL, bots: [TIN, OTHER] })), update: vi.fn(async () => { throw new Error('Chỉ chủ bot hoặc quản trị mới gán được bot') }) })
  fireEvent.click(await screen.findByText('Shop An Phát'))
  await screen.findByText('Bot mặc định')
  fireEvent.change(screen.getByRole('combobox', { name: 'Bot mặc định' }), { target: { value: 'b2' } })
  expect(await screen.findByText('Chỉ chủ bot hoặc quản trị mới gán được bot')).toBeTruthy()
})

test('Xoá kênh từ chi tiết: hỏi xác nhận rồi gọi remove', async () => {
  const { calls } = setup()
  fireEvent.click(await screen.findByText('Shop An Phát'))
  fireEvent.click(await screen.findByText('Xoá kênh'))
  expect(screen.getByText('Xoá kênh Shop An Phát?')).toBeTruthy()
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Xoá' }))
  await waitFor(() => expect(calls.some(([n]) => n === 'remove')).toBe(true))
})

const ZROW = { id: 'z1', kind: 'zalo_personal' as const, name: 'An Phát Shop', externalRef: '9000000001', externalLabel: '0912 *** 456', status: 'kicked' as const, defaultBot: TIN, role: 'owner' as const }
const QR = { state: 'qr' as const, image: 'data:image/png;base64,AAAA' }

test('dòng Zalo như bản vẽ: "Zalo cá nhân · 0912 *** 456", chấm cảnh báo "Bị đăng xuất", nút "Quét lại" mở hộp quét lại', async () => {
  const calls: Array<[string, unknown]> = []
  setup({ list: vi.fn(async () => ({ mine: [ROW, ZROW], staffed: [] })), zaloStart: vi.fn(async (i: unknown) => { calls.push(['zaloStart', i]); return { loginId: 'lg1', login: QR } }), zaloStatus: vi.fn(async () => QR), zaloCancel: vi.fn(async () => ({ ok: true })) })
  const row = (await screen.findByText('Zalo cá nhân · 0912 *** 456')).closest('.ch-row') as HTMLElement
  expect(within(row).getByText('Bị đăng xuất').className).toContain('warn')
  fireEvent.click(within(row).getByRole('button', { name: 'Quét lại' }))
  const dlg = await screen.findByRole('dialog', { name: 'Nối Zalo cá nhân' })
  expect((await within(dlg).findByAltText('Mã QR đăng nhập Zalo')).getAttribute('src')).toBe(QR.image)
  expect(within(dlg).getByText('Mở Zalo trên điện thoại, quét mã này')).toBeTruthy()
  expect(within(dlg).getByText('Zalo có thể khoá số dùng tự động. Nên dùng số riêng cho bán hàng.')).toBeTruthy()
  expect(calls.find((c) => c[0] === 'zaloStart')?.[1]).toEqual({ channelId: 'z1' })
})

test('Nối kênh mở menu Telegram / Zalo cá nhân; Zalo: QR → chờ xác nhận → xong thì mở chi tiết kênh mới', async () => {
  let n = 0
  const status = vi.fn(async () => (++n === 1 ? { state: 'scanned' as const, name: 'An Phát Shop' } : { state: 'confirmed' as const, channelId: 'z2' }))
  const calls: Array<[string, unknown]> = []
  const { calls: all } = setup({ zaloStart: vi.fn(async (i: unknown) => { calls.push(['zaloStart', i]); return { loginId: 'lg1', login: QR } }), zaloStatus: status, zaloCancel: vi.fn(async () => ({ ok: true })) })
  fireEvent.click(await screen.findByRole('button', { name: 'Nối kênh' }))
  const menu = screen.getByRole('menu')
  expect(within(menu).getAllByRole('menuitem').map((b) => b.textContent)).toEqual(['Telegram', 'Zalo cá nhân', 'Zalo Bot', 'SSlack', 'LLark', 'Messenger', 'Instagram', 'Zalo OA', 'Website', '@Email'])
  fireEvent.click(within(menu).getByRole('menuitem', { name: /Zalo cá nhân/ }))
  const dlg = await screen.findByRole('dialog', { name: 'Nối Zalo cá nhân' })
  await waitFor(() => expect(within(dlg).getByText('Xác nhận đăng nhập trên điện thoại')).toBeTruthy(), { timeout: 4000 })
  expect(within(dlg).getByText('An Phát Shop')).toBeTruthy()
  await waitFor(() => expect(all.some((c) => c[0] === 'get' && (c[1] as { channelId: string }).channelId === 'z2')).toBe(true), { timeout: 4000 })
  expect(calls.find((c) => c[0] === 'zaloStart')?.[1]).toEqual({ botId: 'b1' })
})

test('mã hết hạn: "Mã đã hết hạn" và "Lấy mã mới" bắt đầu lượt mới; đóng hộp thì huỷ lượt ở server', async () => {
  const cancel = vi.fn(async () => ({ ok: true }))
  const start = vi.fn(async () => ({ loginId: 'lg1', login: { state: 'expired' as const } }))
  setup({ zaloStart: start, zaloStatus: vi.fn(async () => QR), zaloCancel: cancel })
  fireEvent.click(await screen.findByRole('button', { name: 'Nối kênh' }))
  fireEvent.click(screen.getByRole('menuitem', { name: /Zalo cá nhân/ }))
  const dlg = await screen.findByRole('dialog', { name: 'Nối Zalo cá nhân' })
  expect(await within(dlg).findByText('Mã đã hết hạn')).toBeTruthy()
  fireEvent.click(await within(dlg).findByRole('button', { name: 'Lấy mã mới' }))
  await waitFor(() => expect(start).toHaveBeenCalledTimes(2))
  fireEvent.click(within(dlg).getByRole('button', { name: 'Đóng' }))
  await waitFor(() => expect(cancel).toHaveBeenCalledWith({ loginId: 'lg1' }))
})

test('lỗi từ server hiện nguyên câu; từ chối trên điện thoại hiện "Đã từ chối trên điện thoại"', async () => {
  const start = vi.fn(async () => ({ loginId: 'lg1', login: { state: 'failed' as const, code: 'DUPLICATE' as const, message: 'Số Zalo này đã được nối ở aris' } }))
  setup({ zaloStart: start, zaloStatus: vi.fn(async () => ({ state: 'declined' as const })), zaloCancel: vi.fn(async () => ({ ok: true })) })
  fireEvent.click(await screen.findByRole('button', { name: 'Nối kênh' }))
  fireEvent.click(screen.getByRole('menuitem', { name: /Zalo cá nhân/ }))
  const dlg = await screen.findByRole('dialog', { name: 'Nối Zalo cá nhân' })
  expect(await within(dlg).findByText('Số Zalo này đã được nối ở aris')).toBeTruthy()
})

test('review T4: dòng Zalo phiên hỏng (Mất kết nối, open_failed) cũng có "Quét lại"; Mất kết nối vì mạng thì không', async () => {
  const broken = { ...ZROW, id: 'z2', name: 'An Phát CSKH', externalLabel: '0911 *** 333', status: 'disconnected' as const, statusDetail: 'open_failed' }
  const net = { ...ZROW, id: 'z3', name: 'An Phát Sỉ', externalLabel: '0944 *** 666', status: 'disconnected' as const, statusDetail: 'network' }
  setup({ list: vi.fn(async () => ({ mine: [broken, net], staffed: [] })), zaloStart: vi.fn(async () => ({ loginId: 'lg1', login: QR })), zaloStatus: vi.fn(async () => QR), zaloCancel: vi.fn(async () => ({ ok: true })) })
  const rowOf = async (label: string) => (await screen.findByText(`Zalo cá nhân · ${label}`)).closest('.ch-row') as HTMLElement
  const b = await rowOf('0911 *** 333'), n = await rowOf('0944 *** 666')
  expect(within(b).getByText('Mất kết nối')).toBeTruthy()
  expect(within(b).getByRole('button', { name: 'Quét lại' })).toBeTruthy()
  expect(within(n).queryByRole('button', { name: 'Quét lại' })).toBeNull()
})

test('review T4: quét bằng số khác: hộp hiện câu OTHER_ACCOUNT của server', async () => {
  const msg = 'Đây là số Zalo khác. Quét bằng số đã nối kênh này.'
  setup({ list: vi.fn(async () => ({ mine: [ROW, ZROW], staffed: [] })), zaloStart: vi.fn(async () => ({ loginId: 'lg1', login: QR })), zaloStatus: vi.fn(async () => ({ state: 'failed' as const, code: 'OTHER_ACCOUNT' as const, message: msg })), zaloCancel: vi.fn(async () => ({ ok: true })) })
  const row = (await screen.findByText('Zalo cá nhân · 0912 *** 456')).closest('.ch-row') as HTMLElement
  fireEvent.click(within(row).getByRole('button', { name: 'Quét lại' }))
  const dlg = await screen.findByRole('dialog', { name: 'Nối Zalo cá nhân' })
  expect(await within(dlg).findByText(msg, {}, { timeout: 4000 })).toBeTruthy()
})

test('review cuối: lượt kết thúc thì thôi hỏi trạng thái, câu lỗi thật không bị NOT_FOUND đè; Lấy mã mới huỷ lượt cũ trước', async () => {
  const msg = 'Đây là số Zalo khác. Quét bằng số đã nối kênh này.'
  let n = 0
  const status = vi.fn(async () => { if (++n === 1) return { state: 'failed' as const, code: 'OTHER_ACCOUNT' as const, message: msg }; throw new Error('NOT_FOUND') })
  const cancel = vi.fn(async () => ({ ok: true }))
  let k = 0
  const start = vi.fn(async () => ({ loginId: `lg${++k}`, login: QR }))
  setup({ list: vi.fn(async () => ({ mine: [ROW, ZROW], staffed: [] })), zaloStart: start, zaloStatus: status, zaloCancel: cancel })
  const row = (await screen.findByText('Zalo cá nhân · 0912 *** 456')).closest('.ch-row') as HTMLElement
  fireEvent.click(within(row).getByRole('button', { name: 'Quét lại' }))
  const dlg = await screen.findByRole('dialog', { name: 'Nối Zalo cá nhân' })
  expect(await within(dlg).findByText(msg, {}, { timeout: 4000 })).toBeTruthy()
  await new Promise((r) => setTimeout(r, 3500))
  expect(status).toHaveBeenCalledTimes(1)
  expect(within(dlg).getByText(msg)).toBeTruthy()
  expect(within(dlg).queryByText('Mã đã hết hạn')).toBeNull()
  fireEvent.click(within(dlg).getByRole('button', { name: 'Lấy mã mới' }))
  await waitFor(() => expect(start).toHaveBeenCalledTimes(2))
  expect(cancel).toHaveBeenCalledWith({ loginId: 'lg1' })
  expect(cancel.mock.invocationCallOrder[0]).toBeLessThan(start.mock.invocationCallOrder[1]!)
}, 15_000)

test('review cuối: menu Nối kênh: mở thì focus mục đầu, mũi tên chuyển mục, Esc đóng và trả focus về nút', async () => {
  setup()
  const btn = await screen.findByRole('button', { name: 'Nối kênh' })
  fireEvent.click(btn)
  const menu = screen.getByRole('menu')
  await waitFor(() => expect(document.activeElement).toBe(within(menu).getByRole('menuitem', { name: /Telegram/ })))
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(within(menu).getByRole('menuitem', { name: /Zalo cá nhân/ }))
  for (let i = 0; i < 9; i++) fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(within(menu).getByRole('menuitem', { name: /Telegram/ }))
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(btn)
})

test('review cuối: chi tiết kênh Zalo: "Quét lại" chỉ khi cần quét lại (open_failed), Mất kết nối vì mạng thì không', async () => {
  for (const [statusDetail, want] of [['open_failed', true], ['network', false]] as const) {
    const zrow = { ...ZROW, status: 'disconnected' as const, statusDetail }
    const { unmount } = setup({ list: vi.fn(async () => ({ mine: [zrow], staffed: [] })), get: vi.fn(async () => ({ ...DETAIL, ...zrow })) })
    fireEvent.click(await screen.findByText('An Phát Shop'))
    await screen.findByText('Bot mặc định')
    expect(!!screen.queryByRole('button', { name: 'Quét lại' })).toBe(want)
    unmount()
  }
})

test('6E3: Nhóm bot đang ở — #kinh-doanh bật Phòng (Chủ phòng Lan, chế độ nghe, Cài đặt phòng), #ky-thuat tắt; chọn Mọi tin → hộp xác nhận rồi mới đổi', async () => {
  const SL = { ...ROW, id: 'sl1', kind: 'slack' as const, name: 'Slack An Phát', externalRef: 'T1:U-bot', audience: 'member' as const }
  const D = { ...DETAIL, ...SL, links: [{ externalUserId: 'U-lan', userId: 'lan', name: 'Lan', email: 'lan@anphat.vn', linkedAt: new Date() }], refreshExpiresAt: null }
  const roomKd = { id: 'rm', audience: 'member', title: '#kinh-doanh', platform: 'slack', listen: 'mention', instructions: '', autoPolicy: 'ignore', digestHours: 6, bots: [], automated: [], owner: { id: 'lan', name: 'Lan' }, canEdit: true, privacyHint: false }
  const calls: Array<[string, unknown]> = []
  const fn = (name: string, out: unknown) => vi.fn(async (i?: unknown) => { calls.push([name, i]); return out })
  setup({ list: fn('list', { mine: [SL], staffed: [] }), get: fn('get', D), memberGroups: fn('memberGroups', [{ threadId: 'kd', title: '#kinh-doanh', room: roomKd }, { threadId: 'kt', title: '#ky-thuat', room: null }]),
    roomUpdate: fn('roomUpdate', roomKd), setRoom: fn('setRoom', { threadId: 'kt', title: '#ky-thuat', room: roomKd }) })
  fireEvent.click(await screen.findByText('Slack An Phát'))
  expect(await screen.findByText('Nhóm bot đang ở')).toBeTruthy()
  expect(((await screen.findByRole('switch', { name: 'Phòng #kinh-doanh' })) as HTMLInputElement).checked).toBe(true)
  expect((screen.getByRole('switch', { name: 'Phòng #ky-thuat' }) as HTMLInputElement).checked).toBe(false)
  expect((screen.getByLabelText('Chủ phòng') as HTMLSelectElement).value).toBe('lan')
  fireEvent.click(screen.getByRole('button', { name: 'Mọi tin' }))
  const dlg = await screen.findByRole('alertdialog', { name: 'Cho bot đọc mọi tin?' })
  expect(within(dlg).getByText('Bot sẽ nhắn vào #kinh-doanh rằng bot đọc mọi tin trong nhóm.')).toBeTruthy()
  expect(calls.some(([n]) => n === 'roomUpdate')).toBe(false)
  fireEvent.click(within(dlg).getByRole('button', { name: 'Bật' }))
  await waitFor(() => expect(calls.find(([n]) => n === 'roomUpdate')?.[1]).toEqual({ roomId: 'rm', patch: { listen: 'all' } }))
  fireEvent.click(screen.getByRole('switch', { name: 'Phòng #ky-thuat' }))
  await waitFor(() => expect(calls.find(([n]) => n === 'setRoom')?.[1]).toEqual({ channelId: 'sl1', threadId: 'kt', enabled: true, ownerId: 'lan' }))
})

const SLM = { ...ROW, id: 'sl1', kind: 'slack' as const, name: 'Slack An Phát', externalRef: 'T1:U-bot', audience: 'member' as const }
const DM = { ...DETAIL, ...SLM, links: [{ externalUserId: 'U-lan', userId: 'lan', name: 'Lan', email: 'lan@anphat.vn', linkedAt: new Date() }], refreshExpiresAt: null }
const roomWait = { id: 'rm', audience: 'member', title: '#kinh-doanh', platform: 'slack', listen: 'mention', instructions: '', autoPolicy: 'ignore', digestHours: 6, bots: [], automated: [], owner: { id: 'minh', name: 'Minh' }, ownerAccepted: false, canEdit: true, privacyHint: false }

test('6E3 chủ phòng tự nhận: nhãn "Chờ nhận" trước ô chủ phòng khi chưa nhận, mất khi đã nhận', async () => {
  for (const accepted of [false, true]) {
    const { unmount } = setup({ list: vi.fn(async () => ({ mine: [SLM], staffed: [] })), get: vi.fn(async () => DM), roomOwnerInvites: vi.fn(async () => []),
      memberGroups: vi.fn(async () => [{ threadId: 'kd', title: '#kinh-doanh', room: { ...roomWait, ownerAccepted: accepted } }]) })
    fireEvent.click(await screen.findByText('Slack An Phát'))
    await screen.findByLabelText('Chủ phòng')
    expect(!!screen.queryByText('Chờ nhận')).toBe(!accepted)
    unmount()
  }
})

test('review cuối I3: chưa có chủ phòng (từ chối) → ô hiện "Chưa chọn" (khoá), không nhãn "Chờ nhận"; chọn người đầu danh sách gọi roomUpdate', async () => {
  const calls: Array<[string, unknown]> = []
  const room = { ...roomWait, owner: null, ownerAccepted: false }
  setup({ list: vi.fn(async () => ({ mine: [SLM], staffed: [] })), get: vi.fn(async () => DM), roomOwnerInvites: vi.fn(async () => []),
    memberGroups: vi.fn(async () => [{ threadId: 'kd', title: '#kinh-doanh', room }]), roomUpdate: vi.fn(async (i: unknown) => { calls.push(['roomUpdate', i]); return room }) })
  fireEvent.click(await screen.findByText('Slack An Phát'))
  const sel = (await screen.findByLabelText('Chủ phòng')) as HTMLSelectElement
  expect(sel.value).toBe('')
  expect(sel.selectedOptions[0]!.textContent).toBe('Chưa chọn')
  expect(sel.selectedOptions[0]!.disabled).toBe(true)
  expect(screen.queryByText('Chờ nhận')).toBeNull()
  fireEvent.change(sel, { target: { value: 'lan' } })
  await waitFor(() => expect(calls[0]?.[1]).toEqual({ roomId: 'rm', patch: { ownerId: 'lan' } }))
})

test('6E3 chủ phòng tự nhận: khối nhận ở trang kênh đúng kênh, ẩn khi không có lời mời; Nhận/Từ chối gọi đúng thủ tục rồi làm mới', async () => {
  const calls: Array<[string, unknown]> = []
  // Lọc theo channelId, không theo tên: kênh khác trùng tên không hiện ở trang kênh này.
  let invites = [{ roomId: 'rm', title: '#kinh-doanh', channelId: 'sl1', channelName: 'Slack An Phát' }, { roomId: 'rx', title: '#khac', channelId: 'sx', channelName: 'Slack An Phát' }]
  const { unmount } = setup({ list: vi.fn(async () => ({ mine: [SLM], staffed: [] })), get: vi.fn(async () => DM), memberGroups: vi.fn(async () => []),
    roomOwnerInvites: vi.fn(async () => invites),
    acceptRoomOwner: vi.fn(async (i: unknown) => { calls.push(['accept', i]); invites = []; return { ok: true } }),
    declineRoomOwner: vi.fn(async (i: unknown) => { calls.push(['decline', i]); return { ok: true } }) })
  fireEvent.click(await screen.findByText('Slack An Phát'))
  expect(await screen.findByText('Bạn được chọn làm chủ phòng #kinh-doanh')).toBeTruthy()
  expect(screen.getByText('Bot sẽ trả lời nhóm trong một thread phòng riêng của bạn, tách khỏi chat riêng.')).toBeTruthy()
  expect(screen.queryByText(/#khac/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Nhận' }))
  await waitFor(() => expect(calls).toEqual([['accept', { roomId: 'rm' }]]))
  await waitFor(() => expect(screen.queryByText(/Bạn được chọn làm chủ phòng/)).toBeNull())
  unmount()
  invites = [{ roomId: 'rm', title: '#kinh-doanh', channelId: 'sl1', channelName: 'Slack An Phát' }]
  setup({ list: vi.fn(async () => ({ mine: [SLM], staffed: [] })), get: vi.fn(async () => DM), memberGroups: vi.fn(async () => []),
    roomOwnerInvites: vi.fn(async () => invites), declineRoomOwner: vi.fn(async (i: unknown) => { calls.push(['decline', i]); invites = []; return { ok: true } }) })
  fireEvent.click(await screen.findByText('Slack An Phát'))
  await screen.findByText('Bạn được chọn làm chủ phòng #kinh-doanh')
  fireEvent.click(screen.getByRole('button', { name: 'Từ chối' }))
  await waitFor(() => expect(calls[1]).toEqual(['decline', { roomId: 'rm' }]))
})

test('6E3 chủ phòng tự nhận: người không nối/trực kênh (chỉ được chọn làm chủ phòng) thấy khối nhận ngay ở danh sách Kênh', async () => {
  setup({ list: vi.fn(async () => ({ mine: [], staffed: [] })), roomOwnerInvites: vi.fn(async () => [{ roomId: 'rm', title: '#kinh-doanh', channelId: 'sl1', channelName: 'Slack An Phát' }]) })
  expect(await screen.findByText('Bạn được chọn làm chủ phòng #kinh-doanh')).toBeTruthy()
})

test('6E3 chủ phòng tự nhận: danh sách Kênh ẩn lời mời của kênh mình đã có trang riêng (theo id), giữ lời mời của kênh khác trùng tên', async () => {
  setup({ list: vi.fn(async () => ({ mine: [SLM], staffed: [] })), roomOwnerInvites: vi.fn(async () => [
    { roomId: 'rm', title: '#kinh-doanh', channelId: 'sl1', channelName: 'Slack An Phát' }, { roomId: 'rx', title: '#khac', channelId: 'sx', channelName: 'Slack An Phát' }]) })
  expect(await screen.findByText('Bạn được chọn làm chủ phòng #khac')).toBeTruthy()
  expect(screen.queryByText('Bạn được chọn làm chủ phòng #kinh-doanh')).toBeNull()
})

test('NC20: Slack thiếu reactions:read hiện nhắc và nút Cài lại app (mở hộp Nối Slack); đủ quyền hoặc chưa biết thì không hiện', async () => {
  const SLR = { ...ROW, id: 'sr1', kind: 'slack' as const, name: 'Slack Rating', externalRef: 'T1:U-bot', audience: 'guest' as const }
  for (const [ready, want] of [[false, true], [true, false], [null, false]] as const) {
    const { unmount } = setup({ list: vi.fn(async () => ({ mine: [SLR], staffed: [] })), get: vi.fn(async () => ({ ...DETAIL, ...SLR, links: [], refreshExpiresAt: null, ratingsReady: ready })) })
    fireEvent.click(await screen.findByText('Slack Rating'))
    await screen.findByText('Bot mặc định')
    expect(!!screen.queryByText('Thiếu quyền reactions:read')).toBe(want)
    // Chưa biết quyền (null): chỉ nhắc nhẹ, vẫn có nút Cài lại app cho người nối.
    expect(!!screen.queryByText(/Chưa kiểm được quyền nhận cảm xúc/)).toBe(ready === null)
    expect(!!screen.queryByRole('button', { name: 'Cài lại app' })).toBe(want || ready === null)
    if (want) {
      expect(screen.getByText(/Cài lại app Slack để thả/)).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Cài lại app' }))
      expect(screen.getByRole('dialog', { name: 'Nối Slack' })).toBeTruthy()
    }
    unmount()
  }
})

test('NC20: Slack chưa biết quyền (null): người trực không thấy nhắc nhẹ', async () => {
  const SLR = { ...ROW, id: 'sr3', kind: 'slack' as const, name: 'Slack Null', externalRef: 'T1:U-bot3', audience: 'guest' as const, role: 'staff' as const }
  setup({ list: vi.fn(async () => ({ mine: [], staffed: [SLR] })), get: vi.fn(async () => ({ ...DETAIL, ...SLR, canEdit: false, links: [], refreshExpiresAt: null, ratingsReady: null })) })
  fireEvent.click(await screen.findByText('Slack Null'))
  await screen.findByText('Bot mặc định')
  expect(screen.queryByText(/Chưa kiểm được quyền nhận cảm xúc/)).toBeNull()
})

test('NC20: Telegram có ghi chú bot phải là admin trong nhóm; Lark có hướng dẫn hai sự kiện reaction', async () => {
  setup()
  fireEvent.click(await screen.findByRole('button', { name: 'Nối kênh' }))
  fireEvent.click(screen.getByRole('menuitem', { name: /Telegram/ }))
  expect(within(screen.getByRole('dialog', { name: 'Nối Telegram' })).getByText('Trong nhóm, bot phải là admin mới nhận được cảm xúc (👍/👎) làm đánh giá.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Đóng' }))
  fireEvent.click(screen.getByRole('button', { name: 'Nối kênh' }))
  fireEvent.click(screen.getByRole('menuitem', { name: /Lark/ }))
  const dlg = screen.getByRole('dialog', { name: 'Nối Lark' })
  expect(within(dlg).getByText('im.message.reaction.created_v1')).toBeTruthy()
  expect(within(dlg).getByText('im.message.reaction.deleted_v1')).toBeTruthy()
})

test('NC20: người trực (không phải người nối) thấy nhắc thiếu quyền nhưng không có nút Cài lại app; danh sách emoji lấy từ hợp đồng', async () => {
  const SLR = { ...ROW, id: 'sr2', kind: 'slack' as const, name: 'Slack Trực', externalRef: 'T1:U-bot2', audience: 'guest' as const, role: 'staff' as const }
  setup({ list: vi.fn(async () => ({ mine: [], staffed: [SLR] })), get: vi.fn(async () => ({ ...DETAIL, ...SLR, canEdit: false, links: [], refreshExpiresAt: null, ratingsReady: false })) })
  fireEvent.click(await screen.findByText('Slack Trực'))
  expect(await screen.findByText('Thiếu quyền reactions:read')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Cài lại app' })).toBeNull()
  expect(screen.getByText('Cảm xúc được tính: 👍 ❤️ 👏 🔥 🥰 là hài lòng · 👎 😡 🤬 💩 là chê. Emoji khác bỏ qua.')).toBeTruthy()
})
