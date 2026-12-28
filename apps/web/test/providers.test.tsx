import { render } from '@testing-library/react'
import { expect, test } from 'vitest'
import { KEY_PLAN_ENDPOINTS, keyPlanOf } from '@aris/contracts'
import { ProviderLogo } from '../src/components/ProviderLogo.tsx'
import { PROVIDERS, providerOf } from '../src/lib/providers.ts'

test('nhận diện nhà cung cấp theo URL; server nội bộ không rõ thì null', () => {
  expect(providerOf('https://api.deepseek.com/v1')?.id).toBe('deepseek')
  expect(providerOf('https://openrouter.ai/api/v1')?.id).toBe('openrouter')
  expect(providerOf('https://my-res.openai.azure.com/openai')?.id).toBe('azure')
  expect(providerOf('http://localhost:11434/v1')?.id).toBe('ollama')
  expect(providerOf('http://10.0.0.12:8000/v1')).toBeNull()
  expect(providerOf('không phải url')).toBeNull()
})

test('logo: không có nét trắng cố định, vì giao diện sáng sẽ làm mất nét đó', () => {
  for (const p of PROVIDERS) expect(p.svg, p.id).not.toMatch(/fill="(#fff(fff)?|white)"/i)
})

test('logo: provider có logo thật; server không rõ dùng icon máy chủ', () => {
  const { container, rerender } = render(<ProviderLogo provider={providerOf('https://api.deepseek.com/v1')} />)
  expect(container.querySelector('.prov-logo svg')).toBeTruthy()
  expect(container.querySelector('.prov-logo')?.getAttribute('title')).toBe('DeepSeek')
  rerender(<ProviderLogo provider={null} />)
  expect(container.querySelector('.prov-logo.custom')).toBeTruthy()
})

test('gói khoá riêng phân biệt với API thường cùng tên miền theo đường dẫn', () => {
  expect(providerOf('https://api.z.ai/api/coding/paas/v4')?.id).toBe('glm-plan')
  expect(providerOf('https://open.bigmodel.cn/api/coding/paas/v4')?.id).toBe('glm-plan')
  expect(providerOf('https://api.z.ai/api/paas/v4')?.id).toBe('zhipu')
  expect(providerOf('https://coding.dashscope.aliyuncs.com/v1')?.id).toBe('bailian-plan')
  expect(providerOf('https://dashscope-intl.aliyuncs.com/compatible-mode/v1')?.id).toBe('qwen')
  expect(providerOf('https://api.kimi.com/coding/v1')?.id).toBe('kimi-plan')
  expect(providerOf('https://api.moonshot.ai/v1')?.id).toBe('kimi')
  expect(providerOf('https://api.meta.ai/v1')?.id).toBe('meta')
})

test('gói dùng khoá riêng: hosts và planPath của providers.gen.ts khớp danh sách chung ở @aris/contracts (máy chủ tính tiền theo gói)', () => {
  for (const k of KEY_PLAN_ENDPOINTS) {
    const p = PROVIDERS.find((x) => x.id === k.id)!
    expect(p, k.id).toBeTruthy()
    expect({ hosts: p.hosts, planPath: p.planPath }).toEqual({ hosts: k.hosts, planPath: k.planPath })
    expect(providerOf(p.baseUrl)?.id).toBe(k.id)
    expect(keyPlanOf(p.baseUrl)).toBe(k.id)
  }
  expect(PROVIDERS.filter((p) => p.planPath).map((p) => p.id).sort()).toEqual(KEY_PLAN_ENDPOINTS.map((k) => k.id).sort())
})
