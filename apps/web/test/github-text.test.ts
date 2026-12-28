import { expect, test, vi } from 'vitest'
import { fetchGithubText } from '../src/lib/github-text.ts'

const ok = (text: string) => vi.fn(async (_url: string, _init?: RequestInit) => new Response(text, { status: 200 }))

test('tải chữ với redirect: error và tín hiệu hạn giờ', async () => {
  const f = ok('# xin chào')
  expect(await fetchGithubText('https://raw.githubusercontent.com/a/b/main/c.md', f as never)).toBe('# xin chào')
  const init = f.mock.calls[0]![1] as RequestInit
  expect(init.redirect).toBe('error')
  expect(init.signal).toBeInstanceOf(AbortSignal)
  expect(init.credentials).toBe('omit')
})

test.each([[404], [403]])('mã %i báo chưa đọc được, gợi ý tải về', async (status) => {
  await expect(fetchGithubText('https://raw.githubusercontent.com/a/b/main/c.md', (async () => new Response('', { status })) as never))
    .rejects.toThrow('Chưa đọc được tệp này. Nếu kho riêng tư, hãy tải tệp về máy rồi chọn tệp.')
})

test('mạng lỗi hay chuyển hướng thì báo không tải được', async () => {
  await expect(fetchGithubText('https://raw.githubusercontent.com/a/b/main/c.md', (async () => { throw new TypeError('x') }) as never))
    .rejects.toThrow('Không tải được tệp từ GitHub.')
})

test('quá 1 MB thì dừng đọc và báo', async () => {
  await expect(fetchGithubText('https://raw.githubusercontent.com/a/b/main/c.md', ok('x'.repeat(1024 * 1024 + 1)) as never)).rejects.toThrow('Tệp quá 1 MB.')
})
