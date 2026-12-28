import { describe, expect, it } from 'vitest'
import { BUILTIN_PRICES, builtinPrice, normalizeModel, PRICES_AS_OF } from '../src/model-prices.ts'

describe('bảng giá có sẵn', () => {
  it('chuẩn hoá tên: bỏ khoá, thường hoá, sau dấu / cuối, bỏ hậu tố ngày', () => {
    expect(normalizeModel('cred123/DeepSeek-Flash')).toEqual(['deepseek-flash'])
    expect(normalizeModel('cred1/deepseek/deepseek-flash')).toEqual(['deepseek/deepseek-flash', 'deepseek-flash'])
    expect(normalizeModel('cred1/gpt-4o-2024-08-06')).toEqual(['gpt-4o-2024-08-06', 'gpt-4o'])
  })
  it('khớp tên có sẵn qua tiền tố OpenRouter và hậu tố ngày', () => {
    const p = builtinPrice('c/deepseek-flash')!
    expect(p).toBeTruthy()
    expect(builtinPrice('c/deepseek/deepseek-flash')).toBe(p)
    expect(builtinPrice('c/gpt-4o-2024-08-06')).toBe(builtinPrice('c/gpt-4o'))
  })
  it('giá có sẵn của Kimi, Mistral, Groq, Together, Fireworks khớp qua tên khoá, tiền tố hãng và hậu tố ngày', () => {
    expect(builtinPrice('cK/kimi-k3')).toMatchObject({ input: 3, output: 15, cacheRead: 0.3 })
    expect(builtinPrice('cT/moonshotai/Kimi-K3.1-Pro')).toMatchObject({ input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2 })
    expect(builtinPrice('cF/accounts/fireworks/models/kimi-k3p1-pro')).toBe(builtinPrice('cK/kimi-k3.1-pro'))
    expect(builtinPrice('cM/mistral-large-latest')).toMatchObject({ input: 0.7, output: 2.1 })
    expect(builtinPrice('cM/mistral-small-2603')).toMatchObject({ input: 0.15, output: 0.6 })
    // Bản Mistral cũ không nhận nhầm giá bản mới.
    expect(builtinPrice('cM/mistral-small-2501')).toBeUndefined()
    expect(builtinPrice('cG/openai/gpt-oss-120b')).toMatchObject({ input: 0.15, output: 0.6 })
    expect(builtinPrice('cG/qwen/qwen3.8-27b')).toMatchObject({ input: 0.8, output: 4 })
    expect(builtinPrice('cT/deepseek-ai/DeepSeek-V4.1-Flash-1017')).toBe(builtinPrice('cT/deepseek-ai/DeepSeek-V4.1-Flash'))
    expect(builtinPrice('cT/deepseek-ai/DeepSeek-V4-Pro-0813')).toBe(builtinPrice('c/deepseek-v4-pro'))
    expect(builtinPrice('cF/accounts/fireworks/models/glm-5p3')).toMatchObject({ input: 1.4, output: 4.4 })
    // Model chưa xác nhận được giá thì vẫn chưa có giá (không còn bị chặn).
    expect(builtinPrice('cG/llama-3.3-70b-versatile')).toBeUndefined()
    expect(builtinPrice('cK/kimi-k2.6')).toBeUndefined()
  })
  it('không khớp thì undefined', () => { expect(builtinPrice('c/model-tu-host-xyz')).toBeUndefined() })
  it('mọi giá hợp lệ, không trùng tên', () => {
    const names = BUILTIN_PRICES.flatMap((p) => p.match)
    expect(new Set(names).size).toBe(names.length)
    for (const p of BUILTIN_PRICES) { expect(p.input).toBeGreaterThanOrEqual(0); expect(p.output).toBeGreaterThanOrEqual(0); for (const m of p.match) expect(m).toBe(m.toLowerCase()) }
    expect(PRICES_AS_OF).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
})
