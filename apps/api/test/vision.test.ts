import { expect, test } from 'vitest'
import { guessVision } from '../src/vision.ts'

test('đoán thị giác theo tên model', () => {
  expect(['deepseek-flash', 'gpt-4o-mini', 'claude-sonnet-5-5', 'gemini-2.5-pro', 'qwen2.5-vl-72b'].every(guessVision)).toBe(true)
  expect(['deepseek-v4-pro', 'deepseek-reasoner', 'text-embedding-3-small', 'llama-3.1-8b'].some(guessVision)).toBe(false)
})
