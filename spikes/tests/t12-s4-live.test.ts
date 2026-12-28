import { afterAll, beforeAll, expect, test } from 'vitest'
import { startControl, type Control } from '../harness/control-server.ts'
import { startRunner, type Runner } from '../harness/runner.ts'

const KEY = process.env.DEEPSEEK_API_KEY
const MODEL = process.env.DEEPSEEK_MODEL ?? 'deepseek-flash'
let control: Control, runner: Runner

beforeAll(async () => {
  if (!KEY) return
  control = await startControl()
  runner = await startRunner({
    controlUrl: control.url, gatewayUrl: 'https://api.deepseek.com/v1', extraPatches: ['live.patch.yml'],
    env: { ARIS_RUNNER_TOKEN: KEY },
  })
  await control.waitFor((m) => m.type === 'hello')
  control.send({ type: 'session.ensure', botId: 'live', model: MODEL, tools: ['aris_echo'] })
  await control.waitFor((m) => m.type === 'ensured')
})
afterAll(async () => { await runner?.stop(); await control?.close() })

const replyOf = (runId: string) => control.messages.filter((m) => m.type === 'stream.chunk' && m.runId === runId).map((m) => m.text).join('')

test.runIf(KEY)('S4-live: DeepSeek trả lời qua route aris-gateway', async () => {
  const t0 = Date.now()
  control.send({ type: 'session.prompt', botId: 'live', runId: 'a', mode: 'followup', text: 'Trả lời đúng một câu tiếng Việt ngắn: thủ đô của Việt Nam là gì?' })
  const first = await control.waitFor((m) => m.type === 'stream.chunk' && m.runId === 'a', 90_000)
  const firstMs = Date.now() - t0
  await control.waitFor((m) => m.eventType === 'turn/end', 120_000)
  console.log('[live] first token ms', firstMs, 'total ms', Date.now() - t0, '| reply:', replyOf('a'))
  expect(first).toBeTruthy()
  expect(replyOf('a')).toMatch(/Hà Nội/i)
})

test.runIf(KEY)('S4-live: model thật gọi tool riêng của bot', async () => {
  control.send({ type: 'session.prompt', botId: 'live', runId: 'b', mode: 'followup', text: 'Hãy gọi tool aris_echo với text là "pong-aris", rồi cho anh biết tool trả về gì.' })
  await control.waitFor((m) => m.eventType === 'tool/result', 120_000)
  await control.waitFor((m) => m.eventType === 'turn/end' && control.messages.filter((x) => x.eventType === 'turn/end').length >= 2, 120_000)
  const result = control.messages.find((m) => m.eventType === 'tool/result')
  const usage = control.messages.filter((m) => m.eventType === 'assistant/message').map((m) => m.data.usage)
  console.log('[live] tool result:', JSON.stringify(result.data.message.content), '| reply:', replyOf('b'), '| usage:', JSON.stringify(usage))
  expect(JSON.stringify(result.data.message.content)).toContain('pong-aris')
})
