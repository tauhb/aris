// @vitest-environment node
// Bản cài: Caddy phải chuyển sang API đúng những đường mà dev server chuyển. Thêm đường ở một nơi thì test này bắt cập nhật nơi kia.
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import config from '../vite.config.ts'

/** Khoá proxy của Vite sang mẫu đường của Caddy. Dạng lạ thì ném lỗi. */
function caddyPaths(key: string): string[] {
  if (!key.startsWith('^')) return [`${key}*`]
  const prefix = /^\^(\/[a-z-]+)\/$/.exec(key)
  if (prefix) return [`${prefix[1]}/*`]
  if (key.endsWith('(/|$)')) { const p = key.slice(1, -5); return [p, `${p}/*`] }
  if (key.endsWith('(\\?|$)')) return [key.slice(1, -6)]
  throw new Error(`proxy của vite có dạng chưa biết: ${key}`)
}

test('Caddyfile chuyển sang API đúng danh sách đường của vite.config.ts', () => {
  const caddy = readFileSync(new URL('../../../infra/web/Caddyfile', import.meta.url), 'utf8')
  const line = /^\s*@api path (.+)$/m.exec(caddy)?.[1]?.trim().split(/\s+/) ?? []
  const vite = Object.keys((config as { server: { proxy: Record<string, unknown> } }).server.proxy).flatMap(caddyPaths)
  expect([...line].sort()).toEqual([...vite].sort())
  expect(line).toContain('/hand')
})
