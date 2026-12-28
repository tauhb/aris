import { render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { isDeepseekConn } from '../src/lib/providers.ts'
import { ModelMenu } from '../src/shell/ModelMenu.tsx'

const creds = [
  { id: 'ds', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', models: ['deepseek-flash', 'deepseek-v4-pro'], deepseek: true },
  { id: 'oa', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', models: ['gpt-5-mini'] },
]
const open = async () => userEvent.click(screen.getByRole('button', { name: /^Model:/ }))
const mount = (value: string, extra: Partial<Parameters<typeof ModelMenu>[0]> = {}) => {
  const onThinking = vi.fn(), onChange = vi.fn()
  render(<ModelMenu creds={creds} value={value} onChange={onChange} onManage={() => {}} thinking={null} onThinking={onThinking} {...extra} />)
  return { onThinking, onChange }
}

test('model của kết nối DeepSeek: có mục Suy luận với 4 mức, mặc định đang chọn', async () => {
  mount('ds/deepseek-flash')
  await open()
  const list = screen.getByRole('listbox', { name: 'Suy luận' })
  expect([...list.querySelectorAll('[role=option]')].map((e) => e.textContent)).toEqual(['Mặc định', 'Tắt', 'Cao', 'Tối đa'])
  expect(screen.getByRole('option', { name: 'Mặc định' }).getAttribute('aria-selected')).toBe('true')
  expect(screen.getByRole('option', { name: 'Cao' }).getAttribute('aria-selected')).toBe('false')
})

test('chọn mức lưu đúng giá trị (off, high, max, hoặc null cho Mặc định) và đóng menu', async () => {
  const { onThinking } = mount('ds/deepseek-flash', { thinking: 'high' })
  for (const [label, value] of [['Tắt', 'off'], ['Tối đa', 'max'], ['Mặc định', null]] as const) {
    await open()
    await userEvent.click(screen.getByRole('option', { name: label }))
    expect(onThinking).toHaveBeenLastCalledWith(value)
    expect(screen.queryByRole('listbox', { name: 'Suy luận' })).toBeNull()
  }
  // Chọn lại mức đang có thì không lưu lại.
  await open()
  onThinking.mockClear()
  await userEvent.click(screen.getByRole('option', { name: 'Cao' }))
  expect(onThinking).not.toHaveBeenCalled()
})

test('mức đang lưu được đánh dấu', async () => {
  mount('ds/deepseek-flash', { thinking: 'max' })
  await open()
  expect(screen.getByRole('option', { name: 'Tối đa' }).getAttribute('aria-selected')).toBe('true')
  expect(screen.getByRole('option', { name: 'Mặc định' }).getAttribute('aria-selected')).toBe('false')
})

test('model không thuộc kết nối DeepSeek: không có mục Suy luận', async () => {
  mount('oa/gpt-5-mini', { thinking: 'high' })
  await open()
  expect(screen.queryByText('Suy luận')).toBeNull()
  expect(screen.queryByRole('listbox', { name: 'Suy luận' })).toBeNull()
})

test('chưa chọn model hoặc không có onThinking: không có mục Suy luận', async () => {
  mount('')
  await userEvent.click(screen.getByRole('button', { name: 'Chọn model' }))
  expect(screen.queryByText('Suy luận')).toBeNull()
})

test('đổi model không đụng mức đã nhớ: onChange chỉ mang kết nối và model', async () => {
  const { onChange, onThinking } = mount('ds/deepseek-flash', { thinking: 'max' })
  await open()
  await userEvent.click(screen.getByRole('option', { name: 'gpt-5-mini' }))
  expect(onChange).toHaveBeenCalledWith('oa', 'gpt-5-mini')
  expect(onThinking).not.toHaveBeenCalled()
})

test('chỉ api.deepseek.com đúng tên miền mới là DeepSeek', () => {
  expect(isDeepseekConn('https://api.deepseek.com')).toBe(true)
  expect(isDeepseekConn('https://api.deepseek.com/v1')).toBe(true)
  expect(isDeepseekConn('https://api.deepseek.com.evil.vn')).toBe(false)
  expect(isDeepseekConn('https://evil-api.deepseek.com')).toBe(false)
  expect(isDeepseekConn('https://openrouter.ai/api/v1')).toBe(false)
  expect(isDeepseekConn('http://localhost:11434')).toBe(false)
  expect(isDeepseekConn('không phải url')).toBe(false)
})

test('model riêng: chia hai nhóm; đúng space mới chọn được; công ty tắt thì ẩn và nút báo đã tắt', async () => {
  const creds = [
    { id: 'c1', label: 'DeepSeek', baseUrl: null, models: ['deepseek-flash'], scope: 'org' as const, spaceId: null, active: true },
    { id: 'p1', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', models: ['x/y'], scope: 'personal' as const, spaceId: 's-ha', active: true },
  ]
  const { rerender } = render(<ModelMenu creds={creds} spaceId="s-ha" value="c1/deepseek-flash" onChange={() => {}} onManage={() => {}} />)
  await userEvent.click(screen.getByRole('button', { name: /^Model:/ }))
  expect(screen.getByText('Của công ty')).toBeTruthy()
  expect(screen.getByRole('option', { name: 'x/y' })).toBeTruthy()
  rerender(<ModelMenu creds={creds} spaceId="s-chung" shared value="c1/deepseek-flash" onChange={() => {}} onManage={() => {}} />)
  expect(screen.queryByRole('option', { name: 'x/y' })).toBeNull()
  expect(screen.getByText('Space chung chỉ dùng model của công ty.')).toBeTruthy()
  rerender(<ModelMenu creds={[creds[0]!, { ...creds[1]!, active: false }]} spaceId="s-ha" value="p1/x/y" onChange={() => {}} onManage={() => {}} />)
  expect(screen.queryByRole('option', { name: 'x/y' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Model: x/y' }).className).toContain('stopped')
})

const chainCreds = [
  { id: 'ds', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', models: ['deepseek-flash', 'deepseek-v4-pro'], deepseek: true },
  { id: 'oa', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', models: ['gpt-5-mini'] },
  { id: 'or', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', models: ['anthropic/claude-sonnet-5-5'] },
]
const mountChain = (chain: string[], extra: Partial<Parameters<typeof ModelMenu>[0]> = {}) => {
  const onChange = vi.fn(), onManage = vi.fn(), onThinking = vi.fn()
  render(<ModelMenu creds={chainCreds} value={chain[0] ?? ''} chain={chain} botName="Aris" onChange={onChange} onManage={onManage} thinking={null} onThinking={onThinking} {...extra} />)
  return { onChange, onManage, onThinking }
}
const namesIn = (label: string) => [...screen.getByRole('listbox', { name: label }).querySelectorAll('[role=option]')].map((e) => e.textContent)

test('có chain: nhóm "Chuỗi của Aris, theo thứ tự" có số thứ tự, model khác ở nhóm "Model khác"', async () => {
  const { onChange } = mountChain(['ds/deepseek-flash', 'oa/gpt-5-mini', 'ds/deepseek-v4-pro'])
  await open()
  expect(screen.getByText('Chuỗi của Aris, theo thứ tự')).toBeTruthy()
  const ranks = [...screen.getByRole('listbox', { name: 'Chuỗi của Aris' }).querySelectorAll('.rank')].map((e) => e.textContent)
  expect(ranks).toEqual(['1', '2', '3'])
  expect(namesIn('Chuỗi của Aris')).toEqual(['1deepseek-flash', '2gpt-5-mini', '3deepseek-v4-pro'])
  // Tên rút gọn bỏ tiền tố hãng; số thứ tự không nằm trong tên truy cập.
  expect(screen.getByText('Model khác')).toBeTruthy()
  expect(namesIn('Model khác')).toEqual(['claude-sonnet-5-5'])
  expect(screen.getByRole('option', { name: 'deepseek-flash' }).getAttribute('aria-selected')).toBe('true')
  expect(screen.getByRole('option', { name: 'gpt-5-mini' }).getAttribute('aria-selected')).toBe('false')
  await userEvent.click(screen.getByRole('option', { name: 'claude-sonnet-5-5' }))
  expect(onChange).toHaveBeenCalledWith('or', 'anthropic/claude-sonnet-5-5')
})

test('có chain: chọn model trong chuỗi gọi onChange; chọn lại model đầu thì không', async () => {
  const { onChange } = mountChain(['ds/deepseek-flash', 'oa/gpt-5-mini'])
  await open()
  await userEvent.click(screen.getByRole('option', { name: 'deepseek-flash' }))
  expect(onChange).not.toHaveBeenCalled()
  await open()
  await userEvent.click(screen.getByRole('option', { name: 'gpt-5-mini' }))
  expect(onChange).toHaveBeenCalledWith('oa', 'gpt-5-mini')
})

test('chain đủ mọi model: không có nhóm "Model khác"', async () => {
  mountChain(['ds/deepseek-flash', 'ds/deepseek-v4-pro', 'oa/gpt-5-mini', 'or/anthropic/claude-sonnet-5-5'])
  await open()
  expect(screen.queryByText('Model khác')).toBeNull()
})

test('chain một model: giữ cách nhóm cũ, không có nhãn chuỗi', async () => {
  mountChain(['ds/deepseek-flash'])
  await open()
  expect(screen.queryByText(/^Chuỗi của/)).toBeNull()
  expect(screen.queryByText('Model khác')).toBeNull()
  // Nhóm theo nhà cung cấp như trước, tên model còn nguyên tiền tố hãng.
  expect(screen.getByText('OpenRouter')).toBeTruthy()
  expect(screen.getByRole('option', { name: 'anthropic/claude-sonnet-5-5' })).toBeTruthy()
  expect(document.querySelector('.rank')).toBeNull()
})

test('mục Suy luận và Quản lý model giữ nguyên khi có chain', async () => {
  const { onManage, onThinking } = mountChain(['ds/deepseek-flash', 'oa/gpt-5-mini'])
  await open()
  expect(namesIn('Suy luận')).toEqual(['Mặc định', 'Tắt', 'Cao', 'Tối đa'])
  await userEvent.click(screen.getByRole('option', { name: 'Cao' }))
  expect(onThinking).toHaveBeenCalledWith('high')
  await open()
  await userEvent.click(screen.getByRole('button', { name: 'Quản lý model' }))
  expect(onManage).toHaveBeenCalled()
})

test('chain mà model đầu không phải DeepSeek: không có mục Suy luận', async () => {
  mountChain(['oa/gpt-5-mini', 'ds/deepseek-flash'])
  await open()
  expect(screen.queryByRole('listbox', { name: 'Suy luận' })).toBeNull()
})

test('nút model hiện tên model đầu của chuỗi, không hiện tiền tố hãng', () => {
  mountChain(['or/anthropic/claude-sonnet-5-5', 'ds/deepseek-flash'])
  const btn = screen.getByRole('button', { name: 'Model: claude-sonnet-5-5' })
  expect(btn.textContent).toBe('claude-sonnet-5-5')
})

test('nút model chỉ tô cảnh báo khi cả chuỗi bị tắt, còn model khác dùng được thì không', () => {
  const off = chainCreds.map((c) => (c.id === 'or' ? { ...c, active: false } : { ...c, active: true }))
  const { rerender } = render(<ModelMenu creds={off} value="or/anthropic/claude-sonnet-5-5" chain={['or/anthropic/claude-sonnet-5-5', 'oa/gpt-5-mini']} onChange={() => {}} onManage={() => {}} />)
  expect(screen.getByRole('button', { name: /^Model:/ }).className).not.toContain('stopped')
  rerender(<ModelMenu creds={off.map((c) => ({ ...c, active: false }))} value="or/anthropic/claude-sonnet-5-5" chain={['or/anthropic/claude-sonnet-5-5', 'oa/gpt-5-mini']} onChange={() => {}} onManage={() => {}} />)
  expect(screen.getByRole('button', { name: /^Model:/ }).className).toContain('stopped')
})

const opt = (model: string, computerId = 'may1', machineName = 'MacBook') => ({ agent: 'codex' as const, computerId, machineName, model })

test('mỗi CLI một nhóm Trên máy này, chọn thì gọi onAgent', async () => {
  const onAgent = vi.fn()
  mount('ds/deepseek-flash', { agentOptions: [opt('gpt-6.1-sol'), opt('gpt-6-luna'), { ...opt('sonnet'), agent: 'claude' as const }], onAgent })
  await open()
  expect(within(screen.getByRole('listbox', { name: 'Trên máy này · Codex' })).getAllByRole('option')).toHaveLength(2)
  expect(within(screen.getByRole('listbox', { name: 'Trên máy này · Claude Code' })).getByRole('option', { name: /sonnet/ })).toBeTruthy()
  expect(screen.queryByText(/Trên MacBook/)).toBeNull()
  await userEvent.click(screen.getByRole('option', { name: /gpt-6-luna/ }))
  expect(onAgent).toHaveBeenCalledWith(opt('gpt-6-luna'))
})

test('bot đang chạy bằng Codex: nút hiện model trên máy, dấu chọn đúng dòng, không có Suy luận', async () => {
  const onAgent = vi.fn()
  mount('', { agent: { agent: 'codex', computerId: 'may1', model: 'gpt-6.1-sol' }, agentOptions: [opt('gpt-6.1-sol'), opt('gpt-6-luna')], onAgent })
  await userEvent.click(screen.getByRole('button', { name: 'Model: gpt-6.1-sol' }))
  expect(screen.getByRole('option', { name: /gpt-6\.1-sol/ }).getAttribute('aria-selected')).toBe('true')
  expect(screen.queryByRole('listbox', { name: 'Suy luận' })).toBeNull()
  await userEvent.click(screen.getByRole('option', { name: /gpt-6\.1-sol/ }))
  expect(onAgent).not.toHaveBeenCalled()
})

test('hai máy thì ghi tên máy thay cho máy này', async () => {
  mount('ds/deepseek-flash', { agentOptions: [opt('a'), opt('b', 'may2', 'VPS An Phát')] })
  await open()
  expect(screen.getByText('Trên máy của bạn · Codex')).toBeTruthy()
  expect(screen.getByText('Trên VPS An Phát')).toBeTruthy()
  expect(screen.getByText('Trên MacBook')).toBeTruthy()
})
