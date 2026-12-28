// NC11: con trỏ phân trang ghép (created_at, id), mờ với người gọi. created_at lấy dạng chữ từ Postgres (đủ micro giây) nên không mất độ chính xác.
import { sql, type SQL } from 'drizzle-orm'
import type { PgColumn } from 'drizzle-orm/pg-core'
import { decodeSearchCursor, encodeSearchCursor, SearchCursorError } from '@aris/db'
import { ApiFail } from './errors.ts'

export const encodeCursor = encodeSearchCursor

export function decodeCursor(raw: string): { ts: string; id: string } {
  try { return decodeSearchCursor(raw) } catch (e) { if (e instanceof SearchCursorError) throw new ApiFail('bad_request', e.message); throw e }
}

/** Điều kiện (created_at, id) < con trỏ, khớp thứ tự created_at DESC, id DESC. */
export const beforeCursor = (createdAt: PgColumn, idCol: PgColumn, c: { ts: string; id: string }): SQL =>
  sql`(${createdAt}, ${idCol}) < (${c.ts}::timestamptz, ${c.id})`
