// Phân loại lỗi CSDL dùng chung cho engine và các bước (bước không import engine để tránh vòng import).
import { DrizzleQueryError } from 'drizzle-orm'
import { WorkflowError } from '@aris/db'

/**
 * Lỗi do truy vấn/CSDL (tạm thời hoặc hạ tầng), khác lỗi dữ liệu (giải mã, parse): lỗi SQL thì ném để thử lại sau.
 * Nhận DrizzleQueryError và mã SQLSTATE (2 ký tự lớp + 3 ký tự, lớp là 2 chữ số hoặc P0/XX/HV/F0...); WorkflowError (LIMIT, STALE...) không phải lỗi SQL.
 */
export function isSqlError(e: unknown): boolean {
  for (let x: unknown = e, i = 0; x && typeof x === 'object' && i < 4; x = (x as { cause?: unknown }).cause, i++) {
    if (x instanceof WorkflowError) return false
    if (x instanceof DrizzleQueryError) return true
    const code = (x as { code?: unknown }).code
    if (typeof code === 'string' && /^(?:[0-9]{2}|P0|XX|HV|F0|Z[0-9])[0-9A-Z]{3}$/.test(code)) return true
  }
  return false
}

/**
 * SQLSTATE tạm thời: quá thời gian (57014), deadlock (40P01), giao dịch hoàn tác (40001), khoá bận (55P03); đọc theo chuỗi `cause`.
 * Chỉ dùng ở đường chạy handler (savepoint của bước đã hoàn tác nên chưa làm gì), không bao giờ ở đường áp kết quả của bước có tác dụng.
 */
const TRANSIENT_SQL = new Set(['57014', '40P01', '40001', '55P03'])
export function transientSql(e: unknown): boolean {
  for (let x: unknown = e, i = 0; x && typeof x === 'object' && i < 4; x = (x as { cause?: unknown }).cause, i++) {
    const code = (x as { code?: unknown }).code
    if (typeof code === 'string' && TRANSIENT_SQL.has(code)) return true
  }
  return false
}
