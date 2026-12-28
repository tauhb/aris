import { expect, test } from 'vitest'
import { LineRpc, RpcError } from '../src/agents/rpc.ts'

/** Luồng giả: ghi lại dòng runtime gửi, đẩy dữ liệu về như hand. */
function fakeStream() {
  const sent: string[] = []
  let data: (b: Buffer) => void = () => {}
  let end: () => void = () => {}
  return {
    sent, closed: false,
    write(b: Buffer) { sent.push(b.toString()) },
    close() { this.closed = true },
    onData(cb: (b: Buffer) => void) { data = cb },
    onEnd(cb: () => void) { end = cb },
    push: (b: Buffer | string) => data(Buffer.from(b)),
    finish: () => end(),
  }
}

test('trả lời đúng lời gọi theo id, kể cả đến ngược thứ tự', async () => {
  const s = fakeStream()
  const rpc = new LineRpc(s)
  const a = rpc.call('a', {}), b = rpc.call('b', {})
  const [ma, mb] = s.sent.map((l) => JSON.parse(l))
  expect(ma).toMatchObject({ method: 'a' })
  s.push(`${JSON.stringify({ id: mb.id, result: 'kq-b' })}\n`)
  s.push(`${JSON.stringify({ id: ma.id, result: 'kq-a' })}\n`)
  await expect(a).resolves.toBe('kq-a')
  await expect(b).resolves.toBe('kq-b')
})

test('ghép dòng bị cắt, kể cả cắt giữa ký tự UTF-8', async () => {
  const s = fakeStream()
  const seen: unknown[] = []
  new LineRpc(s, { onNotification: (m, p) => seen.push([m, p]) })
  const line = Buffer.from(`${JSON.stringify({ method: 'n', params: { text: 'Việt' } })}\n`)
  const cut = line.indexOf(Buffer.from('ệ')) + 1
  s.push(line.subarray(0, cut))
  expect(seen).toEqual([])
  s.push(line.subarray(cut))
  expect(seen).toEqual([['n', { text: 'Việt' }]])
})

test('hai tin trong một mảnh và dòng không phải JSON không làm vỡ luồng', () => {
  const s = fakeStream()
  const seen: string[] = []
  new LineRpc(s, { onNotification: (m) => seen.push(m) })
  s.push(`${JSON.stringify({ method: 'a' })}\nkhông phải json\n${JSON.stringify({ method: 'b' })}\n`)
  expect(seen).toEqual(['a', 'b'])
})

test('yêu cầu từ Codex tới handler, kết quả được trả lại đúng id', async () => {
  const s = fakeStream()
  new LineRpc(s, { onRequest: async (m, p) => ({ m, p }) })
  s.push(`${JSON.stringify({ id: 'x1', method: 'hoi', params: { a: 1 } })}\n`)
  await new Promise((r) => setImmediate(r))
  expect(JSON.parse(s.sent[0]!)).toEqual({ id: 'x1', result: { m: 'hoi', p: { a: 1 } } })
})

test('không có handler thì yêu cầu lạ bị trả -32601 ngay, không treo lượt', async () => {
  const s = fakeStream()
  new LineRpc(s)
  s.push(`${JSON.stringify({ id: 7, method: 'la' })}\n`)
  await new Promise((r) => setImmediate(r))
  expect(JSON.parse(s.sent[0]!)).toMatchObject({ id: 7, error: { code: -32601 } })
})

test('handler ném RpcError thì mã lỗi đi về Codex', async () => {
  const s = fakeStream()
  new LineRpc(s, { onRequest: async () => { throw new RpcError(-32601, 'không hỗ trợ') } })
  s.push(`${JSON.stringify({ id: 8, method: 'la' })}\n`)
  await new Promise((r) => setImmediate(r))
  expect(JSON.parse(s.sent[0]!)).toMatchObject({ id: 8, error: { code: -32601, message: 'không hỗ trợ' } })
})

test('Codex trả lỗi thì lời gọi bị từ chối kèm mã', async () => {
  const s = fakeStream()
  const rpc = new LineRpc(s)
  const p = rpc.call('a', {})
  s.push(`${JSON.stringify({ id: JSON.parse(s.sent[0]!).id, error: { code: -32600, message: 'no rollout found' } })}\n`)
  await expect(p).rejects.toMatchObject({ code: -32600, message: 'no rollout found' })
})

test('luồng đứt thì lời gọi đang chờ bị từ chối, lời gọi sau cũng vậy, và báo onEnd', async () => {
  const s = fakeStream()
  let ended = 0
  const rpc = new LineRpc(s, { onEnd: () => { ended += 1 } })
  const p = rpc.call('a', {})
  s.finish()
  await expect(p).rejects.toBeInstanceOf(RpcError)
  await expect(rpc.call('b', {})).rejects.toBeInstanceOf(RpcError)
  expect(ended).toBe(1)
  expect(rpc.ended).toBe(true)
})

test('quá giờ thì lời gọi bị từ chối', async () => {
  const s = fakeStream()
  const rpc = new LineRpc(s)
  await expect(rpc.call('a', {}, 10)).rejects.toThrow(/quá/)
})

test('close đóng luồng', () => {
  const s = fakeStream()
  new LineRpc(s).close()
  expect(s.closed).toBe(true)
})
