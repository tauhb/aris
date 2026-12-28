import { afterAll, beforeAll, expect, test } from 'vitest'
import { startMockGateway, type MockGateway } from '../gateway/mock-gateway.ts'
import { startControl, type Control } from '../harness/control-server.ts'
import { startRunner, type Runner } from '../harness/runner.ts'

let gw: MockGateway, control: Control, runner: Runner
beforeAll(async () => {
  gw = await startMockGateway({ chunkDelayMs: 40 })
  gw.script({ when: (r) => JSON.stringify(r.messages).includes('kể chuyện dài'), reply: { text: 'Ngày xửa ngày xưa có một bot tên Lan làm chăm sóc khách hàng rất chăm chỉ…' } })
  control = await startControl()
  runner = await startRunner({ controlUrl: control.url, gatewayUrl: gw.url })
  await control.waitFor((m) => m.type === 'hello')
  control.send({ type: 'session.ensure', botId: 'lan', model: 'mock-a' })
  await control.waitFor((m) => m.type === 'ensured')
})
afterAll(async () => { await runner?.stop(); await control?.close(); await gw?.close() })

test('S1: steer khi đang stream được đưa vào bước kế tiếp của cùng lượt', async () => {
  control.send({ type: 'session.prompt', botId: 'lan', runId: 'r1', mode: 'followup', text: 'kể chuyện dài' })
  await control.waitFor((m) => m.type === 'stream.chunk' && m.runId === 'r1')
  control.send({ type: 'session.prompt', botId: 'lan', runId: 'r1', mode: 'steer', text: 'ngắn thôi em' })
  await control.waitFor((m) => m.type === 'event.durable' && m.eventType === 'turn/end')
  const sawSteer = gw.requests.some((r) => JSON.stringify(r.messages).includes('ngắn thôi em'))
  expect(sawSteer).toBe(true)
  const turnStarts = control.messages.filter((m) => m.type === 'event.durable' && m.eventType === 'turn/start').length
  expect(turnStarts).toBe(1)
})

test('S1: cancel dừng lượt trong vòng 2 giây', async () => {
  control.send({ type: 'session.prompt', botId: 'lan', runId: 'r2', mode: 'followup', text: 'kể chuyện dài' })
  await control.waitFor((m) => m.type === 'stream.chunk' && m.runId === 'r2')
  const t0 = Date.now()
  control.send({ type: 'session.cancel', botId: 'lan' })
  await control.waitFor((m) => m.type === 'status' && m.status === 'idle' && Date.now() > t0)
  expect(Date.now() - t0).toBeLessThan(2000)
})
