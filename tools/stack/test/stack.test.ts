import { afterAll, expect, test } from 'vitest'
import { startStack, type Stack } from '../src/index.ts'

let s: Stack
afterAll(async () => { await s?.stop() })

test('startStack dựng api, runtime, web; /health và trang web trả lời', async () => {
  // Provider docker của runtime thử sẽ thay aris-egress và xoá máy của dev stack đang chạy (coi là mồ côi).
  process.env.ARIS_COMPUTER_PROVIDER = 'process'
  s = await startStack({ apiPort: 3311, runtimePort: 3312, webPort: 5181 })
  expect(await (await fetch(`${s.apiUrl}/health`)).json()).toEqual({ ok: true })
  expect(await (await fetch(s.webUrl)).text()).toContain('<div id="root">')
  // Kênh khách: listener công khai có /health, không có route nội bộ.
  expect(await (await fetch(`${s.channelsUrl}/health`)).json()).toEqual({ ok: true })
  expect((await fetch(`${s.channelsUrl}/internal/outbox/kick`, { method: 'POST' })).status).toBe(404)
}, 180_000)
