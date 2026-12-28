import { render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test, vi } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { Onboarding } from '../src/pages/Onboarding.tsx'
import { fakeRpc } from './fake-rpc.ts'

test('khảo sát → DeepSeek điền sẵn → nhập khoá → chọn model → finish', async () => {
  const f = fakeRpc({ onboarded: false, models: [], connectTools: { 'deepseek-flash': true, 'deepseek-v4-pro': false } }); const onDone = vi.fn()
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}><Onboarding onDone={onDone} /></RpcContext.Provider></QueryClientProvider>)
  await userEvent.click(await screen.findByRole('button', { name: 'Công việc' }))
  await userEvent.click(screen.getByRole('button', { name: '2–10' }))
  await userEvent.type(screen.getByLabelText('Muốn giao việc gì trước?'), 'Chăm sóc khách hàng')
  await userEvent.click(screen.getByRole('button', { name: 'Tiếp tục' }))
  await userEvent.click(await screen.findByRole('button', { name: /^DeepSeek/ }))
  expect(screen.getByRole('heading', { level: 1, name: 'DeepSeek' })).toBeTruthy()
  await userEvent.type(screen.getByLabelText('Khoá API'), 'sk-that')
  await userEvent.click(screen.getByRole('button', { name: 'Kết nối và bắt đầu' }))
  expect(await screen.findByRole('heading', { name: 'Chọn model cho Aris' })).toBeTruthy()
  expect(screen.getByText('Dùng được công cụ')).toBeTruthy(); expect(screen.getByText('Chỉ trò chuyện')).toBeTruthy()
  expect((screen.getByRole('radio', { name: /deepseek-flash/ }) as HTMLInputElement).checked).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: 'Bắt đầu' }))
  await waitFor(() => expect(onDone).toHaveBeenCalledWith('b1'))
  expect(f.calls).toContainEqual(['onboarding.survey', { use: 'work', teamSize: '2-10', focus: 'Chăm sóc khách hàng' }])
  expect(f.calls).toContainEqual(['models.connect', { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-that', models: ['deepseek-flash', 'deepseek-v4-pro'], scope: 'org' }])
  expect(f.calls).toContainEqual(['onboarding.finish', { credentialId: 'c1', model: 'deepseek-flash' }])
})

const toStep2 = async () => {
  await userEvent.click(await screen.findByRole('button', { name: 'Công việc' }))
  await userEvent.click(screen.getByRole('button', { name: '2–10' }))
  await userEvent.click(screen.getByRole('button', { name: 'Tiếp tục' }))
}
const mountOb = (f: ReturnType<typeof fakeRpc>, onDone = vi.fn()) => { render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}><Onboarding onDone={onDone} /></RpcContext.Provider></QueryClientProvider>); return onDone }

test('thành viên mới: công ty đã có model thì chọn luôn, không nhập khoá', async () => {
  const f = fakeRpc({ onboarded: false, role: 'member' }); const onDone = mountOb(f)
  await toStep2()
  expect(await screen.findByText('Chọn model cho Aris')).toBeTruthy()
  expect(screen.queryByLabelText('Khoá API')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Bắt đầu' }))
  await waitFor(() => expect(onDone).toHaveBeenCalledWith('b1'))
  expect(f.calls).toContainEqual(['onboarding.finish', { credentialId: 'c1', model: 'deepseek-flash' }])
  expect(f.calls.some(([k]) => k === 'models.connect')).toBe(false)
})

test('thành viên mới: công ty chưa có model và đã tắt thì nhờ admin, không có ô nhập khoá', async () => {
  mountOb(fakeRpc({ onboarded: false, role: 'member', models: [], allowPersonal: false }))
  await toStep2()
  expect(await screen.findByText('Chưa có model')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /^DeepSeek/ })).toBeNull()
})

test('người vận hành chưa mở thì không gợi ý Ollama lúc onboarding', async () => {
  mountOb(fakeRpc({ onboarded: false, models: [] }))
  await toStep2()
  await screen.findByRole('button', { name: /^DeepSeek/ })
  expect(screen.queryByRole('button', { name: /^Ollama/ })).toBeNull()
})

test('admin mới: công ty đã có model mà chọn "Dùng khoá của tôi" thì khoá là của riêng, không thành nhà cung cấp công ty', async () => {
  const f = fakeRpc({ onboarded: false }); const onDone = mountOb(f)
  await toStep2()
  await userEvent.click(await screen.findByRole('button', { name: 'Dùng gói hay khoá của tôi' }))
  await userEvent.click(await screen.findByRole('button', { name: /^DeepSeek/ }))
  await userEvent.type(screen.getByLabelText('Khoá API'), 'sk-rieng')
  await userEvent.click(screen.getByRole('button', { name: 'Kết nối và bắt đầu' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Bắt đầu' }))
  await waitFor(() => expect(onDone).toHaveBeenCalled())
  expect(f.calls).toContainEqual(['models.connect', expect.objectContaining({ scope: 'personal' })])
})

test('thành viên mới tự nhập khoá khi công ty chưa có model: gửi phạm vi riêng một cách tường minh', async () => {
  const f = fakeRpc({ onboarded: false, role: 'member', models: [] }); const onDone = mountOb(f)
  await toStep2()
  await userEvent.click(await screen.findByRole('button', { name: /^DeepSeek/ }))
  await userEvent.type(screen.getByLabelText('Khoá API'), 'sk-rieng')
  await userEvent.click(screen.getByRole('button', { name: 'Kết nối và bắt đầu' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Bắt đầu' }))
  await waitFor(() => expect(onDone).toHaveBeenCalled())
  expect(f.calls).toContainEqual(['models.connect', expect.objectContaining({ scope: 'personal' })])
})

test('bước chọn: nhóm theo thứ tự, có Gói dùng khoá riêng và Hãng khác, chưa có ô URL hay khoá', async () => {
  mountOb(fakeRpc({ onboarded: false, models: [] }))
  await toStep2()
  await screen.findByRole('button', { name: /^DeepSeek/ })
  const heads = [...document.querySelectorAll('.list-head')].map((h) => h.textContent)
  expect(heads).toEqual(['Gói dịch vụTrả theo tháng', 'Trên máy nàyCLI đã đăng nhập', 'Khoá APITrả theo token'])
  expect(screen.getByRole('button', { name: /^ChatGPT/ })).toBeTruthy()
  expect(screen.getByRole('button', { name: /^Gói dùng khoá riêng/ })).toBeTruthy()
  expect(screen.getByRole('button', { name: /^Hãng khác/ })).toBeTruthy()
  expect(screen.getByRole('button', { name: /^Codex/ }).textContent).toContain('Chưa ghép máy')
  expect(screen.queryByLabelText('URL')).toBeNull(); expect(screen.queryByLabelText('Khoá API')).toBeNull()
})

test('Hãng khác mở màn tìm; gõ kimi chỉ còn Kimi; Kết nối model quay về bước chọn', async () => {
  mountOb(fakeRpc({ onboarded: false, models: [] }))
  await toStep2()
  await userEvent.click(await screen.findByRole('button', { name: /^Hãng khác/ }))
  expect(screen.getByRole('heading', { level: 1, name: 'Hãng khác' })).toBeTruthy()
  await userEvent.type(screen.getByLabelText('Tìm nhà cung cấp'), 'kimi')
  expect(screen.getByRole('button', { name: /^Kimi Code/ })).toBeTruthy()
  expect(screen.getByRole('button', { name: /^Moonshot \(Kimi\)/ })).toBeTruthy()
  expect(screen.getByRole('button', { name: /^Server tương thích OpenAI/ })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /^DeepSeek/ })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: /Kết nối model/ }))
  expect(await screen.findByRole('heading', { name: 'Kết nối model' })).toBeTruthy()
})

test('Gói dùng khoá riêng mở màn tìm có nhóm Gói dùng khoá riêng, Khoá API và Khác', async () => {
  mountOb(fakeRpc({ onboarded: false, models: [] }))
  await toStep2()
  await userEvent.click(await screen.findByRole('button', { name: /^Gói dùng khoá riêng/ }))
  expect([...document.querySelectorAll('.list-head')].map((h) => h.textContent)).toEqual(['Gói dùng khoá riêng', 'Khoá API', 'Khác'])
})

test('chọn ChatGPT mở khối đăng nhập gói với mã', async () => {
  const f = fakeRpc({ onboarded: false, models: [] }); mountOb(f)
  await toStep2()
  await userEvent.click(await screen.findByRole('button', { name: /^ChatGPT/ }))
  expect(await screen.findByText('AB12-CD345')).toBeTruthy()
  expect(f.calls).toContainEqual(['models.planBegin', { plan: 'chatgpt' }])
})

test('mọi model chỉ trò chuyện: vẫn bắt đầu được, kèm cảnh báo', async () => {
  const f = fakeRpc({ onboarded: false, models: [], connectTools: { 'deepseek-flash': false, 'deepseek-v4-pro': false } }); const onDone = mountOb(f)
  await toStep2()
  await userEvent.click(await screen.findByRole('button', { name: /^DeepSeek/ }))
  await userEvent.type(screen.getByLabelText('Khoá API'), 'sk-that')
  await userEvent.click(screen.getByRole('button', { name: 'Kết nối và bắt đầu' }))
  await screen.findByRole('heading', { name: 'Chọn model cho Aris' })
  expect(document.querySelector('.finding.warn')).toBeTruthy()
  expect(screen.getAllByText('Chỉ trò chuyện')).toHaveLength(2)
  await userEvent.click(screen.getByRole('button', { name: 'Bắt đầu' }))
  await waitFor(() => expect(onDone).toHaveBeenCalled())
})

test('model chưa thử xong hiện Đang thử', async () => {
  mountOb(fakeRpc({ onboarded: false, models: [] }))
  await toStep2()
  await userEvent.click(await screen.findByRole('button', { name: /^DeepSeek/ }))
  await userEvent.type(screen.getByLabelText('Khoá API'), 'sk-that')
  await userEvent.click(screen.getByRole('button', { name: 'Kết nối và bắt đầu' }))
  await screen.findByRole('heading', { name: 'Chọn model cho Aris' })
  expect(screen.getAllByText('Đang thử')).toHaveLength(2)
})

test('Codex khi chưa ghép máy: khối hướng dẫn, nút Ghép máy, liên kết tải app', async () => {
  mountOb(fakeRpc({ onboarded: false, models: [] }))
  await toStep2()
  await userEvent.click(await screen.findByRole('button', { name: /^Codex/ }))
  expect(screen.getByRole('heading', { level: 1, name: 'Codex' })).toBeTruthy()
  expect(screen.getByText('Chưa ghép máy nào')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Ghép máy' })).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Tải app aris' })).toBeTruthy()
})

test('Codex đã thấy trên máy: chọn model rồi Bắt đầu gọi finish với máy', async () => {
  const machineAgents = [{ agent: 'codex', computerId: 'may-1', machineName: 'MacBook', online: true, active: true, found: true, version: '0.160.0', versionTested: true, measured: true, accountType: 'chatgpt', planType: 'plus', rateLimits: null, policyBlocks: false, checkedAt: null, models: [{ id: 'gpt-5.6-codex', tokensThisMonth: 0, bots: [] }] }]
  const f = fakeRpc({ onboarded: false, models: [], machineAgents }); const onDone = mountOb(f)
  await toStep2()
  await userEvent.click(await screen.findByRole('button', { name: /^Codex/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Bắt đầu' }))
  await waitFor(() => expect(onDone).toHaveBeenCalledWith('b1'))
  expect(f.calls).toContainEqual(['onboarding.finish', { agent: 'codex', computerId: 'may-1', model: 'gpt-5.6-codex' }])
})

test('công ty đã có model: màn chọn có nhãn Chỉ trò chuyện, nút phụ dẫn tới bước chọn', async () => {
  const f = fakeRpc({ onboarded: false, models: [{ id: 'c1', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-flash', 'deepseek-v4-pro'], tools: { 'deepseek-flash': false, 'deepseek-v4-pro': true } }] }); mountOb(f)
  await toStep2()
  expect(await screen.findByRole('heading', { name: 'Chọn model cho Aris' })).toBeTruthy()
  expect(screen.getByText('Chỉ trò chuyện')).toBeTruthy()
  expect((screen.getByRole('radio', { name: /deepseek-v4-pro/ }) as HTMLInputElement).checked).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: 'Dùng gói hay khoá của tôi' }))
  expect(await screen.findByRole('heading', { name: 'Kết nối model' })).toBeTruthy()
})
