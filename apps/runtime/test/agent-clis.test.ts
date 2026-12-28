import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { fakeAgents, type FakeAgentId, type FakeAgents } from '@aris/testkit'
import { acpDrivers } from '../src/agents/acp/driver.ts'
import { claude } from '../src/agents/claude/driver.ts'
import { ThreadGone, type AgentDriver, type AgentSession, type AgentStream, type ApprovalMode, type ApprovalOutcome } from '../src/agents/driver.ts'
import type { BridgeMessage } from '../src/projector.ts'

let fake: FakeAgents, kids: ChildProcess[], cwd: string
beforeEach(() => { kids = []; cwd = realpathSync(mkdtempSync(join(tmpdir(), 'aris-cli-'))) })
afterEach(() => { for (const k of kids) k.kill('SIGKILL'); fake?.close(); rmSync(cwd, { recursive: true, force: true }) })

const ARGS: Record<FakeAgentId, string[]> = {
  claude: ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--include-partial-messages', '--verbose', '--permission-prompt-tool', 'stdio', '--permission-mode', 'default'],
  grok: ['agent', 'stdio', '--no-auto-update'], copilot: ['--acp'], opencode: ['acp'], muse: ['acp'],
}

/** Chạy CLI giả đúng lệnh hand sẽ chạy, không qua máy. */
function launch(id: FakeAgentId, resume?: string): AgentStream {
  const k = spawn(join(fake.bin, id), [...ARGS[id], ...(resume ? ['--resume', resume] : [])], { cwd, env: { ...process.env, ...fake.env, MUSE_EXPERIMENTAL_ACP: 'on' }, stdio: ['pipe', 'pipe', 'ignore'] })
  k.stdin.on('error', () => {})
  kids.push(k)
  return {
    cwd,
    write: (b) => { k.stdin.write(b) },
    close: () => { k.kill() },
    onData: (cb) => { k.stdout.on('data', cb) },
    onEnd: (cb) => { k.stdout.on('end', cb) },
  } as AgentStream
}

function harness(outcome: ApprovalOutcome = 'allowed') {
  const out: BridgeMessage[] = [], asks: any[] = [], threads: string[] = []
  let ended = 0
  let done: () => void = () => {}
  const state = { outcome }
  const hooks = {
    emit: (m: BridgeMessage) => { out.push(m) },
    ask: async (a: unknown) => { asks.push(a); return state.outcome },
    turnDone: () => done(),
    ended: () => { ended += 1 },
    threadChanged: (id: string) => { threads.push(id) },
  }
  const opts = (threadId: string | null = null, approval: ApprovalMode = 'ask') => ({ botId: 'b1', botName: 'Lan', instructions: 'Trả lời ngắn.', model: 'm', approval, threadId, usageKey: (m: string) => `may/${m}`, hooks })
  const run = async (s: AgentSession, text: string, approval: ApprovalMode = 'ask', model = 'm') => {
    const finished = new Promise<void>((r) => { done = r })
    const from = out.length
    await s.turn({ runId: 'r1', text, model, approval })
    await finished
    return out.slice(from)
  }
  return { out, asks, threads, opts, run, state, ended: () => ended }
}
const durable = (ms: BridgeMessage[], t: string) => ms.filter((m) => m.type === 'event.durable' && m.eventType === t) as any[]
const answer = (ms: BridgeMessage[]) => durable(ms, 'assistant/message').map((m) => m.data.message.content[0].text)
const endOf = (ms: BridgeMessage[]) => durable(ms, 'turn/end')[0]?.data.reason
const steps = (ms: BridgeMessage[]) => ms.filter((m) => m.type === 'agent.step').map((m) => m.text)
const chunks = (ms: BridgeMessage[]) => ms.filter((m) => m.type === 'stream.chunk').map((m) => m.text).join('')

describe('Claude Code', () => {
  beforeEach(() => { fake = fakeAgents(['claude']) })

  test('dò: gói và model, không lọt email, chưa đăng nhập thì không có gói', async () => {
    const p = await claude.probe(launch('claude'))
    expect(p).toEqual({ accountType: 'plan', planType: 'Claude Max', models: ['opus[1m]', 'sonnet', 'haiku'], rateLimits: null })
    expect(JSON.stringify(p)).not.toContain('@')
    fake.setLoggedOut(true)
    expect((await claude.probe(launch('claude'))).accountType).toBeNull()
  })

  test('lượt thường: chữ chạy dần, chỉ dẫn của bot đi cùng tin đầu, usage trừ cache', async () => {
    const h = harness()
    const s = await claude.open(launch('claude'), h.opts())
    const ms = await h.run(s, 'chào')
    expect(chunks(ms)).toContain('chào')
    expect(answer(ms)).toHaveLength(1)
    expect(answer(ms)[0]).toContain('Bạn là Lan.')
    expect(answer(ms)[0]).toContain('Trả lời ngắn.')
    expect(ms.find((m) => m.type === 'usage')).toMatchObject({ model: 'may/m', billing: 'plan', usage: { inputTokens: 18, outputTokens: 20, cacheReadTokens: 1000, cacheWriteTokens: 200 } })
    expect(endOf(ms)).toEqual({ kind: 'completed' })
    expect(h.threads).toHaveLength(1)
    expect(s.threadId).toBe(h.threads[0])
    expect(answer(await h.run(s, 'tin hai'))[0]).toBe('OK: tin hai')
  })

  test('duyệt rồi chạy; từ chối thì không chạy và không tính là lỗi tool', async () => {
    const h = harness()
    const s = await claude.open(launch('claude'), h.opts())
    const ms = await h.run(s, 'CHẠY')
    expect(h.asks).toEqual([{ kind: 'command', command: 'touch da-chay.txt', cwd, shell: true }])
    expect(existsSync(join(cwd, 'da-chay.txt'))).toBe(true)
    expect(steps(ms)).toContain('Đã chạy: touch da-chay.txt')
    expect(durable(ms, 'tool/call')).toHaveLength(1)
    expect(durable(ms, 'tool/result')[0].data.message.isError).toBe(false)
    expect(fake.requests().find((r) => r.decision)).toMatchObject({ decision: 'allow', updatedInput: { command: 'touch da-chay.txt' } })

    rmSync(join(cwd, 'da-chay.txt'))
    h.state.outcome = 'denied'
    const ms2 = await h.run(s, 'CHẠY')
    expect(existsSync(join(cwd, 'da-chay.txt'))).toBe(false)
    expect(steps(ms2)).toEqual([])
    expect(durable(ms2, 'tool/result')[0].data.message.isError).toBe(false)
  })

  test('chế độ Không hỏi thì không có thẻ duyệt', async () => {
    const h = harness()
    const s = await claude.open(launch('claude'), h.opts(null, 'never'))
    await h.run(s, 'CHẠY', 'never')
    expect(h.asks).toEqual([])
    expect(existsSync(join(cwd, 'da-chay.txt'))).toBe(true)
  })

  test('chế độ Không hỏi: lệnh lưới chặn bắt vẫn hỏi người', async () => {
    const h = harness('denied')
    const s = await claude.open(launch('claude'), h.opts(null, 'never'))
    await h.run(s, 'CHẠY NGUY HIỂM', 'never')
    expect(h.asks).toEqual([{ kind: 'command', command: 'rm -rf /etc', cwd, shell: true }])
    expect(existsSync(join(cwd, 'da-chay.txt'))).toBe(false)
  })

  test('Dừng giữa lượt ra cancelled, lượt sau vẫn chạy được', async () => {
    const h = harness()
    const s = await claude.open(launch('claude'), h.opts())
    const running = h.run(s, 'TREO')
    await new Promise((r) => setTimeout(r, 300))
    await s.interrupt()
    expect(endOf(await running)).toEqual({ kind: 'cancelled' })
    expect(endOf(await h.run(s, 'tiếp'))).toEqual({ kind: 'completed' })
  })

  test('đổi model giữa phiên bằng set_model, không mở lại', async () => {
    const h = harness()
    const s = await claude.open(launch('claude'), h.opts())
    await h.run(s, 'a', 'ask', 'sonnet')
    expect(fake.requests().filter((r) => r.control === 'set_model').map((r) => r.model)).toEqual(['m', 'sonnet'])
    expect(fake.runs()).toHaveLength(1)
  })

  test('nối lại phiên cũ; phiên không còn thì báo ThreadGone', async () => {
    const h = harness()
    const s = await claude.open(launch('claude'), h.opts())
    await h.run(s, 'a')
    const id = s.threadId
    s.close()
    const again = await claude.open(launch('claude', id), h.opts(id))
    expect(again.threadId).toBe(id)
    expect(endOf(await h.run(again, 'b'))).toEqual({ kind: 'completed' })
    again.close()
    fake.forgetThreads()
    await expect(claude.open(launch('claude', id), h.opts(id))).rejects.toBeInstanceOf(ThreadGone)
  })

  test('hết phiên đăng nhập và hết lượt ra lời có hướng dẫn', async () => {
    const h = harness()
    const s = await claude.open(launch('claude'), h.opts())
    const ms = await h.run(s, 'HẾT LƯỢT')
    expect(endOf(ms).kind).toBe('error')
    expect(endOf(ms).message).toMatch(/Gói Claude.*đã hết lượt.*Đặt lại sau 2 giờ.*không tự chuyển model/)
    fake.setLoggedOut(true)
    expect(endOf(await h.run(s, 'x')).message).toMatch(/Claude Code trên máy này chưa đăng nhập/)
  })
})

describe.each(['grok', 'copilot', 'opencode', 'muse'] as const)('ACP: %s', (id) => {
  const driver = (): AgentDriver => acpDrivers[id]
  beforeEach(() => { fake = fakeAgents([id]) })

  test('dò: đăng nhập theo session/new, chưa đăng nhập thì không có gói', async () => {
    const p = await driver().probe(launch(id))
    expect(p.accountType).toBe('plan')
    expect(p.models).toEqual({ grok: ['grok-5', 'grok-5-mini'], muse: ['muse-2'], opencode: ['opencode/go', 'opencode/fast'], copilot: ['default'] }[id])
    fake.setLoggedOut(true)
    expect((await driver().probe(launch(id))).accountType).toBeNull()
  })

  test('lượt thường: chữ chạy dần và thành một tin, chỉ dẫn đi cùng tin đầu', async () => {
    const h = harness()
    const s = await driver().open(launch(id), h.opts())
    const ms = await h.run(s, 'chào')
    expect(chunks(ms)).toContain('chào')
    expect(answer(ms)).toHaveLength(1)
    expect(answer(ms)[0]).toContain('Bạn là Lan.')
    expect(endOf(ms)).toEqual({ kind: 'completed' })
    expect(answer(await h.run(s, 'tin hai'))[0]).toBe('OK: tin hai')
  })

  test('chỉ chọn cho phép một lần, không bao giờ chọn luôn cho phép', async () => {
    const h = harness()
    const s = await driver().open(launch(id), h.opts())
    const ms = await h.run(s, 'CHẠY')
    expect(h.asks).toEqual([{ kind: 'command', command: 'touch da-chay.txt', cwd, shell: true }])
    expect(fake.requests().find((r) => r.decision)?.decision).toBe('o1')
    expect(existsSync(join(cwd, 'da-chay.txt'))).toBe(true)
    expect(steps(ms)).toContain('Đã chạy: touch da-chay.txt')
    expect(answer(ms)).toEqual(['Em chạy lệnh trong thư mục làm việc.', 'Đã chạy xong.'])
    expect(ms.find((m) => m.type === 'usage')).toMatchObject({ billing: 'plan', usage: { inputTokens: 300, outputTokens: 20, cacheReadTokens: 100 } })
  })

  test('Không hỏi vẫn chỉ một lần; từ chối chọn reject_once', async () => {
    const h = harness()
    const s = await driver().open(launch(id), h.opts(null, 'never'))
    await h.run(s, 'CHẠY', 'never')
    expect(h.asks).toEqual([])
    expect(fake.requests().filter((r) => r.decision).map((r) => r.decision)).toEqual(['o1'])
    h.state.outcome = 'denied'
    await h.run(s, 'CHẠY')
    expect(fake.requests().filter((r) => r.decision).map((r) => r.decision)).toEqual(['o1', 'o3'])
  })

  test('Không hỏi: lệnh lưới chặn bắt vẫn hỏi người', async () => {
    const h = harness('denied')
    const s = await driver().open(launch(id), h.opts(null, 'never'))
    await h.run(s, 'CHẠY NGUY HIỂM', 'never')
    expect(h.asks).toEqual([{ kind: 'command', command: 'rm -rf /etc', cwd, shell: true }])
    expect(fake.requests().filter((r) => r.decision).map((r) => r.decision)).toEqual(['o3'])
  })

  test('Dừng giữa lượt và hết giờ duyệt ra cancelled', async () => {
    const h = harness()
    const s = await driver().open(launch(id), h.opts())
    const running = h.run(s, 'TREO')
    await new Promise((r) => setTimeout(r, 200))
    await s.interrupt()
    expect(endOf(await running)).toEqual({ kind: 'cancelled' })
    h.state.outcome = 'timeout'
    expect(endOf(await h.run(s, 'CHẠY'))).toEqual({ kind: 'cancelled' })
    expect(fake.requests().filter((r) => r.decision).map((r) => r.decision)).toEqual(['cancelled'])
  })

  test('hết lượt và chưa đăng nhập ra lời có hướng dẫn', async () => {
    const h = harness()
    const s = await driver().open(launch(id), h.opts())
    const ms = await h.run(s, 'HẾT LƯỢT')
    expect(endOf(ms).message).toMatch(/đã hết lượt.*không tự chuyển model/)
    s.close()
    fake.setLoggedOut(true)
    await expect(driver().open(launch(id), h.opts())).rejects.toThrow(/chưa đăng nhập/)
  })

  test('nối lại nếu CLI hỗ trợ, phát lại lúc nạp không vào hội thoại; không còn thì mở mới và báo', async () => {
    const h = harness()
    const s = await driver().open(launch(id), h.opts())
    const old = s.threadId
    s.close()
    const again = await driver().open(launch(id), h.opts(old))
    if (id === 'copilot') {
      expect(again.threadLost).toBe(true)
    } else {
      expect(again).toMatchObject({ threadId: old, threadLost: false })
      expect(h.out).toEqual([])
    }
    again.close()
    if (id !== 'copilot') {
      fake.forgetThreads()
      const fresh = await driver().open(launch(id), h.opts(old))
      expect(fresh.threadLost).toBe(true)
      expect(fresh.threadId).not.toBe(old)
    }
  })
})

