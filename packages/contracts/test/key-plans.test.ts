import { expect, it } from 'vitest'
import { keyPlanOf } from '../src/key-plans.ts'

it('nhận ra gói dùng khoá riêng theo tên miền và đường dẫn; API thường cùng tên miền thì không', () => {
  expect(keyPlanOf('https://api.kimi.com/coding/v1')).toBe('kimi-plan')
  expect(keyPlanOf('https://api.z.ai/api/coding/paas/v4')).toBe('glm-plan')
  expect(keyPlanOf('https://open.bigmodel.cn/api/coding/paas/v4')).toBe('glm-plan')
  expect(keyPlanOf('https://api.z.ai/api/paas/v4')).toBeNull()
  expect(keyPlanOf('https://coding.dashscope.aliyuncs.com/v1')).toBe('bailian-plan')
  expect(keyPlanOf('https://dashscope-intl.aliyuncs.com/compatible-mode/v1')).toBeNull()
  expect(keyPlanOf('https://ark.cn-beijing.volces.com/api/coding/v3')).toBe('volcengine-plan')
  expect(keyPlanOf('https://opencode.ai/zen/go/v1')).toBe('opencode-plan')
  expect(keyPlanOf('https://api.minimax.io/v1')).toBe('minimax-plan')
  expect(keyPlanOf('https://api.moonshot.ai/v1')).toBeNull()
  expect(keyPlanOf('https://api.kimi.com.evil.vn/coding/v1')).toBeNull()
  expect(keyPlanOf('khong-phai-url')).toBeNull()
  expect(keyPlanOf(null)).toBeNull()
})

it('dấu / cuối có hay không đều khớp; không khớp nhầm đường dẫn chỉ trùng tiền tố', () => {
  expect(keyPlanOf('https://api.kimi.com/coding/v1/')).toBe('kimi-plan')
  expect(keyPlanOf('https://api.kimi.com/coding')).toBe('kimi-plan')
  expect(keyPlanOf('https://api.kimi.com/coding/')).toBe('kimi-plan')
  expect(keyPlanOf('https://api.kimi.com/coding-x/v1')).toBeNull()
  expect(keyPlanOf('https://api.z.ai/api/coding')).toBe('glm-plan')
  expect(keyPlanOf('https://api.z.ai/api/codingx/paas/v4')).toBeNull()
  expect(keyPlanOf('https://opencode.ai/zen/go')).toBe('opencode-plan')
  expect(keyPlanOf('https://opencode.ai/zen/gopher/v1')).toBeNull()
  expect(keyPlanOf('https://coding.dashscope.aliyuncs.com')).toBe('bailian-plan')
  expect(keyPlanOf('https://api.minimax.io/v1/')).toBe('minimax-plan')
})
