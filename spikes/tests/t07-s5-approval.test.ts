import { afterAll, beforeAll, expect, test } from 'vitest'
import { startMockGateway, type MockGateway } from '../gateway/mock-gateway.ts'
import { startControl, type Control } from '../harness/control-server.ts'
import { startRunner, type Runner } from '../harness/runner.ts'

let gw: MockGateway, control: Control, runner: Runner
beforeAll(async () => {
  gw = await startMockGateway()
  gw.script({ when: (r) => r.lastUserText === 'tạo file' && r.lastRole === 'user', reply: { toolCall: { name: 'bash', args: { command: 'echo aris > ../ngoai-workspace.txt', description: 'Ghi file ngoài workspace', sandbox_permissions: 'danger-full-access', justification: 'Người dùng yêu cầu ghi file' } } } })
  control = await startControl()
  runner = await startRunner({ controlUrl: control.url, gatewayUrl: gw.url })
  await control.waitFor((m) => m.type === 'hello')
  control.send({ type: 'session.ensure', botId: 'lan', model: 'mock-a' })
  await control.waitFor((m) => m.type === 'ensured')
})
afterAll(async () => { await runner?.stop(); await control?.close(); await gw?.close() })

test('S5: lệnh cần duyệt sinh card.request và chạy sau khi allowed-once', async () => {
  control.send({ type: 'session.prompt', botId: 'lan', runId: 'a', mode: 'followup', text: 'tạo file' })
  const card = await control.waitFor((m) => m.type === 'card.request' && m.botId === 'lan')
  expect(card.toolName).toBe('bash')
  control.send({ type: 'approval.answer', cardId: card.cardId, decision: 'allowed-once' })
  const decided = await control.waitFor((m) => m.botId === 'lan' && m.eventType === 'approval/decided')
  expect(JSON.stringify(decided.data)).toContain('allowed-once')
})

test('S5: nhắn tiếp khi thẻ đang chờ thì không làm treo bot', async () => {
  control.send({ type: 'session.prompt', botId: 'lan', runId: 'b', mode: 'followup', text: 'tạo file' })
  const card = await control.waitFor((m) => m.type === 'card.request' && m.runId !== 'a' && m.cardId !== undefined && control.messages.filter((x) => x.type === 'card.request').length >= 2)
  control.send({ type: 'session.prompt', botId: 'lan', runId: 'b', mode: 'steer', text: 'à mà thôi, khỏi tạo' })
  await new Promise((r) => setTimeout(r, 1500))
  control.send({ type: 'approval.answer', cardId: card.cardId, decision: 'rejected' })
  await control.waitFor((m) => m.botId === 'lan' && m.eventType === 'turn/end' && control.messages.filter((x) => x.eventType === 'turn/end').length >= 2)
  expect(gw.requests.some((r) => JSON.stringify(r.messages).includes('khỏi tạo'))).toBe(true)
})

test('S5: runner restart khi thẻ đang chờ → session resume được, thẻ cũ không còn', async () => {
  control.send({ type: 'session.prompt', botId: 'lan', runId: 'c', mode: 'followup', text: 'tạo file' })
  const before = control.messages.filter((m) => m.type === 'card.request').length
  await control.waitFor(() => control.messages.filter((m) => m.type === 'card.request').length > before)
  const home = runner.homeDir
  await runner.stop()
  runner = await startRunner({ controlUrl: control.url, gatewayUrl: gw.url, homeDir: home })
  await control.waitFor((m) => m.type === 'hello' && control.messages.filter((x) => x.type === 'hello').length >= 2)
  control.send({ type: 'session.ensure', botId: 'lan', model: 'mock-a' })
  const ensured = await control.waitFor((m) => m.type === 'ensured' && m.resumed === true)
  expect(ensured.sessionId).toBe('bot-lan#1')
  control.send({ type: 'session.prompt', botId: 'lan', runId: 'd', mode: 'followup', text: 'sau restart' })
  await control.waitFor((m) => m.eventType === 'turn/end' && m.botId === 'lan' && JSON.stringify(gw.requests.at(-1)?.messages).includes('sau restart'))
})
