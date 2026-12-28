import { render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test, vi } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { providerOf } from '../src/lib/providers.ts'
import { Settings } from '../src/settings/Settings.tsx'
import { ModelMenu } from '../src/shell/ModelMenu.tsx'
import { fakeRpc } from './fake-rpc.ts'

const mount = (f = fakeRpc()) => {
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}><Settings section="models" onClose={() => {}} /></RpcContext.Provider></QueryClientProvider>)
  return f
}
const toCatalog = async () => userEvent.click(await screen.findByRole('button', { name: 'Thêm nhà cung cấp' }))
const toCode = async () => { await toCatalog(); await userEvent.click(await screen.findByRole('button', { name: /^ChatGPT/ })) }
const done = { state: 'done' as const, message: null, planLabel: 'ChatGPT Plus', existing: null, models: [
  { id: 'gpt-6.1-sol', contextWindow: 500000, image: true }, { id: 'gpt-6.1-terra', contextWindow: 500000, image: true }, { id: 'gpt-6-sol', contextWindow: 272000, image: true },
  { id: 'gpt-6-luna', contextWindow: 272000, image: true }, { id: 'gpt-5.6-luna', contextWindow: 272000, image: true },
] }
const plan = { id: 'g1', label: 'ChatGPT Plus', baseUrl: 'https://chatgpt.com/backend-api/codex', models: ['gpt-6.1-sol'], authKind: 'chatgpt' as const, planOwnerName: 'Trần Minh Anh', planUsage: { shortPercent: 2, shortResetAt: 1793856898, weekPercent: 87, weekResetAt: Math.floor(Date.now() / 1000) + 3600 } }

test('logo ChatGPT nhận theo chatgpt.com', () => {
  expect(providerOf('https://chatgpt.com/backend-api/codex')?.id).toBe('chatgpt')
})

test('danh sách nhà cung cấp có ChatGPT ở nhóm Gói dịch vụ; tắt trên máy chủ thì ẩn', async () => {
  mount()
  await toCatalog()
  expect(await screen.findByRole('button', { name: /^ChatGPT/ })).toBeTruthy()
  expect(screen.getByText('Gói dịch vụ')).toBeTruthy()
})

test('máy chủ tắt gói ChatGPT thì không có dòng này', async () => {
  mount(fakeRpc({ chatgptSignin: false }))
  await toCatalog()
  await screen.findByRole('button', { name: /^DeepSeek/ })
  expect(screen.queryByRole('button', { name: /^ChatGPT/ })).toBeNull()
})

test('màn nhập mã: mã lớn, liên kết tới trang OpenAI, báo trước tên Codex và rủi ro', async () => {
  mount()
  await toCode()
  expect(await screen.findByText('AB12-CD345')).toBeTruthy()
  const link = screen.getByRole('link', { name: 'Mở trang xác nhận' }) as HTMLAnchorElement
  expect(link.href).toBe('https://auth.openai.com/codex/device')
  expect(link.target).toBe('_blank')
  expect(screen.getByText(/Trang sẽ hiện tên Codex/)).toBeTruthy()
  expect(screen.getByText(/API không công bố/)).toBeTruthy()
})

test('sao chép mã', async () => {
  const user = userEvent.setup()
  const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={fakeRpc().rpc}><Settings section="models" onClose={() => {}} /></RpcContext.Provider></QueryClientProvider>)
  await user.click(await screen.findByRole('button', { name: 'Thêm nhà cung cấp' }))
  await user.click(await screen.findByRole('button', { name: /^ChatGPT/ }))
  await user.click(await screen.findByRole('button', { name: 'Sao chép' }))
  expect(writeText).toHaveBeenCalledWith('AB12-CD345')
  expect(await screen.findByRole('button', { name: 'Đã sao chép' })).toBeTruthy()
})

test('mã hết hạn: có nút lấy mã mới, bấm thì xin mã lần nữa', async () => {
  const f = mount(fakeRpc({ chatgptPoll: new Error('Mã đã hết hạn') }))
  await toCode()
  await userEvent.click(await screen.findByRole('button', { name: 'Lấy mã mới' }))
  await waitFor(() => expect(f.calls.filter(([k]) => k === 'models.planBegin')).toHaveLength(2))
})

test('admin: đăng nhập xong tích model, phải chọn Dùng cho rồi mới thêm được', async () => {
  const f = mount(fakeRpc({ chatgptPoll: done }))
  await toCode()
  const add = await screen.findByRole('button', { name: 'Thêm 2 model' }) as HTMLButtonElement
  expect(screen.getByText('ChatGPT Plus')).toBeTruthy()
  expect(add.disabled).toBe(true)
  expect(screen.queryByRole('checkbox', { name: /gpt-5.6-luna/ })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Hiện thêm 1 model' }))
  expect(screen.getByRole('checkbox', { name: /gpt-5.6-luna/ })).toBeTruthy()
  expect(screen.getByText(/Tính vào hạn mức gói của bạn/)).toBeTruthy()
  await userEvent.click(screen.getByRole('radio', { name: /Cho cả công ty/ }))
  await userEvent.click(add)
  await waitFor(() => expect(f.calls).toContainEqual(['models.planFinish', { loginId: 'l1', models: ['gpt-6.1-sol', 'gpt-6.1-terra'], scope: 'org' }]))
})

test('thành viên: không có Dùng cho, thêm là cho riêng mình', async () => {
  const f = mount(fakeRpc({ role: 'member', chatgptPoll: done }))
  await toCode()
  await screen.findByRole('button', { name: 'Thêm 2 model' })
  expect(screen.queryByRole('radio')).toBeNull()
  expect(screen.getByText(/Admin không xem được/)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Thêm 2 model' }))
  await waitFor(() => expect(f.calls).toContainEqual(['models.planFinish', expect.objectContaining({ scope: 'personal' })]))
})

test('đăng nhập lại cùng tài khoản: tích sẵn model cũ và phạm vi cũ', async () => {
  mount(fakeRpc({ chatgptPoll: { ...done, existing: { id: 'g1', models: ['gpt-6-luna'], scope: 'org' } } }))
  await toCode()
  expect((await screen.findByRole('checkbox', { name: /gpt-6-luna/ }) as HTMLInputElement).checked).toBe(true)
  expect((screen.getByRole('checkbox', { name: /gpt-6.1-sol/ }) as HTMLInputElement).checked).toBe(false)
  expect((screen.getByRole('radio', { name: /Cho cả công ty/ }) as HTMLInputElement).checked).toBe(true)
})

test('rời màn nhập mã thì huỷ phiên', async () => {
  const f = mount()
  await toCode()
  await screen.findByText('AB12-CD345')
  await userEvent.click(screen.getByRole('button', { name: 'Nhà cung cấp' }))
  await waitFor(() => expect(f.calls).toContainEqual(['models.planCancel', { loginId: 'l1' }]))
})

test('thẻ gói: nhãn chủ gói, phần trăm hạn mức, không có URL', async () => {
  mount(fakeRpc({ models: [plan] }))
  expect(await screen.findByText(/^Dùng gói ChatGPT của Trần Minh Anh/)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: /^Mở ChatGPT/ }))
  expect(screen.getByText('5 giờ: đã dùng 2%')).toBeTruthy()
  expect(screen.getByText(/Tuần: đã dùng 87%/)).toBeTruthy()
  expect(screen.queryByText(/chatgpt\.com/)).toBeNull()
})

test('thành viên thấy nhãn trên thẻ chỉ đọc', async () => {
  mount(fakeRpc({ role: 'member', models: [plan] }))
  expect(await screen.findByText(/^Dùng gói ChatGPT của Trần Minh Anh/)).toBeTruthy()
})

test('hết phiên: chủ gói thấy Đăng nhập lại, không bị báo là nhà cung cấp không phản hồi', async () => {
  mount(fakeRpc({ models: [{ ...plan, status: 'down' }] }))
  expect(await screen.findByText('Hết phiên đăng nhập')).toBeTruthy()
  expect(screen.queryByText(/không phản hồi/)).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Đăng nhập lại' }))
  expect(await screen.findByText('AB12-CD345')).toBeTruthy()
})

test('bộ chọn model hiện nhãn gói dưới tên model', async () => {
  render(<ModelMenu creds={[{ id: 'g1', label: 'ChatGPT Plus', baseUrl: null, models: ['gpt-6.1-sol'], scope: 'org', authKind: 'chatgpt', planOwnerName: 'Trần Minh Anh' }, { id: 'c1', label: 'DeepSeek', baseUrl: null, models: ['deepseek-flash'], scope: 'org', authKind: 'api_key', planOwnerName: null }]} value="c1/deepseek-flash" onChange={() => {}} onManage={() => {}} />)
  await userEvent.click(screen.getByRole('button', { name: /^Model:/ }))
  expect(screen.getByRole('option', { name: /gpt-6.1-sol/ }).textContent).toContain('Dùng gói ChatGPT của Trần Minh Anh')
  expect(screen.getByRole('option', { name: /deepseek-flash/ }).textContent).not.toContain('Dùng gói')
})
