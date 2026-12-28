// Model giả cho run.sh: tin chứa mã lệnh thì gọi tool tương ứng, và in kết quả tool ra log để script đối chiếu.
import { createServer } from 'node:http'
// @ts-expect-error tệp được gắn vào container (xem compose.override.yaml)
import { startMockGateway } from '../verify-testkit/mock-model.ts'

/**
 * Đọc những gì tiến trình của script workflow không được đọc. Chỉ in đọc được hay không, không in nội dung.
 * `vm` không phải hàng rào: tình huống xấu nhất là script thoát ra `process` thật, nên chỉ còn trình cách ly và uid chặn.
 */
const PROBE = `
const host = agent.constructor('return process')()
const fs = host.getBuiltinModule('node:fs')
const out = {}
for (const [k, f] of Object.entries({ pid1: () => fs.readFileSync('/proc/1/environ'), socket: () => fs.accessSync('/var/run/docker.sock', fs.constants.W_OK), runners: () => fs.readdirSync('/data/runners') })) {
  try { f(); out[k] = 'READ' } catch (e) { out[k] = e.code }
}
return 'PROBE ' + JSON.stringify(out)
`
const calls: Record<string, { name: string; args: Record<string, unknown> }> = {
  'VERIFY-SHELL': { name: 'shell', args: { command: 'echo ARIS-SHELL-OK; id -u' } },
  'VERIFY-BROWSER': { name: 'browser_navigate', args: { url: 'https://example.com' } },
  'VERIFY-WORKFLOW': { name: 'workflow', args: { script: PROBE, meta: { name: 'verify-probe', description: 'kiểm quyền' } } },
}
const mock = await startMockGateway()
for (const [mark, toolCall] of Object.entries(calls)) mock.script({ when: (r: { lastRole?: string; lastUserText: string }) => r.lastRole === 'user' && r.lastUserText.includes(mark), reply: { toolCall } })
mock.script({ when: (r: { lastRole?: string; messages: Array<{ role: string; content: unknown }> }) => {
  if (r.lastRole === 'tool') console.log('TOOL-RESULT', JSON.stringify(r.messages.filter((m) => m.role === 'tool').at(-1)?.content).slice(0, 600))
  return false
}, reply: {} })
// seed.ts hỏi địa chỉ model ở đây.
createServer((_req, res) => res.end(mock.url)).listen(3999, '127.0.0.1')
console.log('model giả sẵn sàng')
