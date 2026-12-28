import { render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { totpCode } from '@aris/contracts'
import { RpcContext } from '../src/lib/rpc.ts'
import { Secrets } from '../src/settings/Secrets.tsx'
import { SecretRequestCard, type SecretRequest } from '../src/shell/SecretRequestCard.tsx'
import { ThreadAccess } from '../src/shell/ThreadAccess.tsx'
import { fakeRpc } from './fake-rpc.ts'

afterEach(() => { vi.useRealTimers() })
const KEY = 'JBSWY3DPEHPK3PXP' // khoá mẫu công khai, không phải khoá thật
const split = (c: string) => `${c.slice(0, 3)} ${c.slice(3)}`

const card: SecretRequest = {
  kind: 'secret-request', id: 'c1', botId: 'b1', name: 'anphat/api-token', secretKind: 'bearer', origins: ['https://api.anphat.vn'], fields: [],
  reason: 'API hoá đơn cần token.', state: 'waiting', since: new Date().toISOString(),
}
const wrap = (f: ReturnType<typeof fakeRpc>, el: ReactNode) =>
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}>{el}</RpcContext.Provider></QueryClientProvider>)

test('thẻ xin bí mật: origin chữ to, ô nhập che và không autocomplete', () => {
  wrap(fakeRpc(), <SecretRequestCard card={card} botName="Aris" botMascot="aris" />)
  expect(screen.getByText('https://api.anphat.vn')).toBeTruthy()
  const input = screen.getByLabelText('Token') as HTMLInputElement
  expect(input.type).toBe('password')
  expect(input.getAttribute('autocomplete')).toBe('off')
})

test('gửi: giá trị rời state ngay, tắt "Lưu vào Vault" gửi save=false, xong còn một dòng', async () => {
  const f = fakeRpc()
  let release!: () => void
  ;(f.rpc.secrets as Record<string, unknown>).provide = (i: unknown) => { f.calls.push(['secrets.provide', i]); return new Promise((r) => { release = () => r({ ok: true }) }) }
  wrap(f, <SecretRequestCard card={card} botName="Aris" botMascot="aris" />)
  const input = screen.getByLabelText('Token') as HTMLInputElement
  await userEvent.type(input, 'tok-12345')
  await userEvent.click(screen.getByRole('switch', { name: /Lưu vào Vault/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Gửi' }))
  expect(input.value).toBe('')
  expect(f.calls).toContainEqual(['secrets.provide', { botId: 'b1', cardId: 'c1', save: false, values: { value: 'tok-12345' } }])
  release()
  expect(await screen.findByText(/chỉ cho lượt này/)).toBeTruthy()
  expect(document.body.textContent).not.toContain('tok-12345')
})

test('bật "Lưu vào Vault" (mặc định) gửi save=true; login hiện đủ các trường', async () => {
  const f = fakeRpc()
  const login: SecretRequest = { ...card, name: 'ncc/dang-nhap', secretKind: 'login', fields: [{ label: 'Email' }, { label: 'Mật khẩu' }] }
  wrap(f, <SecretRequestCard card={login} botName="Aris" botMascot="aris" />)
  await userEvent.type(screen.getByLabelText('Email'), 'kt@anphat.vn')
  await userEvent.type(screen.getByLabelText('Mật khẩu'), 'mat-khau-1')
  await userEvent.click(screen.getByRole('button', { name: 'Gửi' }))
  await waitFor(() => expect(f.calls).toContainEqual(['secrets.provide', { botId: 'b1', cardId: 'c1', save: true, values: { fields: [{ label: 'Email', value: 'kt@anphat.vn' }, { label: 'Mật khẩu', value: 'mat-khau-1' }] } }]))
  expect(await screen.findByText(/đã lưu vào Vault/)).toBeTruthy()
})

test('"Không cung cấp" gửi decline', async () => {
  const f = fakeRpc()
  wrap(f, <SecretRequestCard card={card} botName="Aris" botMascot="aris" />)
  await userEvent.click(screen.getByRole('button', { name: 'Không cung cấp' }))
  await waitFor(() => expect(f.calls).toContainEqual(['secrets.decline', { botId: 'b1', cardId: 'c1' }]))
})

test('Cài đặt → Bí mật: "Xem" khi cần xác nhận lại thì mở hộp xác nhận, mật khẩu đúng thì hiện giá trị', async () => {
  const f = fakeRpc()
  const s = f.rpc.secrets as Record<string, unknown>
  s.list = async () => ({ canManage: true, items: [{ id: 'k1', name: 'anphat/api-token', kind: 'bearer', origins: ['https://api.anphat.vn'], headerName: null, envName: null,
    bot: { id: 'b1', name: 'Aris', mascot: 'aris' }, createdBy: 'u1', createdByName: 'Minh Anh', createdAt: new Date(), lastUsedAt: null, canDelete: true, canReveal: true }] })
  let ok = false
  s.reveal = async () => {
    if (!ok) throw Object.assign(new Error('Cần xác nhận lại'), { code: 'PRECONDITION_FAILED', data: { reauth: true } })
    return { value: 'gia-tri-da-xem', fields: null }
  }
  ;(f.rpc.auth as Record<string, unknown>).reauth = async (i: unknown) => { f.calls.push(['auth.reauth', i]); ok = true; return { ok: true } }
  wrap(f, <Secrets />)
  await userEvent.click(await screen.findByRole('button', { name: 'Xem' }))
  const dlg = await screen.findByRole('dialog', { name: /Xác nhận để xem/ })
  expect(dlg.textContent).toContain('Dùng passkey')
  await userEvent.type(screen.getByLabelText('Mật khẩu tài khoản'), 'mat-khau-dai-123')
  await userEvent.click(screen.getByRole('button', { name: 'Xác nhận' }))
  expect(await screen.findByText('gia-tri-da-xem')).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('thêm bí mật theo kiểu: env gửi tên biến, ô giá trị che', async () => {
  const f = fakeRpc()
  wrap(f, <Secrets />)
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm bí mật' }))
  await userEvent.type(screen.getByLabelText('Tên'), 'kho/api-key')
  await userEvent.selectOptions(screen.getByLabelText('Kiểu'), 'env')
  await userEvent.type(screen.getByLabelText('Tên biến môi trường'), 'KHO_API_KEY')
  const v = screen.getByLabelText('Giá trị KHO_API_KEY') as HTMLInputElement
  expect(v.type).toBe('password')
  await userEvent.type(v, 'kho-12345')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu bí mật' }))
  await waitFor(() => expect(f.calls).toContainEqual(['secrets.create', { spaceId: 's1', name: 'kho/api-key', kind: 'env', origins: [], botId: null, envName: 'KHO_API_KEY', value: 'kho-12345' }]))
})

test('thẻ duyệt secret_request: phương thức, origin, đường dẫn trong khung; tên bí mật dòng riêng', async () => {
  const { ToolApprovalCard } = await import('../src/shell/ToolApprovalCard.tsx')
  wrap(fakeRpc(), <ToolApprovalCard botName="Aris" card={{ kind: 'tool-approval', id: 't1', botId: 'b1', tool: 'secret_request', summary: 'GET https://api.anphat.vn/v1/hoa-don · bí mật anphat/api-token', source: 'mode', reason: null, state: 'waiting', since: new Date().toISOString() }} />)
  expect(screen.getByRole('heading', { name: /Aris muốn gọi API bằng bí mật/ })).toBeTruthy()
  expect(screen.getByText('GET https://api.anphat.vn/v1/hoa-don')).toBeTruthy()
  expect(screen.getByText('anphat/api-token')).toBeTruthy()
})

test('người không quản lý được bot: thẻ chỉ có câu chờ chủ bot hoặc quản trị, không có ô nhập', async () => {
  const base = fakeRpc()
  const f = fakeRpc({ bots: base.data.bots.map((b) => (b.id === 'b1' ? { ...b, canManage: false } : b)) })
  wrap(f, <SecretRequestCard card={card} botName="Aris" botMascot="aris" />)
  expect(await screen.findByText('Chờ chủ bot hoặc quản trị space cung cấp. Giá trị không hiện ở đây.')).toBeTruthy()
  expect(screen.getByText('đang chờ chủ bot hoặc quản trị')).toBeTruthy()
  expect(screen.queryByLabelText('Token')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Không cung cấp' })).toBeNull()
})

test('quản trị đang xem thread của người khác vẫn nhập được thẻ xin bí mật', async () => {
  const base = fakeRpc()
  const f = fakeRpc({ bots: base.data.bots.map((b) => (b.id === 'b1' ? { ...b, canManage: true } : b)) })
  wrap(f, <ThreadAccess.Provider value={{ readOnly: true, personName: 'Lan' }}><SecretRequestCard card={card} botName="Aris" botMascot="aris" /></ThreadAccess.Provider>)
  expect(await screen.findByLabelText('Token')).toBeTruthy()
  expect(screen.getByText('trong thread của Lan')).toBeTruthy()
})

test('thêm đăng nhập có Mã 2 lớp: hiện mã và giây còn lại, Lưu gửi type totp', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(59_000)
  const code = (await totpCode({ secret: KEY, algorithm: 'SHA1', digits: 6, period: 30 }, 59_000)).code
  const f = fakeRpc()
  wrap(f, <Secrets />)
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm bí mật' }))
  await userEvent.type(screen.getByLabelText('Tên'), 'github/dang-nhap')
  await userEvent.selectOptions(screen.getByLabelText('Kiểu'), 'login')
  await userEvent.type(screen.getByLabelText('Chỉ dùng cho'), 'https://github.com')
  await userEvent.type(screen.getByLabelText('Email'), 'an@anphat.vn')
  await userEvent.type(screen.getByLabelText('Mật khẩu'), 'mat-khau-mau-1')
  await userEvent.click(screen.getByRole('button', { name: 'Thêm trường' }))
  await userEvent.selectOptions(screen.getByLabelText('Loại trường 3'), 'Mã 2 lớp')
  // Đã có một trường Mã 2 lớp: ô chọn khác tắt lựa chọn này.
  expect((screen.getByLabelText('Loại trường 1').querySelector('option[value="totp"]') as HTMLOptionElement).disabled).toBe(true)
  const key = screen.getByLabelText('Khoá mã 2 lớp') as HTMLInputElement
  expect(key.type).toBe('password')
  expect(key.placeholder).toBe('Khoá base32 hoặc otpauth://')
  await userEvent.click(key)
  await userEvent.paste(KEY)
  expect(await screen.findByText(split(code))).toBeTruthy()
  expect(screen.getByText('còn 1 giây')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Lưu bí mật' }))
  await waitFor(() => expect(f.calls.find((c) => c[0] === 'secrets.create')).toBeTruthy())
  const sent = f.calls.find((c) => c[0] === 'secrets.create')![1] as { fields: unknown[] }
  expect(sent.fields[2]).toEqual({ label: 'Mã 2 lớp', value: KEY, type: 'totp' })
  expect(sent.fields[0]).toEqual({ label: 'Email', value: 'an@anphat.vn' })
})

test('dán link hotp: hiện lý do và tắt nút Lưu', async () => {
  const f = fakeRpc()
  wrap(f, <Secrets />)
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm bí mật' }))
  await userEvent.type(screen.getByLabelText('Tên'), 'github/dang-nhap')
  await userEvent.type(screen.getByLabelText('Chỉ dùng cho'), 'https://github.com')
  await userEvent.type(screen.getByLabelText('Email'), 'an@anphat.vn')
  await userEvent.type(screen.getByLabelText('Mật khẩu'), 'mat-khau-mau-1')
  await userEvent.click(screen.getByRole('button', { name: 'Thêm trường' }))
  await userEvent.selectOptions(screen.getByLabelText('Loại trường 3'), 'totp')
  await userEvent.click(screen.getByLabelText('Khoá mã 2 lớp'))
  await userEvent.paste(`otpauth://hotp/GitHub?secret=${KEY}&counter=1`)
  expect((await screen.findByRole('alert')).textContent).toBe('Mã kiểu bộ đếm không dùng chung được với app của bạn')
  expect((screen.getByRole('button', { name: 'Lưu bí mật' }) as HTMLButtonElement).disabled).toBe(true)
})

test('danh sách: bí mật có mã 2 lớp ghi "· 2 lớp" sau loại', async () => {
  const f = fakeRpc()
  ;(f.rpc.secrets as Record<string, unknown>).list = async () => ({ canManage: true, items: [
    { id: 'k1', name: 'github/dang-nhap', kind: 'login', origins: ['https://github.com'], headerName: null, envName: null, bot: null, createdBy: 'u1', createdByName: 'An', createdAt: new Date(), lastUsedAt: null, canDelete: true, canReveal: true, twoFactor: true },
    { id: 'k2', name: 'ncc/dang-nhap', kind: 'login', origins: ['https://ncc.vn'], headerName: null, envName: null, bot: null, createdBy: 'u1', createdByName: 'An', createdAt: new Date(), lastUsedAt: null, canDelete: true, canReveal: true, twoFactor: false },
  ] })
  wrap(f, <Secrets />)
  expect(await screen.findByText('Đăng nhập website · 2 lớp')).toBeTruthy()
  expect(screen.getAllByText('Đăng nhập website')).toHaveLength(1)
})

test('thẻ xin bí mật có trường Mã 2 lớp: ô khoá, hiện mã khi dán', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(59_000)
  const code = (await totpCode({ secret: KEY, algorithm: 'SHA1', digits: 6, period: 30 }, 59_000)).code
  const f = fakeRpc()
  const login: SecretRequest = { ...card, name: 'github/dang-nhap', secretKind: 'login', fields: [{ label: 'Mã 2 lớp', totp: true }] }
  wrap(f, <SecretRequestCard card={login} botName="Aris" botMascot="aris" />)
  const input = screen.getByLabelText('Mã 2 lớp') as HTMLInputElement
  expect(input.type).toBe('password')
  expect(input.placeholder).toBe('Khoá base32 hoặc otpauth://')
  expect((screen.getByRole('button', { name: 'Gửi' }) as HTMLButtonElement).disabled).toBe(true)
  await userEvent.click(input)
  await userEvent.paste(KEY)
  expect(await screen.findByText(split(code))).toBeTruthy()
  expect(screen.getByText('còn 1 giây')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Gửi' }))
  await waitFor(() => expect(f.calls).toContainEqual(['secrets.provide', { botId: 'b1', cardId: 'c1', save: true, values: { fields: [{ label: 'Mã 2 lớp', value: KEY }] } }]))
})

test('TotpPreview: rỗng thì không hiện gì, khoá sai thì câu lỗi, gỡ thì dọn đồng hồ', async () => {
  const { TotpPreview } = await import('../src/settings/TotpPreview.tsx')
  const clear = vi.spyOn(globalThis, 'clearInterval')
  const empty = render(<TotpPreview value="" />)
  expect(empty.container.innerHTML).toBe('')
  empty.unmount()
  expect(clear).toHaveBeenCalled()
  clear.mockRestore()
  render(<TotpPreview value="JBSW" />)
  expect(screen.getByText('Khoá mã 2 lớp không hợp lệ').className).toBe('form-error')
})
