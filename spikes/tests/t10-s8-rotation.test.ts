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
  control.send({ type: 'session.ensure', botId: 'lan', model: 'mock-a' })
  await control.waitFor((m) => m.type === 'ensured')
})
afterAll(async () => { await runner?.stop(); await control?.close(); await gw?.close() })

test('S8: xoay segment khi rảnh, segment mới vẫn mang ngữ cảnh gần nhất', async () => {
  control.send({ type: 'session.prompt', botId: 'lan', runId: 'a', mode: 'followup', text: 'Khách VIP tên Nguyễn Thu Trang' })
  await control.waitFor((m) => m.eventType === 'turn/end')
  control.send({ type: 'session.rotate', botId: 'lan' })
  const rotated = await control.waitFor((m) => m.type === 'rotated')
  expect(rotated.sessionId).toBe('bot-lan#2')
  expect(rotated.ms).toBeLessThan(3000)
  control.send({ type: 'session.prompt', botId: 'lan', runId: 'b', mode: 'followup', text: 'Khách VIP tên gì?' })
  await control.waitFor((m) => m.eventType === 'turn/end' && control.messages.filter((x) => x.eventType === 'turn/end').length >= 2)
  const req = gw.requests.find((r) => JSON.stringify(r.messages).includes('Khách VIP tên gì?'))!
  expect(JSON.stringify(req.messages)).toContain('Nguyễn Thu Trang')
})
