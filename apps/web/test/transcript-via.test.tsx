import { cleanup, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { emptyThread } from '../src/chat/reducer.ts'
import { RpcContext, type Rpc } from '../src/lib/rpc.ts'
import { Transcript } from '../src/shell/Transcript.tsx'

afterEach(cleanup)
const base = { seq: 1, createdAt: new Date(0), replyToId: null, reactions: [], via: null, rating: null, authorId: null }
const user = (via: 'slack' | 'lark' | null) => ({ ...base, id: 'u1', role: 'user' as const, runId: 'r1', via, blocks: [{ type: 'text' as const, text: 'gửi báo giá' }] })
const card = (over: object = {}) => ({ ...base, id: 'a1', seq: 2, role: 'bot' as const, runId: 'r1', via: null, blocks: [{ type: 'card' as const, card: { kind: 'tool-approval', id: 'c1', botId: 'b1', tool: 'bash', summary: 'ls', source: 'fleet', reason: null, state: 'waiting', since: new Date().toISOString(), noAlways: true, ...over } as Record<string, unknown> }] })
const rpc = { approvals: { get: vi.fn(async () => ({ canEdit: true, spaceMin: 'ask' })), answer: vi.fn() }, me: { get: vi.fn(async () => ({ user: { id: 'lan' } })) } } as unknown as Rpc
const show = (messages: unknown[]) => render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={rpc}><Transcript botName="Tín" botMascot="tron" state={{ ...emptyThread, loaded: true, messages: messages as never }} /></RpcContext.Provider></QueryClientProvider>)

test('tin người dùng qua Slack có nhãn nhỏ "qua Slack"; thẻ duyệt của lượt đó có dòng "Đã gửi nút duyệt sang Slack"', async () => {
  show([user('slack'), card()])
  expect(screen.getByText('qua Slack')).toBeTruthy()
  expect(await screen.findByText('Đã gửi nút duyệt sang Slack')).toBeTruthy()
})

test('qua Lark ghi "qua Lark"; tin thường và lượt khác không có nhãn, thẻ không có dòng gửi', async () => {
  show([user('lark'), { ...card(), runId: 'r2' }])
  expect(screen.getByText('qua Lark')).toBeTruthy()
  await screen.findByRole('button', { name: 'Cho phép một lần' })
  expect(screen.queryByText(/Đã gửi nút duyệt/)).toBeNull()
  cleanup()
  show([user(null)])
  expect(screen.queryByText(/^qua /)).toBeNull()
})
