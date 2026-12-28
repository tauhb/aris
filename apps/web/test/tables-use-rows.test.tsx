import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { TableQuery } from '@aris/contracts/tables'
import { RpcContext } from '../src/lib/rpc.ts'
import { useRows } from '../src/tables/useRows.ts'
import { fakeRpc } from './fake-rpc.ts'

const Q: TableQuery = { filters: [], sort: [] }
const row = (id: string, name = id) => ({ id, values: { c_a: name }, position: 1, revision: 1, createdBy: { kind: 'user' as const, id: 'u1', name: 'M' }, updatedBy: { kind: 'user' as const, id: 'u1', name: 'M' }, createdAt: new Date(), updatedAt: new Date() })

function setup(pages: Array<{ rows: ReturnType<typeof row>[]; nextCursor: string | null; total: number }>) {
  const f = fakeRpc()
  const calls: Array<{ tableId: string; query: TableQuery }> = []
  f.rpc.tables = { rows: { query: async (i: { tableId: string; query: TableQuery }) => { calls.push(i); return pages[Math.min(calls.filter((c) => c.query.cursor === i.query.cursor).length - 1 + (i.query.cursor ? 1 : 0), pages.length - 1)]! } } } as never
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}>{children}</RpcContext.Provider></QueryClientProvider>
  return { calls, wrapper }
}
const visibility = (v: 'visible' | 'hidden') => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v })

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }) })
afterEach(() => { vi.useRealTimers(); visibility('visible') })

test('tải trang đầu với limit 200, trả rows và total', async () => {
  const { calls, wrapper } = setup([{ rows: [row('r1'), row('r2')], nextCursor: null, total: 2 }])
  const { result } = renderHook(() => useRows('t1', Q), { wrapper })
  await waitFor(() => expect(result.current.rows).toHaveLength(2))
  expect(result.current.total).toBe(2)
  expect(result.current.hasNext).toBe(false)
  expect(calls[0]).toEqual({ tableId: 't1', query: { filters: [], sort: [], limit: 200 } })
})

test('fetchNext nối trang kế bằng con trỏ', async () => {
  const { calls, wrapper } = setup([{ rows: [row('r1')], nextCursor: 'cur1', total: 2 }, { rows: [row('r2')], nextCursor: null, total: 2 }])
  const { result } = renderHook(() => useRows('t1', Q), { wrapper })
  await waitFor(() => expect(result.current.hasNext).toBe(true))
  act(() => result.current.fetchNext())
  await waitFor(() => expect(result.current.rows.map((r) => r.id)).toEqual(['r1', 'r2']))
  expect(calls[1]!.query.cursor).toBe('cur1')
})

test('tải lại sau 15 giây khi tab đang xem', async () => {
  const { calls, wrapper } = setup([{ rows: [row('r1')], nextCursor: null, total: 1 }])
  renderHook(() => useRows('t1', Q), { wrapper })
  await waitFor(() => expect(calls).toHaveLength(1))
  await act(async () => { await vi.advanceTimersByTimeAsync(15_100) })
  await waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(2))
})

test('không tải lại khi tab ẩn', async () => {
  visibility('hidden')
  const { calls, wrapper } = setup([{ rows: [row('r1')], nextCursor: null, total: 1 }])
  renderHook(() => useRows('t1', Q), { wrapper })
  await waitFor(() => expect(calls).toHaveLength(1))
  await act(async () => { await vi.advanceTimersByTimeAsync(46_000) })
  expect(calls).toHaveLength(1)
})

test('patchLocal thay dòng trong bộ nhớ, không gọi lại máy chủ', async () => {
  const { calls, wrapper } = setup([{ rows: [row('r1', 'cũ')], nextCursor: null, total: 1 }])
  const { result } = renderHook(() => useRows('t1', Q), { wrapper })
  await waitFor(() => expect(result.current.rows).toHaveLength(1))
  act(() => { result.current.patchLocal(row('r1', 'mới')) })
  await waitFor(() => expect(result.current.rows[0]!.values.c_a).toBe('mới'))
  expect(calls).toHaveLength(1)
})
