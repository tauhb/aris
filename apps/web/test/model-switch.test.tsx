import { render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { emptyThread } from '../src/chat/reducer.ts'
import { Transcript } from '../src/shell/Transcript.tsx'
import { fmtUntil } from '../src/lib/time.ts'
import { switchSentence } from '../src/shell/ModelSwitchLine.tsx'

test.each([
  [[{ kind: 'limit', name: 'deepseek-flash' }], 'vì deepseek-flash hết lượt.'],
  [[{ kind: 'timeout', name: 'gpt-5-mini' }], 'vì gpt-5-mini không phản hồi.'],
  [[{ kind: 'error', name: 'gpt-5-mini' }], 'vì gpt-5-mini không phản hồi.'],
  [[{ kind: 'auth', name: 'gpt-5-mini' }], 'vì khoá của gpt-5-mini không còn hiệu lực.'],
  [[{ kind: 'off', name: 'OpenRouter' }, { kind: 'limit', name: 'deepseek-flash' }], 'vì công ty đã tắt OpenRouter và deepseek-flash hết lượt.'],
  [[{ kind: 'unpriced', name: 'kimi-k3' }], 'vì kimi-k3 chưa có giá.'],
] as const)('switchSentence %j', (causes, text) => {
  expect(switchSentence({ causes: [...causes], noImage: false })).toBe(text)
})

test('noImage: thêm "Model này không xem được ảnh bạn gửi."', () => {
  expect(switchSentence({ causes: [{ kind: 'timeout', name: 'gpt-5-mini' }], noImage: true })).toBe('vì gpt-5-mini không phản hồi. Model này không xem được ảnh bạn gửi.')
})

const card = (id: string, seq: number, c: Record<string, unknown>, createdAt = new Date()) => ({ id, seq, role: 'system' as const, runId: 'r1', blocks: [{ type: 'card' as const, card: c }], createdAt, replyToId: null, reactions: [], via: null, rating: null, authorId: null })
const creds = [
  { id: 'c1', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1' },
  { id: 'c2', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
]
const mount = (messages: ReturnType<typeof card>[], extra: Partial<Parameters<typeof Transcript>[0]['state']> = {}, props: Partial<Parameters<typeof Transcript>[0]> = {}) =>
  render(<Transcript botName="Aris" botMascot="aris" creds={creds} state={{ ...emptyThread, loaded: true, messages, ...extra }} {...props} />)
const failed = (failures: Array<Record<string, unknown>>) => card('f1', 2, { kind: 'model_failed', failures })

test('dòng chuyển model: tên model đậm, có giờ, không có nút trả lời hay thả cảm xúc', async () => {
  const at = new Date(); at.setHours(14, 18, 0, 0)
  const { container } = mount([card('s1', 2, { kind: 'model_switch', to: 'c2/gpt-5-mini', causes: [{ kind: 'limit', name: 'deepseek-flash' }], noImage: false }, at)])
  const line = container.querySelector('.ms-line') as HTMLElement
  expect(line.textContent).toContain('Đang dùng gpt-5-mini vì deepseek-flash hết lượt.')
  expect(line.querySelector('b')?.textContent).toBe('gpt-5-mini')
  expect(line.querySelector('time')?.textContent).toBe('14:18')
  // Logo của nhà cung cấp chứa model đang dùng.
  expect(line.querySelector('.prov-logo')?.getAttribute('title')).toBe('OpenAI')
  expect(container.querySelector('.msg-row')).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
})

test('dòng chuyển model: tên model bỏ tiền tố credential và tiền tố hãng; không thấy nhà cung cấp thì dùng icon máy chủ', () => {
  const { container } = mount([card('s1', 2, { kind: 'model_switch', to: 'gone/anthropic/claude-sonnet-5-5', causes: [{ kind: 'off', name: 'OpenRouter' }], noImage: true })])
  const line = container.querySelector('.ms-line') as HTMLElement
  expect(line.querySelector('b')?.textContent).toBe('claude-sonnet-5-5')
  expect(line.textContent).toContain('vì công ty đã tắt OpenRouter. Model này không xem được ảnh bạn gửi.')
  expect(line.querySelector('.prov-logo.custom')).toBeTruthy()
})

test('thẻ hết chuỗi: "Aris chưa trả lời được. Cả 3 model trong chuỗi đều lỗi." và lý do từng model', async () => {
  mount([failed([
    { model: 'c1/deepseek-flash', kind: 'limit' },
    { model: 'c2/gpt-5-mini', kind: 'timeout' },
    { model: 'c1/anthropic/deepseek-v4-pro', kind: 'auth' },
  ])])
  const alert = screen.getByRole('alert')
  expect(alert.textContent).toContain('Aris chưa trả lời được. Cả 3 model trong chuỗi đều lỗi.')
  const rows = [...alert.querySelectorAll('.fail-grid > *')].map((e) => e.textContent)
  expect(rows).toEqual(['deepseek-flash', 'Hết lượt', 'gpt-5-mini', 'Máy chủ không phản hồi', 'deepseek-v4-pro', 'Khoá không còn hiệu lực'])
})

test('thẻ hết chuỗi: model bị công ty tắt không nằm trong danh sách và không tính vào số model', () => {
  mount([failed([
    { model: 'c1/openrouter-x', kind: 'off' },
    { model: 'c1/deepseek-flash', kind: 'limit' },
    { model: 'c2/gpt-5-mini', kind: 'error' },
  ])])
  const alert = screen.getByRole('alert')
  expect(alert.textContent).toContain('Cả 2 model trong chuỗi đều lỗi.')
  expect(alert.textContent).not.toContain('openrouter-x')
  expect(alert.querySelectorAll('.fail-grid > b')).toHaveLength(2)
})

test('thẻ cũ (trước 25/11/2026) có loại "unpriced" vẫn hiện được, không còn câu chỉ đường thêm giá', () => {
  mount([failed([{ model: 'c1/kimi-k3', kind: 'unpriced' }])])
  const alert = screen.getByRole('alert')
  expect(alert.textContent).toContain('Model trong chuỗi bị lỗi.')
  expect(within(alert).getByText('Chưa có giá')).toBeTruthy()
  expect(alert.textContent).not.toContain('Bảng giá')
})

test('thẻ hết chuỗi: có until thì "Hết lượt tới 15:20"', () => {
  const until = new Date(); until.setHours(15, 20, 0, 0)
  mount([failed([
    { model: 'c1/deepseek-flash', kind: 'limit', until: until.getTime() },
    { model: 'c2/gpt-5-mini', kind: 'limit' },
  ])])
  const alert = screen.getByRole('alert')
  expect(within(alert).getByText('Hết lượt tới 15:20')).toBeTruthy()
  expect(within(alert).getByText('Hết lượt')).toBeTruthy()
})

test('thẻ hết chuỗi: bấm "Sửa danh sách model" mở ngăn bot', async () => {
  const onEditModels = vi.fn()
  mount([failed([{ model: 'c1/a', kind: 'limit' }, { model: 'c2/b', kind: 'auth' }])], {}, { onEditModels })
  await userEvent.click(screen.getByRole('button', { name: 'Sửa danh sách model' }))
  expect(onEditModels).toHaveBeenCalledTimes(1)
})

test('có thẻ model_failed của lượt đó thì không hiện thêm .run-error', () => {
  const { container } = mount([failed([{ model: 'c1/a', kind: 'limit' }, { model: 'c2/b', kind: 'auth' }])], { error: 'Bot gặp lỗi: mọi model đều lỗi', errorRunId: 'r1' })
  expect(container.querySelector('.run-error')).toBeNull()
  expect(screen.getByRole('alert')).toBeTruthy()
})

test('lỗi khác vẫn hiện .run-error như cũ', () => {
  const { container } = mount([card('s1', 2, { kind: 'model_switch', to: 'c2/gpt-5-mini', causes: [{ kind: 'limit', name: 'a' }], noImage: false })], { error: 'Bot gặp lỗi: x', errorRunId: 'r1' })
  expect(container.querySelector('.run-error')?.textContent).toBe('Bot gặp lỗi: x')
})

test('lỗi của lượt khác, không có thẻ model_failed riêng, vẫn hiện dù luồng còn thẻ cũ', () => {
  const { container } = mount([failed([{ model: 'c1/a', kind: 'limit' }, { model: 'c2/b', kind: 'auth' }])], { error: 'Bot gặp lỗi: y', errorRunId: 'r2' })
  expect(container.querySelector('.run-error')?.textContent).toBe('Bot gặp lỗi: y')
})

test('thẻ hết chuỗi: danh sách rỗng không nói công ty đã tắt', () => {
  mount([failed([])])
  const head = screen.getByRole('alert').querySelector('.fail-head')?.textContent
  expect(head).not.toContain('Công ty đã tắt')
  expect(head).toContain('Aris chưa trả lời được.')
})

test('thẻ hết chuỗi: mọi model bị công ty tắt thì nói rõ, không có lưới trống', () => {
  mount([failed([
    { model: 'c1/openrouter-x', kind: 'off' },
    { model: 'c1/openrouter-y', kind: 'off' },
  ])])
  const alert = screen.getByRole('alert')
  expect(alert.querySelector('.fail-head')?.textContent).toBe('Aris chưa trả lời được. Công ty đã tắt các model trong chuỗi.')
  expect(alert.querySelector('.fail-grid')).toBeNull()
})

test('bot chạy bằng CLI: lỗi lượt có nút Đổi model, dòng hoạt động hiện riêng', async () => {
  const onEditModels = vi.fn()
  const { container } = mount([card('s1', 2, { kind: 'agent_step', label: 'Đã chạy: ls' })], { error: 'Máy chạy Codex đang tắt.', errorRunId: 'r1' }, { onEditModels, agentBot: true })
  expect(container.querySelector('.agent-step')?.textContent).toBe('Đã chạy: ls')
  expect(container.querySelector('.run-error')?.textContent).toContain('Máy chạy Codex đang tắt.')
  await userEvent.click(screen.getByRole('button', { name: 'Đổi model' }))
  expect(onEditModels).toHaveBeenCalledTimes(1)
})

test('lý do có giờ: "vì X hết lượt tới 15:30."', () => {
  const until = new Date(); until.setHours(15, 30, 0, 0)
  expect(switchSentence({ causes: [{ kind: 'limit', name: 'gpt-5.6', until: until.getTime() }], noImage: false })).toBe(`vì gpt-5.6 hết lượt tới ${fmtUntil(until)}.`)
  expect(fmtUntil(until)).toBe('15:30')
})

test('thẻ model_return hiện dòng "Đã quay lại <model>" có giờ, không có nút trả lời', () => {
  const at = new Date(); at.setHours(16, 2, 0, 0)
  const { container } = mount([card('r1', 2, { kind: 'model_return', to: 'c2/gpt-5-mini' }, at)])
  const line = container.querySelector('.ms-line') as HTMLElement
  expect(line.textContent).toContain('Đã quay lại gpt-5-mini')
  expect(line.querySelector('b')?.textContent).toBe('gpt-5-mini')
  expect(line.querySelector('time')?.textContent).toBe('16:02')
  expect(line.querySelector('.prov-logo')?.getAttribute('title')).toBe('OpenAI')
  expect(container.querySelector('.msg-row')).toBeNull()
})
