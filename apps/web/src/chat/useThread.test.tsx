import { act, renderHook, waitFor } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Message } from '@aris/contracts'
import { RpcContext, type Rpc } from '../lib/rpc.ts'
import { useGroupThread } from './useGroupThread.ts'
import { useThread } from './useThread.ts'

const msg = (id: string, seq: number): Message => ({ id, seq, role: 'user', runId: null, blocks: [{ type: 'text', text: id }], createdAt: new Date(2026, 11, 6), replyToId: null, reactions: [], via: null, rating: null, authorId: null } as unknown as Message)
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => msg(`m${a + i}`, a + i))
const never = () => ({ [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }) })
type Q = { aroundSeq?: number; beforeSeq?: number; id?: string }

/** `tail`: trang đầu (tin mới nhất); `h` trả trang theo tham số. Mặc định: around trả `around`, before trả các tin có seq nhỏ hơn trong `all`. */
function rpcFor(o: { tail?: Message[]; around?: (seq: number) => Message[] | Promise<Message[]>; all?: Message[] } = {}) {
  const tail = o.tail ?? [msg('m499', 499), msg('m500', 500)]
  const history = vi.fn(async (i: Q) => {
    let messages: Message[]
    if (i.aroundSeq) messages = await (o.around?.(i.aroundSeq) ?? [])
    else if (i.beforeSeq) messages = (o.all ?? []).filter((m) => m.seq < i.beforeSeq!).slice(-200)
    else messages = tail
    return { threadId: 't1', eventSeq: 500, active: i.id ? [] : null, readOnly: false, person: null, runBots: {}, people: {}, deletedBots: [], messages }
  })
  const rpc = { threads: { history, subscribe: async () => never() }, groups: { history, subscribe: async () => never() } } as unknown as Rpc
  const wrapper = ({ children }: { children: ReactNode }) => createElement(RpcContext.Provider, { value: rpc }, children)
  return { history, wrapper }
}
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })

beforeEach(() => { history.replaceState(null, '', '/app/b1#msg-m9@9') })
afterEach(() => { history.replaceState(null, '', '/') })

test('hash #msg-<id>@<seq> trỏ tin chưa tải: tải trang quanh seq (không kèm beforeSeq), tin hiện ra', async () => {
  const { history: h, wrapper } = rpcFor({ around: () => [msg('m8', 8), msg('m9', 9), msg('m10', 10)] })
  const { result } = renderHook(() => useThread('b1'), { wrapper })
  await waitFor(() => expect(result.current.messages.some((m) => m.id === 'm9')).toBe(true))
  expect(h).toHaveBeenCalledWith({ botId: 'b1', aroundSeq: 9 })
  expect(h.mock.calls.filter(([i]) => (i as Q).aroundSeq).every(([i]) => !('beforeSeq' in (i as object)))).toBe(true)
  expect(result.current.messages.map((m) => m.id)).toEqual(['m8', 'm9', 'm10', 'm499', 'm500'])
  expect(result.current.anchorGone).toBe(0)
})

test('thread API: aroundSeq đi kèm apiThreadId', async () => {
  const { history: h, wrapper } = rpcFor({ around: () => [msg('m9', 9)] })
  const { result } = renderHook(() => useThread('b1', undefined, undefined, 'T9'), { wrapper })
  await waitFor(() => expect(result.current.messages.some((m) => m.id === 'm9')).toBe(true))
  expect(h).toHaveBeenCalledWith({ botId: 'b1', aroundSeq: 9, apiThreadId: 'T9' })
})

test('tải quanh seq rồi vẫn không có tin: báo "không còn" và bỏ neo', async () => {
  const { wrapper } = rpcFor({ around: () => [msg('m8', 8), msg('m10', 10)] })
  const { result } = renderHook(() => useThread('b1'), { wrapper })
  await waitFor(() => expect(result.current.anchorGone).toBe(1))
  expect(location.hash).toBe('')
})

test('lỗi khi tải aroundSeq: đi nhánh error, không báo "không còn", giữ neo', async () => {
  const { wrapper } = rpcFor({ around: () => { throw new Error('mạng đứt') } })
  const { result } = renderHook(() => useThread('b1'), { wrapper })
  await waitFor(() => expect(result.current.error).toMatch(/mạng đứt/))
  expect(result.current.anchorGone).toBe(0)
  expect(location.hash).toBe('#msg-m9@9')
})

test('đổi neo trong lúc tải: chỉ bỏ neo của lượt đó, không xoá neo mới', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const { wrapper } = rpcFor({ around: async () => { await gate; return [msg('m10', 10)] } })
  const { result } = renderHook(() => useThread('b1'), { wrapper })
  await waitFor(() => expect(result.current.loaded).toBe(true))
  history.replaceState(null, '', '/app/b1#msg-m500')
  release()
  await waitFor(() => expect(result.current.anchorGone).toBe(1))
  expect(location.hash).toBe('#msg-m500')
})

test('tin đã có trong danh sách thì không tải lại', async () => {
  history.replaceState(null, '', '/app/b1#msg-m500@500')
  const { history: h, wrapper } = rpcFor()
  const { result } = renderHook(() => useThread('b1'), { wrapper })
  await waitFor(() => expect(result.current.loaded).toBe(true))
  await flush()
  expect(h).toHaveBeenCalledTimes(1)
})

test('hash cũ #msg-<id> (không seq): đi lùi bằng beforeSeq từ tin đầu danh sách', async () => {
  history.replaceState(null, '', '/app/b1#msg-m400')
  const all = range(1, 498)
  const { history: h, wrapper } = rpcFor({ all })
  const { result } = renderHook(() => useThread('b1'), { wrapper })
  await waitFor(() => expect(result.current.messages.some((m) => m.id === 'm400')).toBe(true))
  expect(h).toHaveBeenCalledWith({ botId: 'b1', beforeSeq: 499, limit: 200 })
  expect(result.current.anchorGone).toBe(0)
})

test('khoảng hở nhỏ (<= 200) quanh cửa sổ được lấp luôn bằng beforeSeq từ đuôi', async () => {
  history.replaceState(null, '', '/app/b1#msg-m300@300')
  const all = range(1, 498)
  const { history: h, wrapper } = rpcFor({ tail: [msg('m400', 400), msg('m500', 500)], all, around: () => range(299, 301) })
  const { result } = renderHook(() => useThread('b1'), { wrapper })
  await waitFor(() => expect(result.current.messages.some((m) => m.id === 'm399')).toBe(true))
  expect(h).toHaveBeenCalledWith({ botId: 'b1', beforeSeq: 400, limit: 200 })
  expect(result.current.gaps).toEqual([])
})

test('khoảng hở lớn: giữ gaps, "Tải thêm" tải 200 tin theo beforeSeq từ đuôi, lặp tới khi lấp xong', async () => {
  history.replaceState(null, '', '/app/b1#msg-m50@50')
  const all = range(1, 498)
  const { history: h, wrapper } = rpcFor({ tail: [msg('m499', 499), msg('m500', 500)], all, around: () => range(49, 51) })
  const { result } = renderHook(() => useThread('b1'), { wrapper })
  await waitFor(() => expect(result.current.gaps).toEqual([{ afterSeq: 51, beforeSeq: 499 }]))
  await act(async () => { result.current.loadGap(result.current.gaps[0]!) })
  await waitFor(() => expect(result.current.gaps).toEqual([{ afterSeq: 51, beforeSeq: 299 }]))
  expect(h).toHaveBeenCalledWith({ botId: 'b1', beforeSeq: 499, limit: 200 })
  await act(async () => { result.current.loadGap(result.current.gaps[0]!) })
  await waitFor(() => expect(result.current.gaps).toEqual([{ afterSeq: 51, beforeSeq: 99 }]))
  await act(async () => { result.current.loadGap(result.current.gaps[0]!) })
  await waitFor(() => expect(result.current.gaps).toEqual([]))
})

test('neo không seq khi còn khoảng hở: đi lùi từ đầu đoạn đuôi, không từ messages[0]', async () => {
  history.replaceState(null, '', '/app/b1#msg-m50@50')
  const all = range(1, 498)
  const { history: h, wrapper } = rpcFor({ tail: [msg('m499', 499), msg('m500', 500)], all, around: () => range(49, 51) })
  const { result } = renderHook(() => useThread('b1'), { wrapper })
  await waitFor(() => expect(result.current.gaps.length).toBe(1))
  h.mockClear()
  history.replaceState(null, '', '/app/b1#msg-m400')
  act(() => { window.dispatchEvent(new HashChangeEvent('hashchange')) })
  await waitFor(() => expect(result.current.messages.some((m) => m.id === 'm400')).toBe(true))
  expect(h.mock.calls[0]![0]).toEqual({ botId: 'b1', beforeSeq: 499, limit: 200 })
  expect(h.mock.calls.some(([i]) => (i as Q).beforeSeq === 49)).toBe(false)
})

test('nhóm: cùng cách, groups.history nhận aroundSeq; lỗi đi nhánh error', async () => {
  history.replaceState(null, '', '/app/g/g1#msg-m9@9')
  const a = rpcFor({ around: () => [msg('m9', 9)] })
  const r1 = renderHook(() => useGroupThread('g1'), { wrapper: a.wrapper })
  await waitFor(() => expect(r1.result.current.messages.some((m) => m.id === 'm9')).toBe(true))
  expect(a.history).toHaveBeenCalledWith({ id: 'g1', aroundSeq: 9 })
  const b = rpcFor({ around: () => { throw new Error('hỏng') } })
  const r2 = renderHook(() => useGroupThread('g1'), { wrapper: b.wrapper })
  await waitFor(() => expect(r2.result.current.error).toMatch(/hỏng/))
  expect(r2.result.current.anchorGone).toBe(0)
})

function switchRpc(gate: Promise<void>, around: Message[]) {
  const history = vi.fn(async (i: Q & { botId?: string }) => {
    let messages: Message[]
    if (i.aroundSeq) messages = around
    else if (i.beforeSeq) { await gate; messages = range(300, 498).filter((m) => m.seq < i.beforeSeq!) }
    else messages = i.botId === 'b2' ? [msg('b2m', 600)] : [msg('m499', 499), msg('m500', 500)]
    return { threadId: 't1', eventSeq: 500, active: null, readOnly: false, person: null, runBots: {}, people: {}, deletedBots: [], messages }
  })
  const rpc = { threads: { history, subscribe: async () => never() } } as unknown as Rpc
  return { history, wrapper: ({ children }: { children: ReactNode }) => createElement(RpcContext.Provider, { value: rpc }, children) }
}

test('N1: đổi bot trong lúc "Tải thêm" đang chờ: tin của bot cũ không lọt sang bot mới', async () => {
  history.replaceState(null, '', '/app/b1#msg-m50@50')
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const { wrapper } = switchRpc(gate, range(49, 51))
  const { result, rerender } = renderHook(({ id }) => useThread(id), { wrapper, initialProps: { id: 'b1' } })
  await waitFor(() => expect(result.current.gaps.length).toBe(1))
  act(() => { void result.current.loadGap(result.current.gaps[0]!) })
  history.replaceState(null, '', '/app/b2')
  rerender({ id: 'b2' })
  await waitFor(() => expect(result.current.messages.map((m) => m.id)).toEqual(['b2m']))
  release()
  await flush()
  expect(result.current.messages.map((m) => m.id)).toEqual(['b2m'])
  expect(result.current.gaps).toEqual([])
})

test('N1: đổi bot trong lúc lấp khoảng hở nhỏ tự động đang chờ: không gộp tin cũ', async () => {
  history.replaceState(null, '', '/app/b1#msg-m450@450')
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const { history: h, wrapper } = switchRpc(gate, range(449, 451))
  const { result, rerender } = renderHook(({ id }) => useThread(id), { wrapper, initialProps: { id: 'b1' } })
  await waitFor(() => expect(h.mock.calls.some(([i]) => (i as Q).beforeSeq === 499)).toBe(true))
  history.replaceState(null, '', '/app/b2')
  rerender({ id: 'b2' })
  await waitFor(() => expect(result.current.messages.map((m) => m.id)).toEqual(['b2m']))
  release()
  await flush()
  expect(result.current.messages.map((m) => m.id)).toEqual(['b2m'])
})

test('N2: neo có seq mà tin đã mất: trang quanh seq không được gộp vào danh sách', async () => {
  const { wrapper } = rpcFor({ around: () => [msg('m8', 8), msg('m10', 10)] })
  const { result } = renderHook(() => useThread('b1'), { wrapper })
  await waitFor(() => expect(result.current.anchorGone).toBe(1))
  expect(result.current.messages.map((m) => m.id)).toEqual(['m499', 'm500'])
  expect(result.current.gaps).toEqual([])
})
