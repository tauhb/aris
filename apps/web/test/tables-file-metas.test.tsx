// NC18: useFileMetas chia lô tối đa 200 mã và nhớ tệp không còn để không hỏi lại.
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { expect, test } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { useFileMetas } from '../src/tables/RowHistory.tsx'
import { fakeRpc } from './fake-rpc.ts'

test('450 mã: ba lần hỏi, mỗi lần tối đa 200; mã không có trong kết quả là null và không bị hỏi lại', async () => {
  const f = fakeRpc()
  const asked: string[][] = []
  f.rpc.tables = { files: async (i: { tableId: string; ids: string[] }) => {
    asked.push(i.ids)
    return i.ids.filter((id) => id !== 'f-0001').map((id) => ({ id, name: `${id}.txt`, mime: 'text/plain', size: 1 }))
  } } as never
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}>{children}</RpcContext.Provider></QueryClientProvider>
  const ids = Array.from({ length: 450 }, (_, i) => `f-${String(i).padStart(4, '0')}`)
  const { result, rerender } = renderHook(() => useFileMetas('t1', ids), { wrapper })
  expect(result.current('f-0002')).toBeUndefined()
  await waitFor(() => expect(result.current('f-0002')).toMatchObject({ name: 'f-0002.txt' }))
  expect(asked.map((a) => a.length)).toEqual([200, 200, 50])
  expect(result.current('f-0001')).toBeNull()
  rerender()
  expect(result.current('f-0001')).toBeNull()
  expect(result.current('f-0449')).toMatchObject({ name: 'f-0449.txt' })
  expect(asked).toHaveLength(3)
})
