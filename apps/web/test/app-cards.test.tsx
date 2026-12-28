import { render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test, vi } from 'vitest'
import type { AppPublicCard as PublicData, AppPreviewCard as PreviewData } from '@aris/contracts/apps'
import { RpcContext } from '../src/lib/rpc.ts'
import { AppPreviewCard } from '../src/shell/AppPreviewCard.tsx'
import { AppPublicCard } from '../src/shell/AppPublicCard.tsx'
import { ThreadAccess } from '../src/shell/ThreadAccess.tsx'
import { fakeRpc } from './fake-rpc.ts'

const card = (over: Partial<PublicData> = {}): PublicData => ({ kind: 'app-public', id: 'k1', botId: 'b1', pageId: 'p1', title: 'Doanh số', version: 7, pin: true, needPassword: true, expiresAt: '2026-12-31', tainted: true, state: 'waiting', ...over })
function mount(ui: React.ReactNode, over: { canManage?: boolean; priv?: boolean; answer?: (i: unknown) => unknown; access?: { readOnly: boolean; personName: null; canControl?: boolean } } = {}) {
  const f = fakeRpc()
  const botsList = f.rpc.bots.list
  if (over.canManage === false) f.rpc.bots.list = (async (i: never) => (await botsList(i)).map((b) => ({ ...b, canManage: false }))) as never
  const answerPublic = vi.fn(async (i: unknown) => (over.answer ? over.answer(i) : { ok: true }))
  f.rpc.apps = {
    answerPublic,
    get: async () => ({ page: { id: 'p1', botId: 'b1', botName: 'Aris', slug: 's', title: 'Doanh số', latestVersion: 7, pinnedVersion: null, public: !over.priv, hasPassword: !over.priv, expiresAt: over.priv ? null : '2026-11-30T16:59:59Z', expired: false, embedOrigins: [], viewCount: 0, lastViewedAt: null, updatedAt: '2026-11-26T00:00:00Z', archivedAt: null, publicUrl: 'https://x/a/K/' }, versions: [{ id: 'v7', n: 7, size: 1, assetCount: 0, by: { kind: 'bot', runId: null }, restoredFrom: null, createdAt: '2026-11-26T00:00:00Z', pinned: false }] }),
  } as never
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const out = render(<QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}><ThreadAccess.Provider value={over.access ?? { readOnly: false, personName: null }}>{ui}</ThreadAccess.Provider></RpcContext.Provider></QueryClientProvider>)
  return { answerPublic, qc, ...out }
}

test('thẻ app-public cần mật khẩu: nút Duyệt tắt tới khi đủ 8 ký tự; gửi đúng tham số', async () => {
  const { answerPublic, qc } = mount(<AppPublicCard card={card()} />)
  expect(screen.getByText(/dữ liệu từ bên ngoài/)).toBeTruthy()
  expect(screen.getByText('Mở link công khai cho "Doanh số"?')).toBeTruthy()
  expect(screen.getByText('Ghim bản 7')).toBeTruthy()
  expect(screen.getByText('Bot đề nghị có')).toBeTruthy()
  // trạng thái link hiện tại
  expect(await screen.findByText(/Đang công khai · có mật khẩu · hết hạn/)).toBeTruthy()
  const btn = await screen.findByRole('button', { name: 'Duyệt và mở link' }) as HTMLButtonElement
  expect(btn.disabled).toBe(true)
  const input = screen.getByLabelText(/Mật khẩu do anh đặt/) as HTMLInputElement
  expect(input.type).toBe('password')
  await userEvent.type(input, 'ngan')
  expect(btn.disabled).toBe(true)
  await userEvent.type(input, 'matkhau123')
  expect(btn.disabled).toBe(false)
  await userEvent.click(btn)
  expect(answerPublic).toHaveBeenCalledWith({ cardId: 'k1', decision: 'approved', password: 'nganmatkhau123' })
  // sau khi xử lý: kết quả, không còn nút, không còn ô mật khẩu; mật khẩu không nằm trong bộ đệm truy vấn
  expect(await screen.findByText('Đã duyệt, link công khai đã mở.')).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.queryByLabelText(/Mật khẩu do anh đặt/)).toBeNull()
  expect(JSON.stringify(qc.getQueryCache().getAll().map((q) => q.state.data))).not.toContain('nganmatkhau123')
  expect(JSON.stringify(qc.getMutationCache().getAll().map((m) => m.state.variables))).not.toContain('nganmatkhau123')
})

test('không cần mật khẩu: không có ô nhập, duyệt gửi không kèm mật khẩu; từ chối gửi denied', async () => {
  const a = mount(<AppPublicCard card={card({ needPassword: false, tainted: false })} />)
  expect(screen.queryByLabelText(/Mật khẩu do anh đặt/)).toBeNull()
  expect(screen.queryByText(/dữ liệu từ bên ngoài/)).toBeNull()
  await userEvent.click(await screen.findByRole('button', { name: 'Duyệt và mở link' }))
  expect(a.answerPublic).toHaveBeenCalledWith({ cardId: 'k1', decision: 'approved' })
  a.unmount()
  const b = mount(<AppPublicCard card={card()} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Từ chối' }))
  expect(b.answerPublic).toHaveBeenCalledWith({ cardId: 'k1', decision: 'denied' })
  expect(await screen.findByText('Đã từ chối, link không đổi.')).toBeTruthy()
})

test('lỗi máy chủ hiện nguyên văn và thẻ vẫn còn nút', async () => {
  mount(<AppPublicCard card={card({ needPassword: false })} />, { answer: () => { throw new Error('Hạn dùng đã qua, nhờ bot xin lại.') } })
  await userEvent.click(await screen.findByRole('button', { name: 'Duyệt và mở link' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Hạn dùng đã qua, nhờ bot xin lại.')
  expect((screen.getByRole('button', { name: 'Duyệt và mở link' }) as HTMLButtonElement).disabled).toBe(false)
})

test('thẻ đã duyệt không còn nút', () => {
  mount(<AppPublicCard card={card({ state: 'approved', decidedBy: 'Minh' })} />)
  expect(screen.getByText('Đã duyệt, link công khai đã mở.')).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.queryByLabelText(/Mật khẩu/)).toBeNull()
})

test('thread ghi được nhưng không điều khiển được bot: không có nút duyệt', async () => {
  mount(<AppPublicCard card={card()} />, { canManage: false })
  expect(await screen.findByText('Đang chờ người quản lý bot duyệt.')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Duyệt và mở link' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Từ chối' })).toBeNull()
})

test('thẻ chờ trên trang riêng ghi "Link hiện tại: Riêng"; sau duyệt không còn dòng mật khẩu "Không đặt"', async () => {
  mount(<AppPublicCard card={card({ needPassword: false })} />, { priv: true })
  expect(await screen.findByText('Riêng')).toBeTruthy()
  await userEvent.click(await screen.findByRole('button', { name: 'Duyệt và mở link' }))
  await screen.findByText('Đã duyệt, link công khai đã mở.')
  expect(screen.queryByText('Không đặt')).toBeNull()
  expect(screen.queryByText('Mật khẩu')).toBeNull()
})

test('thẻ app-preview: tên, phạm vi xem, nút Mở trang đi tới trang chi tiết', async () => {
  const c: PreviewData = { kind: 'app-preview', id: 'c1', pageId: 'p1', title: 'Doanh số tuần 47', version: 7, public: false }
  const first = mount(<AppPreviewCard card={c} />)
  expect(screen.getByText('Bản 7 · chỉ người trong space xem')).toBeTruthy()
  await userEvent.click(screen.getByRole('link', { name: 'Mở trang' }))
  expect(location.pathname).toBe('/app/app-pages/p1')
  first.unmount()
  mount(<AppPreviewCard card={{ ...c, public: true }} />)
  expect(screen.getByText('Bản 7 · Công khai')).toBeTruthy()
  history.replaceState(null, '', '/')
})

test('thẻ app-preview: bản đã bị dọn thì ghi "Bản N không còn"', async () => {
  const c: PreviewData = { kind: 'app-preview', id: 'c1', pageId: 'p1', title: 'Doanh số', version: 3, public: false }
  mount(<AppPreviewCard card={c} />)
  expect(await screen.findByText('Bản 3 không còn')).toBeTruthy()
})

test('thẻ app-public hiện cảnh báo dữ liệu bảng khi có dataWarning; không có thì không hiện', async () => {
  const warn = 'Trang này hiện dữ liệu bảng cho bất kỳ ai có link: Đơn hàng (Khách, Tiền).'
  const a = mount(<AppPublicCard card={card({ dataWarning: warn })} />)
  expect(await screen.findByText(warn)).toBeTruthy()
  a.unmount()
  mount(<AppPublicCard card={card()} />)
  await screen.findByText('Mở link công khai cho "Doanh số"?')
  expect(screen.queryByText(/dữ liệu bảng/)).toBeNull()
})
