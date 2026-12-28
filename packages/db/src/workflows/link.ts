// NC19: link tiếp tục của bước "Chờ link" (/w/resume/<token>). Token ký HMAC, không cần bảng tra.
import { createHmac, timingSafeEqual } from 'node:crypto'

/** Khoá ký link tiếp tục, dẫn xuất từ khoá chủ (ARIS_MASTER_KEY, runtime và API dùng chung): một hàm cho cả hai bên, không thêm biến môi trường. */
export const workflowLinkSecret = (master: Buffer): Buffer => createHmac('sha256', master).update('nc19:workflow-link').digest()

const sign = (runId: string, secret: Buffer) => createHmac('sha256', secret).update(`wf-link${runId}`).digest()

export function linkToken(runId: string, secret: Buffer): string {
  return `${Buffer.from(runId, 'utf8').toString('base64url')}.${sign(runId, secret).toString('base64url')}`
}

/** Trả mã lần chạy nếu chữ ký đúng; sai hoặc hỏng định dạng thì null. So sánh thời gian hằng. */
export function readLinkToken(token: string, secret: Buffer): string | null {
  const parts = token.split('.')
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null
  const runId = Buffer.from(parts[0], 'base64url').toString('utf8')
  const got = Buffer.from(parts[1], 'base64url')
  const want = sign(runId, secret)
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null
  // Chuỗi base64url có nhiều cách viết cho cùng byte: chỉ nhận dạng chuẩn.
  return linkToken(runId, secret) === token ? runId : null
}
