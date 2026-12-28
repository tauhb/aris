import type { ReactNode } from 'react'
import { render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Rpc } from '../src/lib/rpc.ts'
import { RpcContext } from '../src/lib/rpc.ts'
import type { fakeRpc } from './fake-rpc.ts'

type MemoryView = Awaited<ReturnType<Rpc['memory']['get']>>

/** Dựng QueryClientProvider và RpcContext quanh một component, trả lại fake để soi f.calls. */
export function mountWith<F extends ReturnType<typeof fakeRpc>>(f: F, ui: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)
  return f
}

/** Giá trị memory.get có các ghi chú cho sẵn. */
export const memView = (texts: string[], spaceId = 's1'): MemoryView => ({
  revision: 1, spaceId, spaceName: '', canEdit: true, canAdd: true, last: null,
  items: texts.map((text, i) => ({ id: `m${i}`, text, by: null, at: null, canEdit: true })),
})
