// NC4 Kênh Email: lỗi nodemailer/SMTP → SendError có phân loại. Thông điệp cố định, không chứa địa chỉ hay thông điệp gốc của máy chủ.
import { SendError } from '../adapters/types.ts'

const NETWORK = new Set(['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND'])

export function smtpSendError(e: unknown): SendError {
  if (e instanceof SendError) return e
  const { code, responseCode } = (e ?? {}) as { code?: unknown; responseCode?: unknown }
  const rc = typeof responseCode === 'number' ? responseCode : undefined
  const detail = rc ? `smtp:${rc}` : undefined
  if (code === 'EAUTH' || rc === 530 || rc === 534 || rc === 535) return new SendError('permanent', 'auth', 'Sai mật khẩu SMTP', undefined, detail)
  if (typeof code === 'string' && NETWORK.has(code) && !rc) return new SendError('temporary', 'network', 'Gửi thư lỗi tạm', undefined, detail)
  if (rc === 421 || rc === 450 || rc === 451 || rc === 452) return new SendError('temporary', 'rate', 'Gửi thư lỗi tạm', undefined, detail)
  if (rc === 552) return new SendError('permanent', 'bad_request', 'Thư quá lớn', undefined, detail)
  if (rc === 550 || rc === 551 || rc === 553 || rc === 554) return new SendError('permanent', 'gone', 'Máy chủ từ chối người nhận', undefined, detail)
  if (rc && rc >= 500) return new SendError('permanent', 'bad_request', 'Máy chủ thư từ chối thư', undefined, detail)
  return new SendError('temporary', 'upstream', 'Gửi thư lỗi tạm', undefined, detail)
}
