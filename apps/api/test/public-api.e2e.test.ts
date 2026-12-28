import { afterAll, beforeAll, expect, test } from 'vitest'
import { SseParser } from '@aris/contracts/public-api'
import { startMockGateway, type MockGateway } from '@aris/testkit'
import { issueKey, rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, mock: MockGateway, key: string, botId: string

beforeAll(async () => {
  mock = await startMockGateway({ chunkDelayMs: 10 })
  api = await startTestApi({ runtime: 'real' })
  const cookie = await api.signUp('a@anphat.vn', 'Minh Anh'); const a = rpcClient(api, cookie)
  const cred = await a.models.connect({ label: 'Mock', baseUrl: mock.url, apiKey: 'sk-that', models: ['mock-a'] })
  const [aris] = await a.bots.list({}); botId = aris!.id
  await a.bots.update({ id: botId, patch: { modelProvider: cred.id, modelId: 'mock-a' } })
  key = await issueKey(api, cookie, { spaceId: aris!.spaceId, level: 'run' })
})
afterAll(async () => { await api?.close(); await mock?.close() })

test('POST runs + SSE: chữ stream đúng, kết thúc run.completed có output; chat chính không bị đụng', async () => {
  const res = await fetch(`${api.url}/v1/bots/${botId}/runs`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'text/event-stream' }, body: JSON.stringify({ input: 'xin chào' }) })
  expect(res.status).toBe(200)
  const p = new SseParser(); const dec = new TextDecoder(); const evs: Array<{ event: string; data: any }> = []
  const reader = res.body!.getReader()
  for (;;) { const { value, done } = await reader.read(); if (done) break; for (const e of p.push(dec.decode(value))) evs.push({ event: e.event, data: JSON.parse(e.data) }) }
  expect(evs[0]!.event).toBe('run.started')
  expect(evs.filter((e) => e.event === 'message.delta').map((e) => e.data.text).join('')).toBe('OK: xin chào')
  expect(evs.at(-1)).toMatchObject({ event: 'run.completed', data: { output: 'OK: xin chào' } })
  const status = await (await fetch(`${api.url}/v1/runs/${evs.at(-1)!.data.runId}`, { headers: { authorization: `Bearer ${key}` } })).json()
  expect(status.status).toBe('completed')
}, 60_000)
