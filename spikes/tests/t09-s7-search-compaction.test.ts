import { afterAll, beforeAll, expect, test } from 'vitest'
import { startMockGateway, type MockGateway } from '../gateway/mock-gateway.ts'
import { startControl, type Control } from '../harness/control-server.ts'
import { startRunner, type Runner } from '../harness/runner.ts'

let gw: MockGateway, control: Control, runner: Runner
beforeAll(async () => {
  gw = await startMockGateway()
  // Câu trả lời dài để đẩy context, ép compaction (context của mock-a là 65.536 token).
  gw.script({ when: (r) => r.lastRole === 'user' && !JSON.stringify(r.messages[0]?.content ?? '').toLowerCase().includes('summar'), reply: { text: 'Dạ. '.repeat(1500) } })
  control = await startControl()
  runner = await startRunner({ controlUrl: control.url, gatewayUrl: gw.url })
  await control.waitFor((m) => m.type === 'hello')
  control.send({ type: 'session.ensure', botId: 'lan', model: 'mock-a' })
  await control.waitFor((m) => m.type === 'ensured')
})
afterAll(async () => { await runner?.stop(); await control?.close(); await gw?.close() })

test('S7: 60 lượt dài kích hoạt compaction, mã đơn cũ vẫn tìm được', async () => {
  control.send({ type: 'session.prompt', botId: 'lan', runId: 'seed', mode: 'followup', text: 'Ghi nhớ mã đơn DH-20931 của chị Trang' })
  for (let i = 0; i < 60; i++) {
    control.send({ type: 'session.prompt', botId: 'lan', runId: `t${i}`, mode: 'followup', text: `việc số ${i}` })
    await control.waitFor(() => control.messages.filter((m) => m.eventType === 'turn/end').length >= i + 2, 120_000)
  }
  const compactions = control.messages.filter((m) => m.eventType === 'compaction/summary').length
  expect(compactions).toBeGreaterThan(0)
  control.send({ type: 'history.search', botId: 'lan', query: 'DH-20931' })
  const res = await control.waitFor((m) => m.type === 'history.result')
  expect(res.hits).toBeGreaterThan(0)
})
