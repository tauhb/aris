// N1: channels lúc tạm dừng chỉ trả /health.
import { expect, test } from 'vitest'
import { servePaused } from '../src/paused.ts'

test('chỉ /health trả 200; webhook trả 503', async () => {
  const port = 39000 + Math.floor(Math.random() * 500)
  void servePaused([{ port, host: '127.0.0.1' }])
  const get = async (path: string) => (await fetch(`http://127.0.0.1:${port}${path}`)).status
  await new Promise((r) => setTimeout(r, 50))
  expect(await get('/health')).toBe(200)
  expect(await get('/hook/telegram/x')).toBe(503)
})
