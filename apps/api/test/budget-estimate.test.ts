import { describe, expect, it } from 'vitest'
import { estimateRequest } from '../src/budget/estimate.ts'

const body = (over: object = {}) => ({ messages: [{ role: 'user', content: 'a'.repeat(400) }], ...over })

describe('ước tính một lời gọi để giữ chỗ', () => {
  it('token vào: chữ, tool_calls, reasoning, tool schema chia 4 nhân 1,2; ảnh base64 không tính', () => {
    expect(estimateRequest(body(), undefined).inputTokens).toBe(120)
    const img = { messages: [{ role: 'user', content: [{ type: 'text', text: 'a'.repeat(400) }, { type: 'image_url', image_url: { url: `data:image/png;base64,${'x'.repeat(100_000)}` } }] }] }
    expect(estimateRequest(img, undefined).inputTokens).toBe(120)
    const more = estimateRequest(body({ tools: [{ name: 'b'.repeat(400) }], messages: [{ role: 'assistant', content: null, reasoning_content: 'r'.repeat(400), tool_calls: [{ function: { name: 'f', arguments: 'z'.repeat(400) } }] }] }), undefined)
    expect(more.inputTokens).toBeGreaterThan(360)
  })
  it.each([
    ['none', 126_000, 8192], ['none', 1000, 1000], ['none', undefined, 8192],
    ['100', 126_000, 8192], ['50000', 126_000, 50_000], ['4096', 4096, 4096],
    [undefined, 20_000, 20_000], ['-5', 20_000, 20_000], ['nhiều', 20_000, 20_000], [undefined, undefined, 8192],
  ])('mức đầu ra khai %s, body %s → giữ %s', (declared, max, want) => {
    expect(estimateRequest(body(max ? { max_tokens: max } : {}), declared).outputTokens).toBe(want)
  })
})
