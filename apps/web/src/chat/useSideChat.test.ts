import { act, renderHook, waitFor } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { expect, test, vi } from 'vitest'
import type { SideChat } from '@aris/contracts'
import { RpcContext, type Rpc } from '../lib/rpc.ts'
import { useSideChat } from './useSideChat.ts'

const never = () => ({ [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }) })
const c = (id: string, updatedAt: string, createdAt = updatedAt): SideChat => ({ id, title: id, createdAt, updatedAt, entries: [] })
function setup(chats: SideChat[], extra: Record<string, unknown> = {}) {
  const side = { list: vi.fn(async () => chats), subscribe: vi.fn(async () => never()), ask: vi.fn(async () => ({ chatId: 'new', entryId: 'e' })), cancel: vi.fn(), close: vi.fn(async () => ({ ok: true })), ...extra }
  const wrapper = ({ children }: { children: ReactNode }) => createElement(RpcContext.Provider, { value: { side } as unknown as Rpc }, children)
  return { side, wrapper }
}

test('đóng khung thì không list và huỷ đăng ký', async () => {
  const { side, wrapper } = setup([c('a', '2026-12-06T01:00:00Z')])
  const { result, rerender } = renderHook(({ open }) => useSideChat('b1', open), { wrapper, initialProps: { open: false } })
  expect(side.list).not.toHaveBeenCalled()
  rerender({ open: true })
  await waitFor(() => expect(result.current.activeId).toBe('a'))
  await waitFor(() => expect(side.subscribe).toHaveBeenCalledTimes(1))
  const sig = (side.subscribe.mock.calls[0] as unknown as [unknown, { signal: AbortSignal }])[1].signal
  rerender({ open: false })
  expect(sig.aborted).toBe(true)
})

test('ask không có cuộc đang xem thì gửi không chatId rồi chuyển sang cuộc mới', async () => {
  const { side, wrapper } = setup([])
  const { result } = renderHook(() => useSideChat('b1', true), { wrapper })
  await waitFor(() => expect(result.current.loaded).toBe(true))
  await act(async () => { await result.current.ask('abc') })
  expect(side.ask).toHaveBeenCalledWith({ botId: 'b1', chatId: undefined, question: 'abc' })
  expect(result.current.activeId).toBe('new')
})

test('lỗi ask giữ nguyên câu báo của máy chủ', async () => {
  const { wrapper } = setup([], { ask: vi.fn(async () => { throw new Error('Hỏi ngang chỉ có trong chat riêng với bot.') }) })
  const { result } = renderHook(() => useSideChat('b1', true), { wrapper })
  await waitFor(() => expect(result.current.loaded).toBe(true))
  await act(async () => { await result.current.ask('abc') })
  expect(result.current.error).toBe('Hỏi ngang chỉ có trong chat riêng với bot.')
})

test('NOT_FOUND khi đăng ký: dừng, không thử lại, bỏ cuộc khỏi danh sách', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  const err = Object.assign(new Error('x'), { code: 'NOT_FOUND' })
  const { side, wrapper } = setup([c('a', '2026-12-06T01:00:00Z')], { subscribe: vi.fn(async () => { throw err }) })
  const { result } = renderHook(() => useSideChat('b1', true), { wrapper })
  await vi.waitFor(() => expect(side.subscribe).toHaveBeenCalledTimes(1))
  await vi.waitFor(() => expect(result.current.chats).toEqual([]))
  await vi.advanceTimersByTimeAsync(5000)
  expect(side.subscribe).toHaveBeenCalledTimes(1)
  expect(result.current.activeId).toBeNull()
  vi.useRealTimers()
})

test('lỗi khác thì lùi dần: 1s rồi 2s', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  const { side, wrapper } = setup([c('a', '2026-12-06T01:00:00Z')], { subscribe: vi.fn(async () => { throw new Error('mạng') }) })
  renderHook(() => useSideChat('b1', true), { wrapper })
  await vi.waitFor(() => expect(side.subscribe).toHaveBeenCalledTimes(1))
  await vi.advanceTimersByTimeAsync(1000)
  expect(side.subscribe).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1500)
  expect(side.subscribe).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(600)
  expect(side.subscribe).toHaveBeenCalledTimes(3)
  vi.useRealTimers()
})

test('bản chụp tới sau khi huỷ đăng ký không làm sống lại cuộc', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const sub = vi.fn(async () => ({ [Symbol.asyncIterator]: () => { let i = 0; return { next: async () => { if (i++ === 0) { await gate; return { done: false as const, value: c('a', '2026-12-06T09:00:00Z') } } return new Promise<never>(() => {}) } } } }))
  const { wrapper } = setup([c('a', '2026-12-06T01:00:00Z')], { subscribe: sub })
  const { result } = renderHook(() => useSideChat('b1', true), { wrapper })
  await waitFor(() => expect(sub).toHaveBeenCalled())
  await act(async () => { await result.current.close('a') })
  release()
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  expect(result.current.chats).toEqual([])
})

test('thứ tự tab theo createdAt, cập nhật không làm nhảy chỗ, khớp trước và sau khi tải lại', async () => {
  let push: (x: SideChat) => void = () => {}
  const sub = () => ({ [Symbol.asyncIterator]: () => { const q: SideChat[] = []; let wake: (() => void) | null = null; push = (x) => { q.push(x); wake?.() }
    return { next: async () => { while (!q.length) await new Promise<void>((r) => { wake = r }); return { value: q.shift()!, done: false as const } } } } })
  const list = [c('b', '2026-12-06T03:00:00Z', '2026-12-06T02:00:00Z'), c('a', '2026-12-06T01:00:00Z', '2026-12-06T01:00:00Z'), c('d', '2026-12-06T02:30:00Z', '2026-12-06T03:00:00Z')]
  const { wrapper } = setup(list, { subscribe: vi.fn(async () => sub()) })
  const { result } = renderHook(() => useSideChat('b1', true), { wrapper })
  await waitFor(() => expect(result.current.chats.map((x) => x.id)).toEqual(['a', 'b', 'd']))
  await waitFor(() => expect(result.current.activeId).toBe('b'))
  await waitFor(() => expect(typeof push).toBe('function'))
  await act(async () => { push(c('b', '2026-12-06T09:00:00Z', '2026-12-06T02:00:00Z')); await Promise.resolve() })
  await waitFor(() => expect(result.current.chats.find((x) => x.id === 'b')!.updatedAt).toBe('2026-12-06T09:00:00Z'))
  expect(result.current.chats.map((x) => x.id)).toEqual(['a', 'b', 'd'])
  // Cuộc mới chèn ở cuối.
  await act(async () => { push(c('e', '2026-12-06T10:00:00Z', '2026-12-06T04:00:00Z')); await Promise.resolve() })
  await waitFor(() => expect(result.current.chats.map((x) => x.id)).toEqual(['a', 'b', 'd', 'e']))
})
