export interface FileMeta { id: string; name: string; mime: string; size: number }

export interface UploadOptions { onProgress?: (percent: number) => void; signal?: AbortSignal }
const UPLOAD_MAX = 50 * 1024 * 1024

/** Tải tệp chat lên (tới 50 MB): thân là chính tệp. Dùng XMLHttpRequest vì fetch không báo tiến độ gửi. */
export function uploadFile(botId: string, file: File, o: UploadOptions = {}): Promise<FileMeta> {
  if (file.size > UPLOAD_MAX) return Promise.reject(new Error('Tệp vượt 50 MB'))
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest()
    x.open('POST', '/api/files/upload')
    x.withCredentials = true
    x.setRequestHeader('content-type', file.type || 'application/octet-stream')
    x.setRequestHeader('x-bot-id', botId)
    x.setRequestHeader('x-file-size', String(file.size))
    x.setRequestHeader('x-file-name', encodeURIComponent(file.name))
    x.upload.onprogress = (e) => { if (e.lengthComputable && e.total) o.onProgress?.(Math.round((e.loaded / e.total) * 100)) }
    x.onload = () => {
      let body: (FileMeta & { message?: string }) | undefined
      try { body = JSON.parse(x.responseText) } catch { /* trang lỗi của proxy không phải JSON */ }
      if (x.status >= 200 && x.status < 300 && body) resolve(body)
      else reject(new Error(body?.message ?? 'Không tải lên được tệp'))
    }
    x.onerror = () => reject(new Error('Mất kết nối khi tải lên'))
    x.onabort = () => reject(new Error('Đã huỷ tải lên'))
    o.signal?.addEventListener('abort', () => x.abort(), { once: true })
    x.send(file)
  })
}

export const fmtSize = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} MB`

export const isImage = (mime: string) => mime.startsWith('image/') && mime !== 'image/svg+xml'

/** Bỏ chip trước khi gửi: xoá hẳn tệp đã tải lên. Không được thì máy chủ tự dọn sau 24 giờ. */
export const discardUpload = (id: string) => { void fetch(`/api/files/${id}/unsent`, { method: 'DELETE', credentials: 'include' }).catch(() => {}) }
