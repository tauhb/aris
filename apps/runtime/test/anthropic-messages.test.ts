import { expect, test } from 'vitest'
import { anthropicCompletion, anthropicRequest } from '../src/anthropic-messages.ts'
import { usageFromCompletion } from '../src/usage.ts'

const messages = [{ role: 'system', content: 'luật' }, { role: 'user', content: 'tin' }]
const build = (model: string) => anthropicRequest({ baseUrl: 'https://api.anthropic.com/v1/', apiKey: 'k', model, maxTokens: 60, messages })

test('yêu cầu Messages API: URL, header, system tách riêng, không có trường của lớp OpenAI', () => {
  expect(build('claude-haiku-5-5')).toEqual({
    url: 'https://api.anthropic.com/v1/messages',
    headers: { 'content-type': 'application/json', 'x-api-key': 'k', 'anthropic-version': '2023-06-01' },
    body: { model: 'claude-haiku-5-5', max_tokens: 60, system: 'luật', messages: [{ role: 'user', content: 'tin' }], thinking: { type: 'disabled' } },
  })
})

test('suy nghĩ theo model: tắt được thì tắt, không thì effort thấp và thêm chỗ cho suy nghĩ', () => {
  const of = (model: string) => { const { model: _, system: _s, messages: _m, ...rest } = build(model).body; return rest }
  const off = { max_tokens: 60, thinking: { type: 'disabled' } }
  for (const m of ['claude-haiku-4-5', 'claude-haiku-4-5-20251001', 'claude-haiku-5-5', 'claude-opus-4-8', 'claude-opus-4-20250514', 'claude-opus-5', 'claude-sonnet-4-6', 'claude-sonnet-5', 'claude-sonnet-5-20260601'])
    expect(of(m), m).toEqual(off)
  expect(of('claude-sonnet-5-5')).toEqual({ max_tokens: 60, thinking: { type: 'between_tools' } })
  for (const m of ['claude-opus-5-5', 'claude-opus-5-6', 'claude-sonnet-5-6', 'claude-fable-5', 'claude-moi-la'])
    expect(of(m), m).toEqual({ max_tokens: 1084, output_config: { effort: 'low' } })
})

test('phản hồi: nối block chữ, bỏ hàng rào json, usage vào sổ đúng kể cả đệm', () => {
  const j = anthropicCompletion({
    stop_reason: 'end_turn',
    content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: '```json\n{"bot":1,' }, { type: 'text', text: '"reason":"fits_role"}\n```' }],
    usage: { input_tokens: 500, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 7 },
  })
  expect(j.choices).toEqual([{ finish_reason: 'stop', message: { content: '{"bot":1,"reason":"fits_role"}' } }])
  expect(usageFromCompletion(j)).toEqual({ inputTokens: 500, outputTokens: 20, cacheReadTokens: 30, cacheWriteTokens: 7 })
})

test('hết token khi mới suy nghĩ: không có chữ, finish_reason length; không usage thì không bịa', () => {
  const j = anthropicCompletion({ stop_reason: 'max_tokens', content: [{ type: 'thinking', thinking: '' }] })
  expect(j.choices).toEqual([{ finish_reason: 'length', message: { content: '' } }])
  expect(usageFromCompletion(j)).toBeUndefined()
})

test('từ chối trả lời: finish_reason content_filter, bỏ phần chữ, vẫn giữ usage', () => {
  const j = anthropicCompletion({ stop_reason: 'refusal', content: [{ type: 'text', text: '{"bot":1}' }], usage: { input_tokens: 5, output_tokens: 2 } })
  expect(j.choices).toEqual([{ finish_reason: 'content_filter', message: { content: '' } }])
  expect(usageFromCompletion(j)).toMatchObject({ inputTokens: 5, outputTokens: 2 })
})
