import { randomUUID } from 'node:crypto'
import { FILE_CHUNK_BYTES, MAX_FILE_BYTES } from '@aris/db'
import type { SessionKey } from '../session-key.ts'
import { HandError } from './hub.ts'
import type { ComputerManager } from './manager.ts'

/** Tệp đọc hay ghi theo mảnh, mỗi mảnh FILE_CHUNK_BYTES (1 MiB, một khung tới hand). */
export interface ChunkedFile { size: number; chunks: AsyncIterable<Buffer> }
const OLD_HAND = 'Máy này dùng aris-hand bản cũ, chưa nhận được tệp trên 10 MB. Cập nhật aris-hand.'
// Máy sandbox do Aris dựng: người dùng không tự cập nhật được.
const OLD_SANDBOX = 'Máy của bot đang chờ cập nhật, thử lại sau ít phút'

/**
 * Đọc tệp trong máy của bot theo mảnh (hand cũ cũng đọc được nhờ offset/length).
 * Mảnh đầu qua bộ duyệt máy ngoài như read_file; các mảnh sau là phần tiếp của cùng lần đọc nên không hỏi lại, và ghim đúng máy đó.
 */
export async function openMachineFile(manager: ComputerManager, m: { botId: string; runId?: string; session?: SessionKey; external?: boolean }, path: string, signal?: AbortSignal): Promise<ChunkedFile> {
  const computerId = await manager.forBot(m.botId)
  const read = (offset: number, internal: boolean) => manager.call<{ content: string; size: number }>(m.botId, 'fs.read', { path, encoding: 'base64', offset, length: FILE_CHUNK_BYTES }, 60_000, { runId: m.runId, session: m.session, external: m.external, internal, computerId, signal })
  const first = await read(0, false)
  const size = first.size
  async function* chunks() {
    for (let offset = 0, r = first; offset < size;) {
      const data = Buffer.from(r.content, 'base64')
      if (r.size !== size || data.length !== Math.min(FILE_CHUNK_BYTES, size - offset)) throw new HandError('CONFLICT', `${path} đã đổi trong lúc đọc, thử lại.`)
      yield data
      offset += data.length
      if (offset < size) r = await read(offset, true)
    }
  }
  return { size, chunks: chunks() }
}

/**
 * Ghi tệp vào máy. Tới 10 MB vẫn một lệnh fs.write như trước (hand cũ chạy được); lớn hơn thì fs.writeChunk, hand phải có cap fs.chunk.
 * `followUp`: mảnh tiếp theo của cùng lần ghi, người gọi không hỏi duyệt lại.
 */
export async function writeMachineFile(m: { sandbox?: boolean; caps(): Promise<string[] | undefined>; call(method: string, params: unknown, followUp: boolean): Promise<unknown> }, path: string, file: ChunkedFile): Promise<void> {
  if (file.size <= MAX_FILE_BYTES) {
    const parts: Buffer[] = []
    for await (const c of file.chunks) parts.push(c)
    await m.call('fs.write', { path, content: Buffer.concat(parts).toString('base64'), encoding: 'base64', createDirs: true }, false)
    return
  }
  // Báo trước khi hỏi duyệt: khỏi bắt người bấm cho một việc không chạy được.
  if (!(await m.caps())?.includes('fs.chunk')) throw new HandError('BAD_PARAMS', m.sandbox ? OLD_SANDBOX : OLD_HAND)
  const uploadId = randomUUID()
  let offset = 0
  for await (const data of file.chunks) {
    await m.call('fs.writeChunk', { path, content: data.toString('base64'), offset, total: file.size, uploadId, createDirs: true }, offset > 0)
    offset += data.length
  }
}
