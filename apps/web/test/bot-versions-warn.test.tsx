import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test } from 'vitest'
import { type Rpc, RpcContext } from '../src/lib/rpc.ts'
import { BotVersions } from '../src/shell/BotVersions.tsx'

const item = (version: number, changes: string[], widens: string[]) => ({ version, source: 'panel', restoredFrom: null, by: { kind: 'user', name: 'A', me: true }, note: '', createdAt: new Date(2026, 10, 1), changes, widens, tests: null })

test('dòng "Đổi:" chỉ tô cảnh báo khi bản nới quyền, không theo nhãn chữ', async () => {
  const rpc = { bots: { versions: { list: async () => ({ live: 3, hasMore: false, items: [
    item(3, ['thêm kết nối Kho'], ['connections']), item(2, ['chế độ duyệt Không hỏi → Hỏi'], []), item(1, [], []),
  ] }) }, tests: { list: async () => [] } } } as unknown as Rpc
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={rpc}>
    <BotVersions botId="b1" botName="Tín" canControl /></RpcContext.Provider></QueryClientProvider>)
  expect((await screen.findByText('Đổi: thêm kết nối Kho')).className).toContain('warn')
  expect(screen.getByText('Đổi: chế độ duyệt Không hỏi → Hỏi').className).not.toContain('warn')
})
