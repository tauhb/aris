import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { fmtUntil } from '../src/lib/time.ts'
import { BotModels } from '../src/shell/BotModels.tsx'
import { fakeRpc, type FakeData } from './fake-rpc.ts'

const FLASH = { credentialId: 'c1', modelId: 'deepseek-flash' }
const MINI = { credentialId: 'c2', modelId: 'gpt-5-mini' }
const PRO = { credentialId: 'c1', modelId: 'deepseek-v4-pro' }
const SONNET = { credentialId: 'c3', modelId: 'anthropic/claude-sonnet-5-5' }

const row = (e: { credentialId: string | null; modelId: string }, over: Record<string, unknown> = {}) => {
  const label = ({ c1: 'DeepSeek', c2: 'OpenAI', c3: 'OpenRouter' } as Record<string, string>)[e.credentialId ?? ''] ?? null
  return { ...e, usable: true, label, scope: e.credentialId === 'c3' ? 'personal' : 'org', restUntil: null, restKind: null, inUse: false, offLabel: null, planOwnerName: null, ...over } as never
}
const CREDS: FakeData['models'] = [
  { id: 'c1', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-flash', 'deepseek-v4-pro'] },
  { id: 'c2', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', models: ['gpt-5-mini', 'gpt-5'] },
  { id: 'c3', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', models: ['anthropic/claude-sonnet-5-5'], scope: 'personal', spaceId: 's1' },
]
const mount = (chain = [row(FLASH), row(MINI), row(PRO)], over: Partial<FakeData> = {}, readOnly = false) => {
  const f = fakeRpc({ models: CREDS, botModels: { b1: { chain } }, ...over })
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}><BotModels bot={{ id: 'b1', spaceId: 's1' }} readOnly={readOnly} /></RpcContext.Provider></QueryClientProvider>)
  return f
}
const rowNames = () => [...document.querySelectorAll('.chain-row .chain-name')].map((e) => e.textContent)
const setCalls = (f: ReturnType<typeof fakeRpc>) => f.calls.filter(([k]) => k === 'bots.setModels')

test('hiện theo thứ tự, số đếm "3 / 5", câu giải thích đúng bản vẽ', async () => {
  mount()
  expect(await screen.findByText('3 / 5')).toBeTruthy()
  expect(screen.getByText('Model đầu được dùng trước. Lỗi thì tự chuyển xuống model tiếp theo.')).toBeTruthy()
  expect(rowNames()).toEqual(['deepseek-flash', 'gpt-5-mini', 'deepseek-v4-pro'])
  expect([...document.querySelectorAll('.chain-rank')].map((e) => e.textContent)).toEqual(['1', '2', '3'])
  expect([...document.querySelectorAll('.chain-sub')].map((e) => e.textContent)).toEqual(['DeepSeek · Của công ty', 'OpenAI · Của công ty', 'DeepSeek · Của công ty'])
  // Mỗi dòng có logo nhà cung cấp.
  expect(document.querySelectorAll('.chain-row .prov-logo')).toHaveLength(3)
})

test('tên dài hiện đầy đủ trong title, dòng của bạn ghi "Của bạn"', async () => {
  mount([row(SONNET)])
  const name = await screen.findByText('anthropic/claude-sonnet-5-5')
  expect(name.getAttribute('title')).toBe('anthropic/claude-sonnet-5-5')
  expect(screen.getByText('OpenRouter · Của bạn')).toBeTruthy()
})

test('Lên ở dòng 2: gọi setModels với thứ tự mới', async () => {
  const f = mount()
  await userEvent.click(await screen.findByRole('button', { name: 'Đưa gpt-5-mini lên' }))
  await waitFor(() => expect(f.calls).toContainEqual(['bots.setModels', { id: 'b1', chain: [MINI, FLASH, PRO] }]))
  // Danh sách đổi theo ngay, không chờ lần đọc lại.
  await waitFor(() => expect(rowNames()).toEqual(['gpt-5-mini', 'deepseek-flash', 'deepseek-v4-pro']))
})

test('Xuống ở dòng 1: gọi setModels với thứ tự mới', async () => {
  const f = mount()
  await userEvent.click(await screen.findByRole('button', { name: 'Đưa deepseek-flash xuống' }))
  await waitFor(() => expect(f.calls).toContainEqual(['bots.setModels', { id: 'b1', chain: [MINI, FLASH, PRO] }]))
})

test('dòng đầu không có Lên, dòng cuối không có Xuống, chỉ còn một model thì không có Bỏ', async () => {
  mount()
  const btn = async (name: string) => (await screen.findByRole('button', { name })) as HTMLButtonElement
  expect((await btn('Đưa deepseek-flash lên')).disabled).toBe(true)
  expect((await btn('Đưa deepseek-flash xuống')).disabled).toBe(false)
  expect((await btn('Đưa deepseek-v4-pro xuống')).disabled).toBe(true)
  expect((await btn('Đưa deepseek-v4-pro lên')).disabled).toBe(false)
  expect((await btn('Bỏ gpt-5-mini')).disabled).toBe(false)
})

test('chỉ một model: Lên, Xuống và Bỏ đều khoá', async () => {
  mount([row(FLASH)])
  for (const name of ['Đưa deepseek-flash lên', 'Đưa deepseek-flash xuống', 'Bỏ deepseek-flash']) expect(((await screen.findByRole('button', { name })) as HTMLButtonElement).disabled).toBe(true)
})

test('Bỏ một dòng: gửi chuỗi không có dòng đó', async () => {
  const f = mount()
  await userEvent.click(await screen.findByRole('button', { name: 'Bỏ gpt-5-mini' }))
  await waitFor(() => expect(f.calls).toContainEqual(['bots.setModels', { id: 'b1', chain: [FLASH, PRO] }]))
  await waitFor(() => expect(screen.getByText('2 / 5')).toBeTruthy())
})

test('Bỏ dòng đã Không khả dụng: gửi chuỗi không có dòng đó', async () => {
  const gone = row({ credentialId: null, modelId: 'qwen-max' }, { usable: false, label: null, scope: null })
  const f = mount([row(FLASH), gone, row(MINI)])
  expect(await screen.findByText('Không khả dụng. Nhà cung cấp đã bị xoá')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Bỏ qwen-max' }))
  await waitFor(() => expect(f.calls).toContainEqual(['bots.setModels', { id: 'b1', chain: [FLASH, MINI] }]))
})

const GONE = { credentialId: null, modelId: 'qwen-max' }
const goneRow = () => row(GONE, { usable: false, label: null, scope: null })

test('đổi chỗ khi có dòng nhà cung cấp đã xoá: dòng đó giữ nguyên trong chuỗi gửi đi', async () => {
  const f = mount([row(FLASH), goneRow(), row(MINI)])
  await userEvent.click(await screen.findByRole('button', { name: 'Đưa gpt-5-mini lên' }))
  await waitFor(() => expect(setCalls(f)).toEqual([['bots.setModels', { id: 'b1', chain: [FLASH, MINI, GONE] }]]))
  await waitFor(() => expect(rowNames()).toEqual(['deepseek-flash', 'gpt-5-mini', 'qwen-max']))
})

test('dòng đã xoá không lên được vị trí đầu: nút Lên của nó và nút Xuống của dòng đầu đều khoá', async () => {
  mount([row(FLASH), goneRow(), row(MINI)])
  expect(((await screen.findByRole('button', { name: 'Đưa qwen-max lên' })) as HTMLButtonElement).disabled).toBe(true)
  expect((screen.getByRole('button', { name: 'Đưa deepseek-flash xuống' }) as HTMLButtonElement).disabled).toBe(true)
  expect((screen.getByRole('button', { name: 'Đưa qwen-max xuống' }) as HTMLButtonElement).disabled).toBe(false)
})

test('Bỏ model đầu khi dòng kế là dòng đã xoá: model còn dùng được lên đầu', async () => {
  const f = mount([row(FLASH), goneRow(), row(MINI)])
  await userEvent.click(await screen.findByRole('button', { name: 'Bỏ deepseek-flash' }))
  await waitFor(() => expect(setCalls(f)).toEqual([['bots.setModels', { id: 'b1', chain: [MINI, GONE] }]]))
})

test('Thêm model khi chuỗi chỉ còn dòng đã xoá: model mới đứng đầu', async () => {
  const f = mount([goneRow()])
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm model' }))
  await userEvent.click(await screen.findByRole('option', { name: 'gpt-5' }))
  await waitFor(() => expect(setCalls(f)).toEqual([['bots.setModels', { id: 'b1', chain: [{ credentialId: 'c2', modelId: 'gpt-5' }, GONE] }]]))
})

test('nghỉ vì khoá hỏng và nghỉ vì hết lượt có câu khác nhau', async () => {
  const at = (() => { const d = new Date(); d.setHours(15, 20, 0, 0); return d })()
  mount([row(FLASH, { restUntil: at, restKind: 'auth' }), row(MINI, { restUntil: at, restKind: 'limit' })])
  expect(await screen.findByText('Khoá không còn hiệu lực')).toBeTruthy()
  expect(screen.getByText('Hết lượt tới 15:20')).toBeTruthy()
})

test('chỉ còn một model gửi được: không Bỏ được model đó dù còn dòng đã xoá', async () => {
  const gone = row({ credentialId: null, modelId: 'qwen-max' }, { usable: false, label: null, scope: null })
  mount([row(FLASH), gone])
  expect(((await screen.findByRole('button', { name: 'Bỏ deepseek-flash' })) as HTMLButtonElement).disabled).toBe(true)
  expect(((await screen.findByRole('button', { name: 'Bỏ qwen-max' })) as HTMLButtonElement).disabled).toBe(false)
})

test('Thêm model: menu chỉ có model space dùng được và chưa nằm trong chuỗi', async () => {
  const models: FakeData['models'] = [
    ...CREDS,
    { id: 'c4', label: 'Của người khác', baseUrl: null, models: ['khac-1'], scope: 'personal', spaceId: 's9' },
    { id: 'c5', label: 'Bị tắt', baseUrl: null, models: ['tat-1'], scope: 'personal', spaceId: 's1', active: false },
  ]
  const f = mount([row(FLASH)], { models })
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm model' }))
  const list = await screen.findByRole('listbox', { name: 'Thêm model' })
  expect(within(list).getAllByRole('option').map((o) => o.textContent)).toEqual(['deepseek-v4-pro', 'gpt-5-mini', 'gpt-5', 'anthropic/claude-sonnet-5-5'])
  await userEvent.click(within(list).getByRole('option', { name: 'gpt-5' }))
  await waitFor(() => expect(f.calls).toContainEqual(['bots.setModels', { id: 'b1', chain: [FLASH, { credentialId: 'c2', modelId: 'gpt-5' }] }]))
  // Chọn xong thì menu đóng và dòng mới hiện cuối chuỗi.
  await waitFor(() => expect(screen.queryByRole('listbox', { name: 'Thêm model' })).toBeNull())
  await waitFor(() => expect(rowNames()).toEqual(['deepseek-flash', 'gpt-5']))
})

test('đủ 5 model: mất nút Thêm model, hiện "Đã đủ 5 model. Bỏ một model để thêm model khác."', async () => {
  mount([row(FLASH), row(MINI), row(PRO), row({ credentialId: 'c2', modelId: 'gpt-5' }), row(SONNET)])
  expect(await screen.findByText('5 / 5')).toBeTruthy()
  expect(screen.getByText('Đã đủ 5 model. Bỏ một model để thêm model khác.')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Thêm model' })).toBeNull()
})

test('ít hơn 5 model: không có câu "Đã đủ 5 model"', async () => {
  mount()
  await screen.findByText('3 / 5')
  expect(screen.queryByText(/Đã đủ 5 model/)).toBeNull()
  expect(screen.getByRole('button', { name: 'Thêm model' })).toBeTruthy()
})

test.each([
  [{ offLabel: 'OpenRouter', usable: false }, 'Công ty đã tắt OpenRouter', 'warn'],
  [{ inUse: true }, 'DeepSeek · Đang dùng', 'ok'],
  [{ usable: false, credentialId: null, label: null, scope: null }, 'Không khả dụng. Nhà cung cấp đã bị xoá', 'bad'],
])('trạng thái %j hiện "%s"', async (patch, text, tone) => {
  mount([row(FLASH, patch), row(MINI)])
  const sub = (await screen.findByText(text)) as HTMLElement
  expect(sub.className).toContain('chain-sub')
  expect(sub.className).toContain(tone)
  // Các dòng khác không bị ảnh hưởng.
  expect(screen.getByText('OpenAI · Của công ty').className).not.toMatch(/warn|ok|bad/)
})

test('trạng thái ưu tiên từ trên xuống: đã xoá hơn công ty tắt hơn hết lượt hơn đang dùng', async () => {
  const at = (() => { const d = new Date(); d.setHours(15, 20, 0, 0); return d })()
  mount([
    row({ credentialId: null, modelId: 'a' }, { usable: false, offLabel: 'X', restUntil: at, inUse: true, label: null, scope: null }),
    row(FLASH, { offLabel: 'DeepSeek', restUntil: at, inUse: true }),
    row(MINI, { restUntil: at, inUse: true }),
    row(PRO, { inUse: true }),
  ])
  await screen.findByText('4 / 5')
  expect([...document.querySelectorAll('.chain-sub')].map((e) => e.textContent)).toEqual([
    'Không khả dụng. Nhà cung cấp đã bị xoá', 'Công ty đã tắt DeepSeek', 'Hết lượt tới 15:20', 'DeepSeek · Đang dùng',
  ])
})

test('đang nghỉ: "Hết lượt tới 15:20" theo giờ máy người dùng', async () => {
  // Giờ dựng theo múi giờ máy nên kết quả không phụ thuộc máy chạy test ở đâu.
  mount([row(FLASH, { restUntil: (() => { const d = new Date(); d.setHours(15, 20, 0, 0); return d })() }), row(MINI)])
  const sub = await screen.findByText('Hết lượt tới 15:20')
  expect(sub.className).toContain('warn')
})

test('giờ thử lại một chữ số được thêm số 0: 09:05', async () => {
  mount([row(FLASH, { restUntil: (() => { const d = new Date(); d.setHours(9, 5, 0, 0); return d })() })])
  expect(await screen.findByText('Hết lượt tới 09:05')).toBeTruthy()
})

test('readOnly: không có nút nào, vẫn thấy thứ tự', async () => {
  mount(undefined, {}, true)
  expect(await screen.findByText('3 / 5')).toBeTruthy()
  expect(rowNames()).toEqual(['deepseek-flash', 'gpt-5-mini', 'deepseek-v4-pro'])
  const sec = screen.getByRole('region', { name: /Model/ })
  expect(within(sec).queryAllByRole('button').map((b) => b.textContent)).toEqual(['Model'])
})

test('canEdit false từ máy chủ: cũng không có nút sửa', async () => {
  mount(undefined, { botModels: { b1: { canEdit: false, chain: [row(FLASH), row(MINI)] } } })
  expect(await screen.findByText('2 / 5')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Đưa|Bỏ|Thêm/ })).toBeNull()
})

test('setModels lỗi: giữ thứ tự cũ, hiện lỗi trong khối', async () => {
  const f = mount(undefined, { setModelsError: new Error('Model này không dùng được cho bot này.') })
  await userEvent.click(await screen.findByRole('button', { name: 'Đưa gpt-5-mini lên' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Model này không dùng được cho bot này.')
  expect(rowNames()).toEqual(['deepseek-flash', 'gpt-5-mini', 'deepseek-v4-pro'])
  expect(setCalls(f)).toHaveLength(1)
  // Thử lại thành công thì lỗi biến mất.
  f.data.setModelsError = undefined
  await userEvent.click(screen.getByRole('button', { name: 'Đưa gpt-5-mini lên' }))
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  await waitFor(() => expect(rowNames()).toEqual(['gpt-5-mini', 'deepseek-flash', 'deepseek-v4-pro']))
})

test('bots.models chưa trả về: không có Thêm model, Đưa lên, Đưa xuống, Bỏ; không đếm "0 / 5"', async () => {
  const f = mount(undefined, { modelsPending: true })
  await new Promise((r) => setTimeout(r, 30))
  expect(screen.queryByRole('button', { name: /Thêm model|Đưa|Bỏ/ })).toBeNull()
  expect(screen.queryByText(/\/ 5/)).toBeNull()
  expect(setCalls(f)).toHaveLength(0)
})

test('bots.models lỗi: báo lỗi ngắn trong khối, không có nút sửa và không có "0 / 5"', async () => {
  const f = mount(undefined, { modelsError: new Error('Mất kết nối') })
  expect((await screen.findByRole('alert')).textContent).toBe('Không đọc được danh sách model. Mở lại ngăn để thử lại.')
  expect(screen.queryByRole('button', { name: /Thêm model|Đưa|Bỏ/ })).toBeNull()
  expect(screen.queryByText(/\/ 5/)).toBeNull()
  expect(setCalls(f)).toHaveLength(0)
})

test('hai lần đổi chỗ liên tiếp: lần lưu sau chứa kết quả lần trước, hai lần không chạy song song, màn cuối là lần đổi sau', async () => {
  const f = mount(undefined, { setModelsDelay: 40 })
  await userEvent.click(await screen.findByRole('button', { name: 'Đưa gpt-5-mini lên' }))
  // Lần bấm thứ hai tính trên thứ tự đang thấy sau lần đầu, dù lần lưu đầu chưa xong.
  expect(rowNames()).toEqual(['gpt-5-mini', 'deepseek-flash', 'deepseek-v4-pro'])
  await userEvent.click(screen.getByRole('button', { name: 'Đưa deepseek-v4-pro lên' }))
  expect(rowNames()).toEqual(['gpt-5-mini', 'deepseek-v4-pro', 'deepseek-flash'])
  await waitFor(() => expect(setCalls(f)).toHaveLength(2))
  expect(setCalls(f).map(([, v]) => (v as { chain: unknown }).chain)).toEqual([[MINI, FLASH, PRO], [MINI, PRO, FLASH]])
  await waitFor(() => expect(f.data.botModels.b1!.chain.map((r) => r.modelId)).toEqual(['gpt-5-mini', 'deepseek-v4-pro', 'deepseek-flash']))
  await new Promise((r) => setTimeout(r, 60))
  expect(f.data.setModelsPeak).toBe(1)
  expect(rowNames()).toEqual(['gpt-5-mini', 'deepseek-v4-pro', 'deepseek-flash'])
})

test('chỉ còn dòng nhà cung cấp đã xoá: Lên và Xuống khoá như Bỏ', async () => {
  const gone = (m: string) => row({ credentialId: null, modelId: m }, { usable: false, label: null, scope: null })
  mount([gone('a'), gone('b')])
  await screen.findByText('2 / 5')
  for (const name of ['Đưa a xuống', 'Đưa b lên', 'Bỏ a', 'Bỏ b']) expect(((await screen.findByRole('button', { name })) as HTMLButtonElement).disabled).toBe(true)
})

test('nhà cung cấp còn nhưng model không dùng được, không có offLabel: "Không khả dụng" màu đỏ, sau câu của công ty tắt', async () => {
  mount([row(FLASH, { usable: false }), row(MINI, { usable: false, offLabel: 'OpenAI' })])
  const bad = await screen.findByText('Không khả dụng')
  expect(bad.className).toContain('bad')
  expect(screen.getByText('Công ty đã tắt OpenAI').className).toContain('warn')
})

const AGENT = { agent: 'codex', computerId: 'may1', machineName: 'MacBook', online: true, active: true, found: true, version: '0.160.0', versionTested: true, measured: true, accountType: 'chatgpt', planType: 'plus', rateLimits: null, policyBlocks: false, checkedAt: null, models: [{ id: 'gpt-6.1-sol', tokensThisMonth: 0, bots: [] }, { id: 'gpt-6-luna', tokensThisMonth: 0, bots: [] }] }
const mountCodex = (bot: Record<string, unknown>, over: Partial<FakeData> = {}) => {
  const f = fakeRpc({ models: CREDS, botModels: { b1: { chain: [] } }, machineAgents: [AGENT], spaces: [{ id: 's1', name: 'Cá nhân', isPersonal: true }] as never, ...over })
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}><BotModels bot={{ id: 'b1', spaceId: 's1', ...bot }} readOnly={false} /></RpcContext.Provider></QueryClientProvider>)
  return f
}

test('bot chạy bằng Codex: ẩn chuỗi và nói rõ vì sao, Đổi model chọn được cả hai loại', async () => {
  const f = mountCodex({ engine: 'agent', agent: 'codex', agentComputerId: 'may1', agentModel: 'gpt-6.1-sol' })
  expect(await screen.findByText('gpt-6.1-sol')).toBeTruthy()
  expect(await screen.findByText('Chạy bằng Codex trên máy này')).toBeTruthy()
  expect(screen.getByText(/không có model dự phòng/)).toBeTruthy()
  expect(screen.getByText(/lịch việc và các tool khác của Aris chưa dùng được/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Thêm model/ })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Đổi model' }))
  const menu = screen.getByRole('listbox', { name: 'Đổi model' })
  await waitFor(() => expect(within(menu).getByRole('option', { name: /gpt-6-luna/ })).toBeTruthy())
  expect(within(menu).queryByRole('option', { name: /gpt-6\.1-sol/ })).toBeNull()
  await userEvent.click(within(menu).getByRole('option', { name: /gpt-6-luna/ }))
  await waitFor(() => expect(f.calls).toContainEqual(['bots.setAgentModel', { id: 'b1', agent: 'codex', computerId: 'may1', model: 'gpt-6-luna' }]))
})

test('bot chạy bằng Codex đổi sang model thường thì gửi chuỗi một model', async () => {
  const f = mountCodex({ engine: 'agent', agent: 'codex', agentComputerId: 'may1', agentModel: 'gpt-6.1-sol' })
  await userEvent.click(await screen.findByRole('button', { name: 'Đổi model' }))
  await userEvent.click(await screen.findByRole('option', { name: /deepseek-flash/ }))
  await waitFor(() => expect(f.calls).toContainEqual(['bots.setModels', { id: 'b1', chain: [{ credentialId: 'c1', modelId: 'deepseek-flash' }] }]))
})

test('bot thường ở space cá nhân: Thêm model có nhóm Trên máy này; space chung thì không', async () => {
  const f = mountCodex({})
  await userEvent.click(await screen.findByRole('button', { name: /Thêm model/ }))
  await userEvent.click(await screen.findByRole('option', { name: /gpt-6-luna/ }))
  await waitFor(() => expect(f.calls).toContainEqual(['bots.setAgentModel', { id: 'b1', agent: 'codex', computerId: 'may1', model: 'gpt-6-luna' }]))
})

test('space không cá nhân không có model trên máy', async () => {
  mountCodex({}, { spaces: [{ id: 's1', name: 'Chung', isPersonal: false }] as never })
  await userEvent.click(await screen.findByRole('button', { name: /Thêm model/ }))
  await screen.findByRole('option', { name: /deepseek-flash/ }).catch(() => {})
  expect(screen.queryByText('Trên máy này')).toBeNull()
})

test('dòng phụ có trạng thái: Đang dùng, Hết lượt tới giờ, Chỉ trò chuyện', async () => {
  const until = new Date(Date.now() + 2 * 3_600_000)
  mount([row(FLASH, { inUse: true }), row(MINI, { restUntil: until, restKind: 'limit' }), row(PRO, { chatOnly: true })])
  await screen.findByText('3 / 5')
  expect([...document.querySelectorAll('.chain-sub')].map((e) => e.textContent)).toEqual([
    'DeepSeek · Đang dùng', `Hết lượt tới ${fmtUntil(until)}`, 'Chỉ trò chuyện',
  ])
  expect(document.querySelector('.finding.warn')).toBeNull()
})

test('model đầu chỉ trò chuyện thì có cảnh báo xếp sau', async () => {
  mount([row(FLASH, { chatOnly: true }), row(MINI)])
  expect(await screen.findByText('Bot cần công cụ để làm việc. deepseek-flash chỉ trò chuyện nên được xếp sau.')).toBeTruthy()
})
