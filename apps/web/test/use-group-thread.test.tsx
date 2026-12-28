import { render, screen, waitFor } from '@testing-library/react'
import { expect, test } from 'vitest'
import { useGroupThread } from '../src/chat/useGroupThread.ts'
import { RpcContext } from '../src/lib/rpc.ts'
import { fakeRpc } from './fake-rpc.ts'

let last: ReturnType<typeof useGroupThread> | null = null
function Probe() {
  const s = useGroupThread('g1')
  last = s
  return <p>{s.loaded ? `chạy ${Object.keys(s.running).length}, nháp ${s.drafts.r2 ?? ''}` : 'đang tải'}</p>
}

test('nhóm: history có một lượt đang chạy, subscribe thêm bot thứ hai đang gõ', async () => {
  const f = fakeRpc({
    groupHistory: { g1: { messages: [], runBots: {}, people: { u1: 'Minh Anh' }, active: [{ runId: 'r1', botId: 'lan', draft: 'Lan đang' }] } },
    groupEvents: { g1: [
      { seq: 1, event: { type: 'run.started', runId: 'r2', botId: 'binh' } },
      { seq: 2, event: { type: 'thread.progress', runId: 'r2', delta: 'Bình gõ' } },
    ] },
  })
  render(<RpcContext.Provider value={f.rpc}><Probe /></RpcContext.Provider>)
  await screen.findByText('chạy 2, nháp Bình gõ')
  expect(last!.running).toEqual({ r1: 'lan', r2: 'binh' })
  expect(last!.drafts).toEqual({ r1: 'Lan đang', r2: 'Bình gõ' })
  expect(last!.people).toEqual({ u1: 'Minh Anh' })
  expect(f.calls.some(([n, i]) => n === 'groups.subscribe' && (i as { afterSeq: number }).afterSeq === 0)).toBe(true)
})

test('nhóm: tin trực tiếp của người chưa có trong people thì tải tên người đó, không hiện "Thành viên"', async () => {
  const f = fakeRpc({
    groupHistory: { g1: { messages: [], runBots: {}, people: { u1: 'Minh Anh' }, active: [] } },
    groupEvents: { g1: [
      { seq: 1, event: { type: 'thread.message.created', message: { id: 'm7', seq: 7, role: 'user', runId: null, blocks: [{ type: 'text', text: 'chào' }], createdAt: new Date(), replyToId: null, reactions: [], via: null, rating: null, authorId: 'u2' } } },
    ] },
  })
  // Máy chủ thật trả people theo các tin của trang: trang một tin quanh tin mới có tên người gửi.
  const history = f.rpc.groups.history
  f.rpc.groups.history = (async (i: { id: string; beforeSeq?: number; limit?: number }) => {
    const h = await history(i as never)
    return i.beforeSeq ? { ...h, people: { u2: 'Bảo' } } : h
  }) as typeof history
  render(<RpcContext.Provider value={f.rpc}><Probe /></RpcContext.Provider>)
  await waitFor(() => expect(last!.people).toEqual({ u1: 'Minh Anh', u2: 'Bảo' }))
  expect(f.calls.some(([n, i]) => n === 'groups.history' && (i as { beforeSeq?: number; limit?: number }).beforeSeq === 8 && (i as { limit?: number }).limit === 1)).toBe(true)
})

test('nhóm: dòng chọn bot và lượt im lặng của history vào state', async () => {
  const route = { messageId: 'm1', status: 'decided' as const, reason: 'fits_role' as const, botIds: ['lan'], runIds: ['r1'] }
  const f = fakeRpc({ groupHistory: { g1: { messages: [], runBots: {}, people: {}, active: [], routes: [route], skippedRuns: ['r1'] } } })
  render(<RpcContext.Provider value={f.rpc}><Probe /></RpcContext.Provider>)
  await screen.findByText('chạy 0, nháp')
  expect(last!.routes).toEqual({ m1: route })
  expect(last!.skippedRuns).toEqual(['r1'])
})
