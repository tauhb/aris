import { WIDGET_LIMITS } from '@aris/contracts/widget'
import { openChannelCredential, type ChannelRow } from '@aris/db'
import type { Deps } from '../deps.ts'
import { signToken } from './sign.ts'

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

/** Nhận dạng loại tệp theo byte đầu (không tin tên hay Content-Type khách gửi). Không nhận: trả null. */
export function sniffMime(b: Buffer, name: string): string | null {
  const ext = name.toLowerCase().split('.').pop() ?? ''
  const at = (sig: number[], off = 0) => sig.every((x, i) => b[off + i] === x)
  if (at([0x89, 0x50, 0x4e, 0x47])) return 'image/png'
  if (at([0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (at([0x47, 0x49, 0x46, 0x38])) return 'image/gif'
  if (at([0x52, 0x49, 0x46, 0x46]) && at([0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp'
  if (at([0x25, 0x50, 0x44, 0x46])) return 'application/pdf'
  if (at([0x50, 0x4b, 0x03, 0x04])) return ext === 'docx' ? DOCX : ext === 'xlsx' ? XLSX : null
  if (ext === 'txt' && b.length > 0 && !b.includes(0) && Buffer.from(b.toString('utf8'), 'utf8').equals(b)) return 'text/plain'
  return null
}

/** Chìa ký link tệp của kênh widget. */
export function widgetSignSecret(d: Deps, ch: ChannelRow): string {
  const c = openChannelCredential(d.master, ch)
  if (c.kind !== 'web_widget') throw new Error('kênh không phải web_widget')
  return c.signSecret
}

/** Link tải tệp có chữ ký, sống 24 giờ: `/w/<khoá>/files/<id>?sig=…&exp=…`. */
export function fileUrl(d: Deps, ch: ChannelRow, fileId: string, secret = widgetSignSecret(d, ch)): string {
  const [exp, sig] = signToken(secret, [ch.id, fileId], d.now().getTime() + WIDGET_LIMITS.fileLinkTtlMs).split('.') as [string, string]
  return `${d.env.publicUrl}/w/${ch.publicKey}/files/${fileId}?sig=${sig}&exp=${exp}`
}
