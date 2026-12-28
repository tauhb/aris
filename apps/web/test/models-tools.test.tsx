import { render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test, vi } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { Settings } from '../src/settings/Settings.tsx'
import { BotModels } from '../src/shell/BotModels.tsx'
import { ModelMenu } from '../src/shell/ModelMenu.tsx'
import { fakeRpc, type FakeData } from './fake-rpc.ts'

// Bản vẽ NC1: mỗi model có kết quả thử công cụ (Dùng được công cụ / Chỉ trò chuyện); model chỉ trò chuyện không bị khoá.
const BAD = 'Chỉ trò chuyện'
const CHAT = 'Chỉ trò chuyện' // nhãn ở menu chọn model: không khoá, chỉ báo
const CREDS: FakeData['models'] = [
  { id: 'c1', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-flash', 'deepseek-pro', 'deepseek-r1-distill-7b'], tools: { 'deepseek-flash': true, 'deepseek-pro': true, 'deepseek-r1-distill-7b': false } },
]
const wrap = (f: ReturnType<typeof fakeRpc>, ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)

test('Cài đặt → Models: từng model ghi Dùng được công cụ hay Chỉ trò chuyện; không còn câu nói model không làm model chính', async () => {
  wrap(fakeRpc({ models: CREDS }), <Settings section="models" onClose={() => {}} />)
  for (const b of await screen.findAllByRole('button', { name: /^Mở / })) await userEvent.click(b)
  expect((await screen.findAllByText('Dùng được công cụ')).length).toBe(2)
  expect(screen.getByText(BAD)).toBeTruthy()
  expect(document.querySelector('.tools-bad svg')).toBeTruthy()
  expect(document.querySelector('.models-tools-note')).toBeNull()
  expect(screen.queryByText(/không làm model chính/)).toBeNull()
})

test('menu model trên thanh trên: model chỉ trò chuyện có nhãn nhưng vẫn chọn được', async () => {
  const onChange = vi.fn()
  render(<ModelMenu creds={[{ id: 'c1', label: 'DeepSeek', baseUrl: null, models: ['deepseek-flash', 'deepseek-r1-distill-7b'], noTools: ['deepseek-r1-distill-7b'] }]} value="c1/deepseek-flash" onChange={onChange} onManage={() => {}} />)
  await userEvent.click(screen.getByRole('button', { name: /^Model:/ }))
  const chat = screen.getByRole('option', { name: /deepseek-r1-distill-7b/ }) as HTMLButtonElement
  expect(chat.disabled).toBe(false)
  expect(chat.textContent).toContain(CHAT)
  await userEvent.click(chat)
  expect(onChange).toHaveBeenCalledWith('c1', 'deepseek-r1-distill-7b')
})

test('menu theo chuỗi: model chỉ trò chuyện vẫn đưa lên làm model đầu được', async () => {
  const onChange = vi.fn()
  render(<ModelMenu creds={[{ id: 'c1', label: 'DeepSeek', baseUrl: null, models: ['deepseek-flash', 'deepseek-r1-distill-7b', 'deepseek-pro'], noTools: ['deepseek-r1-distill-7b'] }]}
    value="c1/deepseek-flash" chain={['c1/deepseek-flash', 'c1/deepseek-r1-distill-7b']} onChange={onChange} onManage={() => {}} />)
  await userEvent.click(screen.getByRole('button', { name: /^Model:/ }))
  expect((screen.getByRole('option', { name: /distill/ }) as HTMLButtonElement).disabled).toBe(false)
  expect((screen.getByRole('option', { name: /pro/ }) as HTMLButtonElement).disabled).toBe(false)
})

test('chuỗi model ở ngăn bot: dòng chỉ trò chuyện có nhãn trong dòng phụ; đứng đầu thì có cảnh báo và vẫn đổi được thứ tự', async () => {
  const row = (modelId: string) => ({ credentialId: 'c1', modelId, usable: true, label: 'DeepSeek', scope: 'org', restUntil: null, restKind: null, inUse: false, offLabel: null, planOwnerName: null, chatOnly: modelId.includes('distill') }) as never
  const f = fakeRpc({ models: CREDS, botModels: { b1: { chain: [row('deepseek-flash'), row('deepseek-r1-distill-7b')] } } })
  const { unmount } = wrap(f, <BotModels bot={{ id: 'b1', spaceId: 's1' }} readOnly={false} />)
  expect(await screen.findByText('Chỉ trò chuyện')).toBeTruthy()
  expect(document.querySelector('.finding.warn')).toBeNull()
  // Không còn khoá: đưa model chỉ trò chuyện lên đầu được.
  const up = screen.getByRole('button', { name: 'Đưa deepseek-r1-distill-7b lên' }) as HTMLButtonElement
  expect(up.disabled).toBe(false)
  await userEvent.click(up)
  expect(await screen.findByText('Bot cần công cụ để làm việc. deepseek-r1-distill-7b chỉ trò chuyện nên được xếp sau.')).toBeTruthy()
  unmount()

  wrap(fakeRpc({ models: CREDS, botModels: { b1: { chain: [] } } }), <BotModels bot={{ id: 'b1', spaceId: 's1' }} readOnly={false} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm model' }))
  expect((screen.getByRole('option', { name: /deepseek-r1-distill-7b/ }) as HTMLButtonElement).disabled).toBe(false)
})

test('Models: nút Kiểm lại hiện ở đầu thẻ nhà cung cấp (bản vẽ models-*); bấm thì gọi models.check và cập nhật kết quả thử gọi công cụ', async () => {
  const f = fakeRpc({ models: CREDS.map((c) => ({ ...c, tools: { ...c.tools } })), checkTools: { 'deepseek-r1-distill-7b': true } })
  wrap(f, <Settings section="models" onClose={() => {}} />)
  for (const b of await screen.findAllByRole('button', { name: /^Mở / })) await userEvent.click(b)
  expect(screen.getByText(BAD)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Kiểm lại' }))
  expect(f.calls).toContainEqual(['models.check', { credentialId: 'c1' }])
  await waitFor(() => expect(screen.queryByText(BAD)).toBeNull())
  expect(screen.getAllByText('Dùng được công cụ').length).toBe(3)
})

test('Models: nghỉ vì hết lượt thì tag "Hết lượt tới", mức dùng sắp hết thì "Gần hết"', async () => {
  const until = new Date(); until.setHours(15, 30, 0, 0); until.setTime(Math.max(until.getTime(), Date.now() + 3_600_000))
  const hm = `${String(until.getHours()).padStart(2, '0')}:${String(until.getMinutes()).padStart(2, '0')}`
  const planUsage = { shortPercent: 96, shortResetAt: Math.floor(Date.now() / 1000) + 3600, weekPercent: 40, weekResetAt: Math.floor(Date.now() / 1000) + 86400 }
  wrap(fakeRpc({ models: [{ id: 'c9', label: 'ChatGPT', baseUrl: null, models: ['gpt-5.6'], authKind: 'chatgpt', planUsage, restUntil: until, restKind: 'limit', nearLimit: true }] }), <Settings section="models" onClose={() => {}} />)
  const tag = await screen.findByText(new RegExp(`^Hết lượt tới ${hm}`))
  expect(tag.className).toContain('warn')
  expect(screen.queryByText('Hoạt động')).toBeNull()
  for (const b of await screen.findAllByRole('button', { name: /^Mở / })) await userEvent.click(b)
  const near = await screen.findByText('Gần hết')
  expect(near.className).toBe('near')
})
