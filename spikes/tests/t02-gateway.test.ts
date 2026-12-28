import { afterEach, expect, test } from 'vitest'
import { startMockGateway, type MockGateway } from '../gateway/mock-gateway.ts'

let gw: MockGateway
afterEach(async () => { await gw?.close() })

async function collect(res: Response): Promise<string> {
  const text = await res.text()
  return text.split('\n').filter((l) => l.startsWith('data: ') && !l.includes('[DONE]'))
    .map((l) => JSON.parse(l.slice(6)).choices[0]?.delta?.content ?? '').join('')
}

test('stream text mặc định và ghi lại request', async () => {
  gw = await startMockGateway()
  const res = await fetch(`${gw.url}/chat/completions`, {
    method: 'POST',
    headers: { authorization: 'Bearer runner-1', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'm-a', stream: true, messages: [{ role: 'user', content: 'xin chào' }], tools: [{ type: 'function', function: { name: 'aris_echo' } }] }),
  })
  expect(await collect(res)).toBe('OK: xin chào')
  expect(gw.requests[0]).toMatchObject({ auth: 'Bearer runner-1', model: 'm-a', toolNames: ['aris_echo'] })
})

test('kịch bản trả về tool call', async () => {
  gw = await startMockGateway()
  gw.script({ when: (r) => JSON.stringify(r.messages).includes('chạy lệnh'), reply: { toolCall: { name: 'bash', args: { command: 'echo hi' } } } })
  const res = await fetch(`${gw.url}/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'm', stream: true, messages: [{ role: 'user', content: 'chạy lệnh' }] }),
  })
  const body = await res.text()
  expect(body).toContain('"name":"bash"')
  expect(body).toContain('"finish_reason":"tool_calls"')
})
