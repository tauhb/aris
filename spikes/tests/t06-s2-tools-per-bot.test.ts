import { afterAll, beforeAll, expect, test } from 'vitest'
import { startMockGateway, type MockGateway } from '../gateway/mock-gateway.ts'
import { startControl, type Control } from '../harness/control-server.ts'
import { startRunner, type Runner } from '../harness/runner.ts'

let gw: MockGateway, control: Control, runner: Runner
beforeAll(async () => {
  gw = await startMockGateway()
  gw.script({ when: (r) => JSON.stringify(r.messages).includes('gọi echo') && r.lastRole === 'user', reply: { toolCall: { name: 'aris_echo', args: { text: 'pong' } } } })
  control = await startControl()
  runner = await startRunner({ controlUrl: control.url, gatewayUrl: gw.url })
  await control.waitFor((m) => m.type === 'hello')
})
afterAll(async () => { await runner?.stop(); await control?.close(); await gw?.close() })

test('S2: bot chỉ thấy tool được gán cho nó', async () => {
  control.send({ type: 'session.ensure', botId: 'lan', model: 'mock-a', tools: ['aris_echo'] })
  control.send({ type: 'session.ensure', botId: 'tin', model: 'mock-a', tools: ['aris_time'] })
  await control.waitFor((m) => m.type === 'ensured' && m.botId === 'tin')
  control.send({ type: 'session.prompt', botId: 'lan', runId: 'a', mode: 'followup', text: 'xem tool lan' })
  control.send({ type: 'session.prompt', botId: 'tin', runId: 'b', mode: 'followup', text: 'xem tool tin' })
  await control.waitFor((m) => m.botId === 'lan' && m.eventType === 'turn/end')
  await control.waitFor((m) => m.botId === 'tin' && m.eventType === 'turn/end')
  const lan = gw.requests.find((r) => JSON.stringify(r.messages).includes('xem tool lan'))!
  const tin = gw.requests.find((r) => JSON.stringify(r.messages).includes('xem tool tin'))!
  expect(lan.toolNames).toContain('aris_echo')
  expect(lan.toolNames).not.toContain('aris_time')
  expect(tin.toolNames).toContain('aris_time')
  expect(tin.toolNames).not.toContain('aris_echo')
})

test('S2: tool riêng chạy được và kết quả quay về model', async () => {
  control.send({ type: 'session.prompt', botId: 'lan', runId: 'c', mode: 'followup', text: 'gọi echo' })
  await control.waitFor((m) => m.botId === 'lan' && m.eventType === 'tool/result')
  await control.waitFor((m) => m.botId === 'lan' && m.eventType === 'turn/end' && control.messages.filter((x) => x.botId === 'lan' && x.eventType === 'turn/end').length >= 2)
  const toolReq = gw.requests.find((r) => r.lastRole === 'tool')
  expect(JSON.stringify(toolReq?.messages)).toContain('pong')
})
