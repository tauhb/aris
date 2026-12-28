import { afterAll, beforeAll, expect, test } from 'vitest'
import { startMockGateway, type MockGateway } from '../gateway/mock-gateway.ts'
import { startControl, type Control } from '../harness/control-server.ts'
import { startRunner, type Runner } from '../harness/runner.ts'

let gw: MockGateway, control: Control, runner: Runner
beforeAll(async () => {
  gw = await startMockGateway()
  control = await startControl()
  runner = await startRunner({ controlUrl: control.url, gatewayUrl: gw.url })
  await control.waitFor((m) => m.type === 'hello')
})
afterAll(async () => { await runner?.stop(); await control?.close(); await gw?.close() })

test('S4: hai bot trong một runner dùng hai model khác nhau, chạy song song', async () => {
  control.send({ type: 'session.ensure', botId: 'lan', model: 'mock-a' })
  control.send({ type: 'session.ensure', botId: 'tin', model: 'mock-b' })
  await control.waitFor((m) => m.type === 'ensured' && m.botId === 'lan')
  await control.waitFor((m) => m.type === 'ensured' && m.botId === 'tin')
  control.send({ type: 'session.prompt', botId: 'lan', runId: 'a', mode: 'followup', text: 'câu của Lan' })
  control.send({ type: 'session.prompt', botId: 'tin', runId: 'b', mode: 'followup', text: 'câu của Tín' })
  await control.waitFor((m) => m.type === 'event.durable' && m.botId === 'lan' && m.eventType === 'turn/end')
  await control.waitFor((m) => m.type === 'event.durable' && m.botId === 'tin' && m.eventType === 'turn/end')
  const byText = (t: string) => gw.requests.find((r) => JSON.stringify(r.messages).includes(t))
  expect(byText('câu của Lan')?.model).toBe('mock-a')
  expect(byText('câu của Tín')?.model).toBe('mock-b')
  expect(gw.requests.every((r) => r.auth === 'Bearer test-runner-token')).toBe(true)
})
