import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import type { Row } from '@aris/contracts/tables'
import { useBotTouched } from '../src/tables/useBotTouched.ts'

const row = (revision: number, kind: 'user' | 'bot' | 'workflow'): Row => ({
  id: 'r1', values: {}, position: 1, revision,
  createdBy: { kind: 'user', id: 'u1', name: 'Lan' }, updatedBy: { kind, id: 'x', name: 'x' }, createdAt: new Date(), updatedAt: new Date(),
})
afterEach(() => vi.useRealTimers())

test.each([['bot', true], ['workflow', true], ['user', false]] as const)('dòng đổi phiên bản do %s sửa: nền báo máy sửa = %s', (kind, shown) => {
  vi.useFakeTimers()
  const { result, rerender } = renderHook(({ rows }) => useBotTouched(rows), { initialProps: { rows: [row(1, 'user')] } })
  rerender({ rows: [row(2, kind)] })
  expect(result.current.has('r1')).toBe(shown)
  act(() => { vi.advanceTimersByTime(3500) })
  expect(result.current.has('r1')).toBe(false)
})
