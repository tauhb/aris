// NC11: tìm transcript bản đơn giản. Lõi tìm nằm ở @aris/db (NC23a: searchMessages, dùng chung với tìm tin trong web); đây chỉ giữ
// hình dạng trả lời của /v1/search: 50 kết quả, chỉ thread bot và api của chính người gọi trong space của khoá.
import { foldSearch, searchMessages, SearchCursorError, type Tx } from '@aris/db'
import { ApiFail } from './errors.ts'

export const foldVi = foldSearch

export async function searchTranscripts(read: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>, master: Buffer, p: { userId: string; spaceId: string; botId?: string; q: string; cursor?: string; signal?: AbortSignal }) {
  try {
    const r = await searchMessages(read, master, { userId: p.userId, spaceIds: [p.spaceId], botId: p.botId, q: p.q, cursor: p.cursor, groups: false, limit: 50, signal: p.signal })
    return { results: r.results.map((h) => ({ conversationId: h.threadId, messageId: h.messageId, role: h.role, createdAt: h.createdAt, snippet: h.snippet })), cursor: r.cursor }
  } catch (e) {
    if (e instanceof SearchCursorError) throw new ApiFail('bad_request', e.message)
    throw e
  }
}
