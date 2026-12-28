import { render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test, vi } from 'vitest'
import { type Rpc, RpcContext } from '../src/lib/rpc.ts'
import { BotCompare } from '../src/shell/BotCompare.tsx'

const item = (version: number) => ({ version, source: 'panel', restoredFrom: null, by: { kind: 'user', name: 'A', me: true }, note: '', createdAt: new Date(2026, 10, 1), changes: [], widens: [], tests: null })

test('so sánh: "Xem bản cũ hơn" nạp trang kế bằng before và cho chọn bản cũ', async () => {
  const list = vi.fn(async (a: { before?: number; limit?: number }) => (a.before === undefined
    ? { live: 60, items: Array.from({ length: 50 }, (_, i) => item(60 - i)), hasMore: true }
    : { live: 60, items: [item(10), item(9)], hasMore: false }))
  const rpc = { bots: {
    draft: { get: async () => null },
    versions: { list, compare: async () => ({ a: { label: 'Bản 60', text: '' }, b: { label: 'Bản 60', text: '' }, permissions: [], sharedSkills: [] }) },
  } } as unknown as Rpc
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={rpc}>
    <BotCompare botId="b1" botName="Tín" initial={{ a: 60, b: 'live' }} onClose={() => {}} /></RpcContext.Provider></QueryClientProvider>)
  expect(screen.queryByRole('option', { name: /^Bản 9 ·/ })).toBeNull()
  expect(list).toHaveBeenCalledWith({ botId: 'b1', limit: 50 })
  await userEvent.click(await screen.findByRole('button', { name: 'Xem bản cũ hơn' }))
  expect(await screen.findAllByRole('option', { name: /^Bản 9 ·/ })).toHaveLength(2)
  expect(list).toHaveBeenLastCalledWith({ botId: 'b1', limit: 50, before: 11 })
  expect(screen.queryByRole('button', { name: 'Xem bản cũ hơn' })).toBeNull()
})
