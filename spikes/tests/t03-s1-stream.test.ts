import { afterAll, beforeAll, expect, test } from 'vitest'
import { startMockGateway, type MockGateway } from '../gateway/mock-gateway.ts'
import { startControl, type Control } from '../harness/control-server.ts'
import { startRunner, type Runner } from '../harness/runner.ts'

let gw: MockGateway, control: Control, runner: Runner
beforeAll(async () => {
  gw = await startMockGateway({ chunkDelayMs: 5 })
  control = await startControl()
  runner = await startRunner({ controlUrl: control.url, gatewayUrl: gw.url })
  await control.waitFor((m) => m.type === 'hello')
})
afterAll(async () => { await runner?.stop(); await control?.close(); await gw?.close() })

test('S1: ensure → prompt → nhận token stream và turn/end bền', async () => {
  control.send({ type: 'session.ensure', botId: 'lan', model: 'mock-a' })
  const ensured = await control.waitFor((m) => m.type === 'ensured' && m.botId === 'lan')
  expect(ensured.sessionId).toBe('bot-lan#1')

  control.send({ type: 'session.prompt', botId: 'lan', runId: 'r1', mode: 'followup', text: 'xin chào Lan' })
  await control.waitFor((m) => m.type === 'event.durable' && m.botId === 'lan' && m.eventType === 'turn/end')

  const streamed = control.messages.filter((m) => m.type === 'stream.chunk' && m.runId === 'r1').map((m) => m.text).join('')
  expect(streamed).toBe('OK: xin chào Lan')
  const finalMsg = control.messages.find((m) => m.type === 'event.durable' && m.eventType === 'assistant/message')
  expect(JSON.stringify(finalMsg.data)).toContain('OK: xin chào Lan')
  expect(gw.requests.at(-1)?.auth).toBe('Bearer test-runner-token')
})
