import { renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { expect, test, vi } from 'vitest'
import { useRefreshOnConfig } from '../src/shell/BotVersions.tsx'

function setup() {
  const qc = new QueryClient()
  const spy = vi.spyOn(qc, 'invalidateQueries')
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  renderHook(() => useRefreshOnConfig('b1'), { wrapper })
  const calls = () => spy.mock.calls.filter((c) => (c[0]?.queryKey as unknown[])[0] === 'bot-versions').length
  return { qc, calls }
}
test('lần đổi đầu tiên của hàng bot sau khi mở ngăn nạp lại danh sách phiên bản', () => {
  const { qc, calls } = setup()
  qc.setQueryData(['bots'], [{ id: 'b1', instructions: 'a' }, { id: 'b2' }])
  expect(calls()).toBe(1)
  qc.setQueryData(['bots'], [{ id: 'b1', instructions: 'a' }, { id: 'b2', x: 1 }])
  expect(calls()).toBe(1)
  qc.setQueryData(['bots'], [{ id: 'b1', instructions: 'b' }])
  expect(calls()).toBe(2)
})

test('chế độ duyệt, tự nhớ của bot này nạp lại; của bot khác thì không', () => {
  const { qc, calls } = setup()
  qc.setQueryData(['memory-review', 'b1'], { on: true })
  qc.setQueryData(['approvals', 'b1'], { mode: 'auto' })
  expect(calls()).toBe(2)
  qc.setQueryData(['memory-review', 'b2'], { on: true })
  expect(calls()).toBe(2)
})

test('nháp, phiên bản, câu thử không nạp lại', () => {
  const { qc, calls } = setup()
  qc.setQueryData(['bot-draft', 'b1'], { a: 1 })
  qc.setQueryData(['bot-tests', 'b1'], [])
  qc.setQueryData(['bot-versions', 'b1'], {})
  expect(calls()).toBe(0)
})
