// Việc 4: chuyển tệp lớn giữa runtime và máy theo mảnh 1 MiB.
import { randomBytes } from 'node:crypto'
import { expect, test } from 'vitest'
import { handleBridgeCall } from '../src/computers/bridge-calls.ts'
import { openMachineFile, writeMachineFile } from '../src/computers/file-transfer.ts'

const MB = 1 << 20
async function* cut(data: Buffer) { for (let i = 0; i < data.length; i += MB) yield data.subarray(i, i + MB) }
const src = (data: Buffer) => ({ size: data.length, chunks: cut(data) })
function machine(caps: string[]) {
  const sent: Array<{ method: string; params: Record<string, unknown>; followUp: boolean }> = []
  return { sent, m: { caps: async () => caps, call: async (method: string, params: unknown, followUp: boolean) => { sent.push({ method, params: params as Record<string, unknown>, followUp }) } } }
}

test('tới 10 MB ghi một lệnh fs.write như cũ, không cần cap fs.chunk', async () => {
  const data = randomBytes(9 * MB)
  const { sent, m } = machine(['shell', 'fs'])
  await writeMachineFile(m, 'uploads/a.bin', src(data))
  expect(sent.map((s) => s.method)).toEqual(['fs.write'])
  expect(Buffer.from(String(sent[0]!.params.content), 'base64').equals(data)).toBe(true)
})

test('trên 10 MB: hand cũ thì báo cập nhật, chưa gửi lệnh nào; hand mới nhận từng mảnh, chỉ mảnh đầu qua duyệt', async () => {
  const data = randomBytes(11 * MB + 3)
  const old = machine(['shell', 'fs'])
  await expect(writeMachineFile(old.m, 'uploads/a.bin', src(data))).rejects.toThrow('aris-hand bản cũ')
  expect(old.sent).toEqual([])
  const { sent, m } = machine(['shell', 'fs', 'fs.chunk'])
  await writeMachineFile(m, 'uploads/a.bin', src(data))
  expect(new Set(sent.map((s) => s.method))).toEqual(new Set(['fs.writeChunk']))
  expect(sent.map((s) => s.followUp)).toEqual([false, ...Array(11).fill(true)])
  expect(sent.map((s) => s.params.offset)).toEqual(Array.from({ length: 12 }, (_, i) => i * MB))
  expect(new Set(sent.map((s) => s.params.uploadId)).size).toBe(1)
  expect(sent.every((s) => s.params.total === data.length && String(s.params.content).length < 2 * MB)).toBe(true)
})

test('đọc theo mảnh: mảnh đầu qua duyệt, sau đó ghim đúng máy; tệp đổi cỡ giữa chừng thì dừng', async () => {
  const data = randomBytes(2 * MB + 5)
  const opts: Array<{ internal?: boolean; computerId?: string }> = []
  let grow = false
  const manager = {
    forBot: async () => 'may-1',
    call: async (_bot: string, _method: string, p: { offset: number; length: number }, _ms: number, o: { internal?: boolean; computerId?: string }) => {
      opts.push(o)
      return { content: data.subarray(p.offset, p.offset + p.length).toString('base64'), size: data.length + (grow && p.offset ? 1 : 0) }
    },
  }
  const read = async () => { const f = await openMachineFile(manager as never, { botId: 'b1' }, 'x'); const out: Buffer[] = []; for await (const c of f.chunks) out.push(c); return Buffer.concat(out) }
  expect((await read()).equals(data)).toBe(true)
  expect(opts.map((o) => [o.internal, o.computerId])).toEqual([[false, 'may-1'], [true, 'may-1'], [true, 'may-1']])
  grow = true
  await expect(read()).rejects.toThrow('đã đổi')
})

test('máy sandbox chạy image cũ: báo đang chờ cập nhật, không bảo người dùng cập nhật aris-hand', async () => {
  const { sent, m } = machine(['shell', 'fs'])
  await expect(writeMachineFile({ ...m, sandbox: true }, 'uploads/a.bin', src(randomBytes(11 * MB)))).rejects.toThrow('Máy của bot đang chờ cập nhật, thử lại sau ít phút')
  expect(sent).toEqual([])
})

test('attach_file: lưu vào chat lỗi ở DB thì bot nhận câu chung, không thấy lỗi thô', async () => {
  const manager = { forBot: async () => 'may-1', call: async () => ({ content: Buffer.from('a').toString('base64'), size: 1 }) }
  const db = { transaction: async () => { throw new Error('relation "file" does not exist') } }
  const r = await handleBridgeCall({ manager, db, master: randomBytes(32), projector: {}, scope: 'space:s1' } as never, { type: 'computer.call', callId: 'c', botId: 'b1', tool: 'attach_file', args: { path: 'a.txt' } })
  expect(r).toMatchObject({ ok: false, text: '[INTERNAL] Không lưu được tệp vào chat, thử lại sau.' })
})
