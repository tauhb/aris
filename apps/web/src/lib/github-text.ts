import { TEAM_FILE_MAX_BYTES } from '@aris/contracts'

const PRIVATE = 'Chưa đọc được tệp này. Nếu kho riêng tư, hãy tải tệp về máy rồi chọn tệp.'

/**
 * Tải chữ của một tệp trên raw.githubusercontent.com bằng trình duyệt (máy chủ aris không truy cập đường dẫn của người dùng).
 * Không theo chuyển hướng, không gửi cookie, hạn 15 giây, đọc tối đa 1 MB. url đã qua githubRawUrl.
 */
export async function fetchGithubText(url: string, fetchFn: typeof fetch = fetch): Promise<string> {
  let res: Response
  try { res = await fetchFn(url, { redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(15_000) }) } catch { throw new Error('Không tải được tệp từ GitHub.') }
  if (!res.ok) throw new Error(res.status === 404 || res.status === 403 ? PRIVATE : 'Không tải được tệp từ GitHub.')
  const reader = res.body?.getReader()
  if (!reader) return res.text()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > TEAM_FILE_MAX_BYTES) { void reader.cancel(); throw new Error('Tệp quá 1 MB.') }
    chunks.push(value)
  }
  const all = new Uint8Array(size)
  let at = 0
  for (const c of chunks) { all.set(c, at); at += c.byteLength }
  return new TextDecoder().decode(all)
}
