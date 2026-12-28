import { expect, test } from 'vitest'
import { startMockGateway } from '../src/index.ts'

test('mock trả "OK: <câu người dùng>" và ghi khoá Authorization', async () => {
  const gw = await startMockGateway()
  const res = await fetch(`${gw.url}/chat/completions`, {
    method: 'POST', headers: { authorization: 'Bearer sk-test', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'mock-a', stream: true, messages: [{ role: 'user', content: 'xin chào' }] }),
  })
  expect(await res.text()).toContain('OK: xin chào')
  expect(gw.requests[0]).toMatchObject({ auth: 'Bearer sk-test', lastUserText: 'xin chào' })
  await gw.close()
})

test('forward: ghi request, đổi tên model, đổi khoá, trả luồng của gateway đích và cộng token (đích là mock cục bộ, không ra mạng)', async () => {
  const upstream = await startMockGateway()
  upstream.script({ when: () => true, reply: { text: 'trả lời thật' } })
  const gw = await startMockGateway({ forward: { url: upstream.url, model: 'model-that', key: 'khoa-gia-cua-test' } })
  const res = await fetch(`${gw.url}/chat/completions`, {
    method: 'POST', headers: { authorization: 'Bearer token-runner', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'c1/model-that', stream: true, messages: [{ role: 'user', content: 'xin chào' }] }),
  })
  expect(await res.text()).toContain('trả lời thật')
  expect(gw.requests[0]).toMatchObject({ model: 'c1/model-that', auth: 'Bearer token-runner', lastUserText: 'xin chào' })
  expect(upstream.requests[0]).toMatchObject({ model: 'model-that', auth: 'Bearer khoa-gia-cua-test' })
  expect(gw.tokens()?.prompt).toBeGreaterThan(0)
  await gw.close(); await upstream.close()
})

test('request không stream có luật khớp: trả chat.completion JSON kèm usage; không có luật thì giữ SSE như cũ', async () => {
  const g = await startMockGateway()
  try {
    g.script({ when: (r) => r.lastUserText.includes('dọn'), reply: { text: '{"ops":[]}' } })
    const post = (text: string) => fetch(`${g.url}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'mock-a', messages: [{ role: 'user', content: text }] }) })
    const j = await (await post('dọn sổ')).json() as { choices: Array<{ message: { content: string }; finish_reason: string }>; usage: { prompt_tokens: number } }
    expect(j.choices[0]!.message.content).toBe('{"ops":[]}')
    expect(j.choices[0]!.finish_reason).toBe('stop')
    expect(j.usage.prompt_tokens).toBeGreaterThan(0)
    expect((await post('khác')).headers.get('content-type')).toContain('text/event-stream')
  } finally { await g.close() }
})
