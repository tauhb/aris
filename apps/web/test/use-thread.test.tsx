import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import type { ReactNode } from 'react'
import { useThread } from '../src/chat/useThread.ts'
import { RpcContext } from '../src/lib/rpc.ts'

const msg = (seq: number) => ({ id: `m${seq}`, seq, role: 'user', blocks: [], runId: null, authorId: null, createdAt: new Date(), reactions: [] })

/** Luồng 120 tin; không có beforeSeq thì trả 50 tin cuối, giống server. */
function fakeThreads() {
  const calls: Array<{ beforeSeq?: number }> = []
  const all = Array.from({ length: 120 }, (_, i) => msg(i + 1))
  const rpc = {
    threads: {
      history: async (i: { beforeSeq?: number; limit?: number }) => {
        calls.push({ beforeSeq: i.beforeSeq })
        const before = all.filter((m) => m.seq < (i.beforeSeq ?? 121))
        return { threadId: 't', eventSeq: 0, messages: before.slice(-(i.limit ?? 50)), active: null }
      },
      subscribe: async (_: unknown, o?: { signal?: AbortSignal }) => (async function* () {
        await new Promise((_r, rej) => o?.signal?.addEventListener('abort', () => rej(new Error('huỷ'))))
      })(),
    },
  }
  return { rpc, calls }
}

function Count() {
  const s = useThread('b1')
  return <p>{s.loaded ? `có ${s.messages.length}, đầu ${s.messages[0]?.seq}` : 'đang tải'}</p>
}
const mount = (rpc: unknown, ui: ReactNode) => render(<RpcContext.Provider value={rpc as never}>{ui}</RpcContext.Provider>)
afterEach(() => { history.replaceState(null, '', '/') })

test('neo tới tin ngoài trang đã tải: tải thêm tin cũ tới khi có, không trùng tin', async () => {
  history.replaceState(null, '', '/#msg-m3')
  const f = fakeThreads()
  mount(f.rpc, <Count />)
  await screen.findByText('có 120, đầu 1')
  expect(f.calls).toEqual([{ beforeSeq: undefined }, { beforeSeq: 71 }])
})

test('bấm mở tin cũ sau khi đã tải (hashchange) cũng tải thêm', async () => {
  const f = fakeThreads()
  mount(f.rpc, <Count />)
  await screen.findByText('có 50, đầu 71')
  history.replaceState(null, '', '/#msg-m60')
  window.dispatchEvent(new HashChangeEvent('hashchange'))
  await screen.findByText('có 120, đầu 1')
})

test('không có neo, hoặc neo đã có trong trang: không tải thêm', async () => {
  history.replaceState(null, '', '/#msg-m100')
  const f = fakeThreads()
  mount(f.rpc, <Count />)
  await screen.findByText('có 50, đầu 71')
  await waitFor(() => expect(f.calls).toEqual([{ beforeSeq: undefined }]))
})

test('neo không tồn tại: dừng khi hết tin', async () => {
  history.replaceState(null, '', '/#msg-khong-co')
  const f = fakeThreads()
  mount(f.rpc, <Count />)
  await screen.findByText('có 120, đầu 1')
  await waitFor(() => expect(f.calls.at(-1)).toEqual({ beforeSeq: 1 }))
})

test('cuộc mật: history và subscribe gọi với sealedThreadId', async () => {
  const seen: unknown[] = []
  const rpc = {
    threads: {
      history: async (i: unknown) => { seen.push(i); return { threadId: 't-mat', eventSeq: 0, messages: [msg(1)], active: null } },
      subscribe: async (i: unknown, o?: { signal?: AbortSignal }) => { seen.push(i); return (async function* () { await new Promise((_r, rej) => o?.signal?.addEventListener('abort', () => rej(new Error('huỷ')))) })() },
    },
  }
  function Sealed() {
    const s = useThread('b1', undefined, null, null, null, 't-mat')
    return <p>{s.loaded ? `mật ${s.messages.length}` : 'đang tải'}</p>
  }
  mount(rpc, <Sealed />)
  await screen.findByText('mật 1')
  await waitFor(() => expect(seen).toEqual([{ botId: 'b1', sealedThreadId: 't-mat' }, { botId: 'b1', afterSeq: 0, sealedThreadId: 't-mat' }]))
})
