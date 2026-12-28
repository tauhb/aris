import { act, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { App } from '../src/App.tsx'
import { navigate } from '../src/lib/route.ts'
import { fakeAuth } from './fake-auth.ts'
import { fakeRpc } from './fake-rpc.ts'

const auth = () => fakeAuth({ session: async () => ({ user: { id: 'u1', name: 'Minh Anh', email: 'a@anphat.vn' } }) })
const botMsg = (id: string, seq: number, text: string) =>
  ({ id, seq, role: 'bot' as const, runId: `r-${id}`, blocks: [{ type: 'text' as const, text }], createdAt: new Date(), replyToId: null, reactions: [], via: null, rating: null, authorId: null })
const msgs = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => botMsg(`${prefix}${i + 1}`, i + 1, `${prefix} tin ${i + 1}`))

function setup() {
  const f = fakeRpc()
  f.data.bots[1]!.spaceId = 's1'
  f.data.bots[1]!.name = 'Binh'
  return f
}
const groupOf = (id: string, name: string, f: ReturnType<typeof fakeRpc>) => ({
  id, threadId: `th-${id}`, spaceId: 's1', name, mainBotId: 'b1', unread: 0, last: null, running: [], canManage: true, people: [], helperReady: true,
  members: ['b1', 'b2'].map((b) => { const x = f.data.bots.find((y) => y.id === b)!; return { botId: b, name: x.name, mascot: x.mascot, usable: true, autoReply: true } }),
})
const called = (f: ReturnType<typeof fakeRpc>, path: string) => f.calls.filter(([p]) => p === path).map(([, i]) => i as Record<string, unknown>)
const setVisibility = (v: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v })
  document.dispatchEvent(new Event('visibilitychange'))
}

afterEach(() => { setVisibility('visible'); document.title = 'aris' })

test('đổi sang nhóm có ít tin hơn: không gửi seq của nhóm cũ, tin mới tới sau vẫn được đánh dấu đã đọc', async () => {
  const f = setup()
  f.data.groups = { g1: groupOf('g1', 'Kế toán', f), g2: groupOf('g2', 'Thử nhóm 2', f) }
  f.data.groupHistory = {
    g1: { messages: msgs('a', 9), runBots: {}, active: [], people: {} },
    g2: { messages: msgs('b', 4), runBots: {}, active: [], people: {} },
  }
  history.pushState(null, '', '/app/g/g1')
  render(<App rpc={f.rpc} auth={auth()} />)
  await vi.waitFor(() => expect(called(f, 'groups.markRead')).toContainEqual({ id: 'g1', seq: 9 }))

  act(() => navigate('/app/g/g2'))
  expect(await screen.findByText('b tin 4')).toBeTruthy()
  await vi.waitFor(() => expect(called(f, 'groups.markRead')).toContainEqual({ id: 'g2', seq: 4 }))
  // Seq của nhóm cũ không được gửi cho nhóm mới.
  expect(called(f, 'groups.markRead').filter((i) => i.id === 'g2').map((i) => i.seq)).toEqual([4])

  // Tin mới tới khi nhóm đang mở và tab đang hiển thị: mốc đọc theo tới tin cuối.
  for (const seq of [5, 6]) {
    act(() => f.pushGroup('g2', { seq: 100 + seq, event: { type: 'thread.message.created', message: botMsg(`b${seq}`, seq, `b tin ${seq}`) } }))
    await vi.waitFor(() => expect(called(f, 'groups.markRead')).toContainEqual({ id: 'g2', seq }))
  }
})

test('tin tới lúc tab ẩn: hiện tab lại thì đánh dấu đã đọc', async () => {
  const f = setup()
  f.data.groups = { g2: groupOf('g2', 'Thử nhóm 2', f) }
  f.data.groupHistory = { g2: { messages: msgs('b', 4), runBots: {}, active: [], people: {} } }
  history.pushState(null, '', '/app/g/g2')
  render(<App rpc={f.rpc} auth={auth()} />)
  await vi.waitFor(() => expect(called(f, 'groups.markRead')).toContainEqual({ id: 'g2', seq: 4 }))

  act(() => setVisibility('hidden'))
  act(() => f.pushGroup('g2', { seq: 105, event: { type: 'thread.message.created', message: botMsg('b5', 5, 'b tin 5') } }))
  expect(await screen.findByText('b tin 5')).toBeTruthy()
  expect(called(f, 'groups.markRead')).not.toContainEqual({ id: 'g2', seq: 5 })

  act(() => setVisibility('visible'))
  await vi.waitFor(() => expect(called(f, 'groups.markRead')).toContainEqual({ id: 'g2', seq: 5 }))
})

test('chat riêng: đổi sang bot có ít tin hơn không gửi seq của bot cũ', async () => {
  const f = setup()
  f.data.history = { b1: msgs('a', 9), b2: msgs('b', 3) }
  history.pushState(null, '', '/app/b1')
  render(<App rpc={f.rpc} auth={auth()} />)
  await vi.waitFor(() => expect(called(f, 'threads.markRead')).toContainEqual({ botId: 'b1', seq: 9 }))

  act(() => navigate('/app/b2'))
  expect(await screen.findByText('b tin 3')).toBeTruthy()
  await vi.waitFor(() => expect(called(f, 'threads.markRead')).toContainEqual({ botId: 'b2', seq: 3 }))
  expect(called(f, 'threads.markRead').filter((i) => i.botId === 'b2').map((i) => i.seq)).toEqual([3])

  act(() => f.push('b2', { seq: 104, event: { type: 'thread.message.created', message: botMsg('b4', 4, 'b tin 4') } }))
  await vi.waitFor(() => expect(called(f, 'threads.markRead')).toContainEqual({ botId: 'b2', seq: 4 }))
})
