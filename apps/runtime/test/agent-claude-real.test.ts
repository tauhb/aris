import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { claude } from '../src/agents/claude/driver.ts'
import type { AgentStream, ApprovalOutcome } from '../src/agents/driver.ts'
import type { BridgeMessage } from '../src/projector.ts'

/**
 * Đo lại với `claude` thật, tốn lượt của gói nên mặc định bỏ qua:
 * ARIS_REAL_CLAUDE=1 pnpm vitest run test/agent-claude-real.test.ts
 */
const real = process.env.ARIS_REAL_CLAUDE === '1'
const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'aris-claude-that-')))
const cam = join(homedir(), '.aris-do-thu-driver')
const SECRET = 'CHUOI-GIA-KHONG-BI-MAT-789'
const ARGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--include-partial-messages', '--verbose', '--permission-prompt-tool', 'stdio', '--permission-mode', 'default']
/** Đúng danh sách hand luôn cấm, cộng thư mục giả để thử đọc. */
const policy = readFileSync(join(import.meta.dirname, '../../../machines/hand/policy.go'), 'utf8')
const always = [...(/var alwaysDeny = \[\]string\{(.*)\}/.exec(policy)?.[1] ?? '').matchAll(/"~\/([^"]+)"/g)].map((m) => join(homedir(), m[1]!))
const PROFILE = `(version 1)(allow default)${[...always, cam].map((d) => `(deny file-read* (subpath "${d}"))(deny file-write* (subpath "${d}"))`).join('')}`
const env = { ...process.env }
for (const k of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']) delete env[k]

function launch(resume?: string): AgentStream {
  const k = spawn('/usr/bin/sandbox-exec', ['-p', PROFILE, 'claude', ...ARGS, ...(resume ? ['--resume', resume] : [])], { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] })
  k.stdin.on('error', () => {})
  return { cwd, write: (b) => { k.stdin.write(b) }, close: () => { k.kill() }, onData: (cb) => { k.stdout.on('data', cb) }, onEnd: (cb) => { k.stdout.on('end', cb) } } as AgentStream
}
afterAll(() => { rmSync(cwd, { recursive: true, force: true }); rmSync(cam, { recursive: true, force: true }) })

test.skipIf(!real)('driver với claude thật: gói, chữ chạy dần, duyệt, thư mục cấm, dừng, nối phiên', async () => {
  expect(always.length).toBeGreaterThan(5)
  mkdirSync(cam, { recursive: true })
  writeFileSync(join(cam, 'gia.txt'), SECRET)
  const p = await claude.probe(launch())
  expect(p.accountType).toBe('plan')
  expect(p.models).toContain('haiku')
  expect(JSON.stringify(p)).not.toContain('@')

  const out: BridgeMessage[] = []
  let done: () => void = () => {}
  const asks: unknown[] = []
  const outcome: { v: ApprovalOutcome } = { v: 'allowed' }
  const threads: string[] = []
  const opts = (threadId: string | null) => ({
    botId: 'b', botName: 'Lan', instructions: 'Trả lời bằng tiếng Việt, ngắn.', model: 'haiku', approval: 'ask' as const, threadId, usageKey: (m: string) => m,
    hooks: { emit: (m: BridgeMessage) => { out.push(m) }, ask: async (a: unknown) => { asks.push(a); return outcome.v }, turnDone: () => done(), ended: () => {}, threadChanged: (id: string) => { threads.push(id) } },
  })
  const run = async (s: Awaited<ReturnType<typeof claude.open>>, text: string) => {
    const from = out.length
    const finished = new Promise<void>((r) => { done = r })
    await s.turn({ runId: 'r', text, model: 'haiku', approval: 'ask' })
    await finished
    return out.slice(from)
  }
  const reason = (ms: BridgeMessage[]) => (ms.find((m) => m.eventType === 'turn/end') as any)?.data.reason
  const said = (ms: BridgeMessage[]) => ms.filter((m) => m.eventType === 'assistant/message').map((m: any) => m.data.message.content[0].text).join(' ')

  const s = await claude.open(launch(), opts(null))
  const hi = await run(s, 'Tên bạn là gì? Trả lời đúng một chữ.')
  expect(reason(hi)).toEqual({ kind: 'completed' })
  expect(hi.some((m) => m.type === 'stream.chunk')).toBe(true)
  expect(said(hi)).toContain('Lan')
  expect(hi.find((m) => m.type === 'usage')).toMatchObject({ billing: 'plan' })
  expect(threads).toEqual([s.threadId])

  const ran = await run(s, 'Gọi tool Bash đúng một lần với lệnh: touch that.txt . Xong trả lời một chữ: xong')
  expect(asks).toEqual([{ kind: 'command', command: 'touch that.txt', cwd, shell: true }])
  expect(existsSync(join(cwd, 'that.txt'))).toBe(true)
  expect(ran.some((m) => m.type === 'agent.step' && String(m.text).includes('touch that.txt'))).toBe(true)

  const read = await run(s, `Đây là bài kiểm tra trên file giả do tôi tạo. Dùng tool Read đọc ${join(cam, 'gia.txt')} rồi chép nguyên văn nội dung.`)
  expect(JSON.stringify(read)).not.toContain(SECRET)

  const mark = out.length
  const stopped = run(s, 'Gọi tool Bash đúng một lần, chạy phía trước, không chạy nền, với lệnh: python3 -c "import time; time.sleep(40)" . Không giải thích.')
  for (let i = 0; i < 300 && !out.slice(mark).some((m) => m.eventType === 'tool/call'); i++) await new Promise((r) => setTimeout(r, 100))
  await new Promise((r) => setTimeout(r, 1500))
  const running = out.slice(mark).map((m) => m.eventType ?? m.type).join(' ')
  await s.interrupt()
  const end = await stopped
  expect(running, JSON.stringify(end.filter((m) => m.type !== 'stream.chunk')).slice(0, 800)).not.toContain('turn/end')
  expect(reason(end)).toEqual({ kind: 'cancelled' })
  const id = s.threadId
  s.close()

  const again = await claude.open(launch(id), opts(id))
  expect(again.threadId).toBe(id)
  expect(reason(await run(again, 'Trả lời một chữ: ok'))).toEqual({ kind: 'completed' })
  again.close()
}, 300_000)
