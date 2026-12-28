import { afterEach, expect, test, vi } from 'vitest'
import { uploadFile } from '../src/lib/files.ts'

class FakeXhr {
  static last: FakeXhr
  method = ''; url = ''; status = 0; responseText = ''; withCredentials = false
  headers: Record<string, string> = {}; body: unknown
  upload: { onprogress?: (e: { lengthComputable: boolean; loaded: number; total: number }) => void } = {}
  onload?: () => void; onerror?: () => void; onabort?: () => void
  constructor() { FakeXhr.last = this }
  open(m: string, u: string) { this.method = m; this.url = u }
  setRequestHeader(k: string, v: string) { this.headers[k] = v }
  send(b: unknown) { this.body = b }
  abort() { this.onabort?.() }
  answer(status: number, body: unknown) { this.status = status; this.responseText = JSON.stringify(body); this.onload?.() }
}
afterEach(() => vi.unstubAllGlobals())

test('gửi thân thô, tên và cỡ ở header, báo phần trăm, trả meta', async () => {
  vi.stubGlobal('XMLHttpRequest', FakeXhr)
  const file = new File(['abcd'], 'bảng giá.pdf', { type: 'application/pdf' })
  const seen: number[] = []
  const done = uploadFile('b1', file, { onProgress: (p) => seen.push(p) })
  const x = FakeXhr.last
  expect([x.method, x.url, x.withCredentials, x.body]).toEqual(['POST', '/api/files/upload', true, file])
  expect(x.headers).toEqual({ 'content-type': 'application/pdf', 'x-bot-id': 'b1', 'x-file-size': '4', 'x-file-name': encodeURIComponent('bảng giá.pdf') })
  x.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 4 })
  expect(seen).toEqual([25])
  x.answer(201, { id: 'f1', name: 'bảng giá.pdf', mime: 'application/pdf', size: 4 })
  expect((await done).id).toBe('f1')
})

test('lỗi máy chủ lấy đúng câu; trên 50 MB báo tại chỗ; huỷ thì abort', async () => {
  vi.stubGlobal('XMLHttpRequest', FakeXhr)
  const a = uploadFile('b1', new File(['a'], 'a.txt'))
  FakeXhr.last.answer(404, { message: 'Không tìm thấy bot' })
  await expect(a).rejects.toThrow('Không tìm thấy bot')
  const big = new File(['a'], 'to.bin'); Object.defineProperty(big, 'size', { value: 50 * 1024 * 1024 + 1 })
  const before = FakeXhr.last
  await expect(uploadFile('b1', big)).rejects.toThrow('Tệp vượt 50 MB')
  expect(FakeXhr.last).toBe(before)
  const stop = new AbortController()
  const c = uploadFile('b1', new File(['a'], 'a.txt'), { signal: stop.signal })
  stop.abort()
  await expect(c).rejects.toThrow('Đã huỷ')
})
