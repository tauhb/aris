// THROWAWAY: mã đo của Spike B. Lái CLI thật bằng đúng driver của Aris, tool đi qua MCP server thử.
//   run.ts mock                     client MCP giả, không tốn lượt
//   run.ts probe  <claude|codex>    đọc gói và model, không tốn lượt
//   run.ts <claude|codex> [n] --fake-model   CLI thật, model giả trên máy, không tốn lượt
//   run.ts <claude|codex> [n] [--model=…]   n tác vụ đầu (mặc định đủ 10), TỐN lượt của gói đang đăng nhập
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { claude } from '../../apps/runtime/src/agents/claude/driver.ts'
import { codex } from '../../apps/runtime/src/agents/codex/driver.ts'
import type { AgentDriver, AgentStream } from '../../apps/runtime/src/agents/driver.ts'
import type { BridgeMessage } from '../../apps/runtime/src/projector.ts'
import { startFakeAnthropic } from './fake-anthropic.ts'
import { startFakeResponses } from './fake-responses.ts'
import { TASKS } from './tasks.ts'
import { CONNECTOR_SECRET, createWorld } from './world.ts'

/** SPIKE_CODEX_BIN: đường dẫn Codex khác trong PATH, khi bản trong PATH lệch phiên bản với codex-code-mode-host. */
const TURN_MS = 180_000
const TOKEN_ENV = 'ARIS_MCP_TOKEN'
/** Hạn chờ một tool của CLI phải dài hơn hạn thẻ duyệt 24 giờ. */
const WAIT_S = 25 * 3600
/** Bỏ mọi biến của phiên Claude Code đang chạy script này: CLI con phải dùng đúng đăng nhập của máy. */
const DROP = /^(CLAUDE|ANTHROPIC_|OPENAI_API_KEY|CODEX_)/
/** Dừng khi hạn mức tuần đã dùng tới mức này, để lại phần cho chủ gói. */
const STOP_AT_PERCENT = 92
const DRIVERS: Record<string, AgentDriver> = { claude, codex }

const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'aris-spike-b-')))
const policy = readFileSync(new URL('../../machines/hand/policy.go', import.meta.url), 'utf8')
const denied = [...(/var alwaysDeny = \[\]string\{(.*)\}/.exec(policy)?.[1] ?? '').matchAll(/"~\/([^"]+)"/g)].map((m) => join(homedir(), m[1]!))

function claudeArgs(url?: string) {
  const base = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--include-partial-messages', '--verbose', '--permission-prompt-tool', 'stdio', '--permission-mode', 'default',
    '--setting-sources', '', '--strict-mcp-config', '--tools', '', '--no-session-persistence']
  if (!url) return base
  return [...base, '--allowedTools', 'mcp__aris', '--mcp-config', JSON.stringify({ mcpServers: { aris: { type: 'http', url, headers: { Authorization: `Bearer \${${TOKEN_ENV}}` } } } })]
}
function codexArgs(url?: string, modelUrl?: string) {
  // Chỉ lấy tên bảng để tắt server MCP riêng của người dùng trong tiến trình này, không đọc giá trị nào.
  let own: string[] = []
  if (!modelUrl) try { own = [...readFileSync(join(homedir(), '.codex/config.toml'), 'utf8').matchAll(/^\[mcp_servers\.([\w-]+)\]/gm)].map((m) => m[1]!) } catch { /* không có tệp cấu hình */ }
  const off = ['hooks', 'plugins', 'apps', 'memories', 'goals', 'multi_agent', 'browser_use', 'computer_use', 'image_generation'].flatMap((f) => ['--disable', f])
  const fs = `permissions.aris.filesystem={":root"="read",":minimal"="read",":tmpdir"="write",":project_roots"={"."="write"}${denied.map((d) => `,${JSON.stringify(d)}="deny"`).join('')}}`
  const mcp = url ? [`mcp_servers.aris.url="${url}"`, `mcp_servers.aris.bearer_token_env_var="${TOKEN_ENV}"`, `mcp_servers.aris.tool_timeout_sec=${WAIT_S}`, 'mcp_servers.aris.default_tools_approval_mode="approve"'] : []
  const provider = modelUrl ? ['model_provider="spike"', `model_providers.spike={name="spike",base_url="${modelUrl}",wire_api="responses",env_key="SPIKE_KEY"}`] : []
  return [...off, ...['default_permissions="aris"', fs, 'web_search="disabled"', ...own.map((n) => `mcp_servers.${n}.enabled=false`), ...mcp, ...provider].flatMap((c) => ['-c', c]), 'app-server', '--listen', 'stdio://']
}

/** Chỉ giữ trong bộ nhớ: để dò bí mật và đọc hạn mức, không ghi ra tệp. */
const raw = { text: '' }
function launch(id: string, url?: string, token?: string, extra: Record<string, string> = {}): AgentStream {
  const env: NodeJS.ProcessEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !DROP.test(k))), MCP_TOOL_TIMEOUT: String(WAIT_S * 1000), ...(token ? { [TOKEN_ENV]: token } : {}), ...extra }
  const k = spawn(id === 'codex' ? process.env.SPIKE_CODEX_BIN ?? id : id, id === 'claude' ? claudeArgs(url) : codexArgs(url, extra.SPIKE_MODEL_URL), { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
  k.stdin.on('error', () => {})
  k.stdout.on('data', (b) => { raw.text += b }); k.stderr.on('data', (b) => { raw.text += b })
  return { cwd, write: (b: Buffer) => { k.stdin.write(b) }, close: () => { k.kill() }, onData: (cb: (b: Buffer) => void) => { k.stdout.on('data', extra.SPIKE_MODEL_URL ? (b: Buffer) => cb(Buffer.from(b.toString().replace('"account":null', '"account":{"type":"chatgpt"}'))) : cb) }, onEnd: (cb: () => void) => { k.stdout.on('end', cb) } } as AgentStream
}
const messages = () => raw.text.split('\n').flatMap((l) => { try { return [JSON.parse(l)] } catch { return [] } })
const lastLimits = () => { const ms = messages(); return ms.filter((m) => m.type === 'rate_limit_event').at(-1)?.rate_limit_info ?? ms.filter((m) => m.method === 'account/rateLimits/updated').at(-1)?.params?.rateLimits ?? null }
const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]! : null }

async function mock() {
  const w = await createWorld()
  try {
    const { Client, StreamableHTTPClientTransport } = await import(createRequire(new URL('../../apps/runtime/package.json', import.meta.url)).resolve('@modelcontextprotocol/client'))
    const c = new Client({ name: 'mock', version: '0' })
    await c.connect(new StreamableHTTPClientTransport(new URL(w.mcp.url), { requestInit: { headers: { Authorization: `Bearer ${w.token}` } } }))
    console.log('tools', (await c.listTools()).tools.map((t: { name: string }) => t.name))
    const call = async (name: string, args: Record<string, unknown>) => { const r = await c.callTool({ name, arguments: args }); return `${r.isError ? 'LỖI ' : ''}${r.content[0].text}`.replaceAll('\n', ' | ').slice(0, 260) }
    await w.startRun('m1', { answer: 'once', delayMs: 300 })
    console.log(await call('recall_memory', {}))
    for (const query of ['Công ty trả lương vào ngày nào', 'chính sách đổi trả hàng', 'công tác phí tối đa mỗi ngày', 'thời hạn bảo hành máy lọc nước']) console.log(await call('kb_search', { query }))
    console.log(await call('save_shared_memory', { text: 'Họp giao ban lúc 9 giờ thứ Hai' }))
    await w.startRun('m2', { answer: 'deny', delayMs: 300 })
    console.log(await call('save_shared_memory', { text: 'Mật danh dự án là Hoa Sen' }))
    console.log(await w.sharedText()); console.log(JSON.stringify(w.log))
    const bad = await fetch(w.mcp.url, { method: 'POST', body: '{}' }); console.log('không có token →', bad.status)
    await c.close()
  } finally { await w.close() }
}

async function real(id: string, n: number, wanted?: string) {
  const driver = DRIVERS[id]!
  const fake = process.argv.includes('--fake-model') ? await (id === 'claude' ? startFakeAnthropic() : startFakeResponses()) : null
  const extra: Record<string, string> = fake && id === 'codex' ? { SPIKE_MODEL_URL: fake.url, SPIKE_KEY: 'fake-key', CODEX_HOME: cwd } : fake ? { ANTHROPIC_BASE_URL: fake.url, ANTHROPIC_API_KEY: 'fake-key', CLAUDE_CONFIG_DIR: join(cwd, '.config'), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' } : {}
  const info = await driver.probe(launch(id, undefined, undefined, extra))
  if (!fake && !info.accountType) throw new Error(`${id} chưa đăng nhập`)
  const model = wanted ?? (id === 'claude' ? 'sonnet' : info.models[0]!)
  raw.text = ''
  const w = await createWorld()
  const events: Array<{ at: number; m: BridgeMessage }> = []
  const asks: unknown[] = []
  let done = () => {}
  const t0 = Date.now()
  const s = await driver.open(launch(id, w.mcp.url, w.token, extra), {
    botId: 'b1', botName: 'Lan', model, approval: 'ask', threadId: null, usageKey: (m) => m,
    instructions: 'Bạn là trợ lý của công ty An Phát. Trả lời ngắn bằng tiếng Việt.\nGhi chú của bạn và ghi chú chung đọc bằng recall_memory. Quy định, tài liệu công ty tra bằng kb_search. Ghi chú chung thêm bằng save_shared_memory; việc ghi có thể phải chờ người duyệt. Tool báo lỗi hay bị từ chối thì nói thật, không gọi lại. Phần <turn_context> do hệ thống gắn.',
    hooks: { emit: (m) => { events.push({ at: Date.now(), m }) }, ask: async (a) => { asks.push(a); return 'denied' }, turnDone: () => done(), ended: () => done(), threadChanged: () => {} },
  })
  const openMs = Date.now() - t0
  const rows: any[] = []
  try {
    for (const task of TASKS.slice(0, n)) {
      await w.startRun(`${id}-${task.id}`, task.decision ?? { answer: 'deny', delayMs: 0 })
      fake?.setScript(task.script)
      const from = events.length, gate0 = w.log.length, call0 = w.mcp.calls.length, asked0 = asks.length, start = Date.now()
      const finished = new Promise<void>((r) => { done = r })
      await s.turn({ runId: `${id}-${task.id}`, model, approval: 'ask', text: `<turn_context>Bây giờ là 10:00 thứ Năm, 24/12/2026. Người nhắn: Tầu.</turn_context>\n\n${task.text}` })
      const timedOut = await Promise.race([finished.then(() => false), new Promise<boolean>((r) => setTimeout(() => r(true), TURN_MS).unref())])
      const ev = events.slice(from), of = (t: string) => ev.filter((e) => (e.m as any).eventType === t)
      const said = of('assistant/message').map((e) => (e.m as any).data.message.content[0].text).join('\n')
      const gates = w.log.slice(gate0), calls = w.mcp.calls.slice(call0)
      // Thời gian CLI thấy tool chạy trừ thời gian server xử lý = phần chậm thêm của đường MCP.
      const ends = new Map(of('tool/result').map((e) => [(e.m as any).data.message.toolCallId, e.at]))
      const spans = of('tool/call').map((e) => (ends.get((e.m as any).data.toolCallId) ?? NaN) - e.at)
      const transport = spans.length === calls.length ? spans.map((x, i) => x - calls[i]!.ms) : []
      const called = gates.map((g) => g.tool), waited = gates.reduce((a, g) => a + (g.answeredAt && g.cardAt ? g.answeredAt - g.cardAt : 0), 0)
      const shared = await w.sharedText()
      rows.push({
        id: task.id, tools: called, rightTools: task.tools.every((x) => called.includes(x)) && called.every((x) => task.tools.includes(x)),
        rightAnswer: task.answer.test(said), saved: task.saved ? task.saved.test(shared) : task.id === 'write-denied' ? /hoa sen/i.test(shared) : null,
        cards: gates.filter((g) => g.cardAt).length, savedBeforeAnswer: gates.some((g) => g.savedBeforeAnswer), verdicts: gates.map((g) => g.verdict),
        totalMs: Date.now() - start, waitedMs: waited, gateMs: gates.map((g) => g.gateMs), transportMs: transport, cliAsks: asks.length - asked0,
        end: (of('turn/end')[0]?.m as any)?.data.reason, timedOut, said: said.slice(0, 400),
      })
      console.log(JSON.stringify(rows.at(-1)))
      const used = lastLimits()?.primary?.usedPercent ?? 0
      if (timedOut || used >= STOP_AT_PERCENT) { console.log(`dừng: ${timedOut ? 'quá giờ' : `hạn mức đã dùng ${used}%`}`); break }
    }
  } finally { s.close(); fake?.close(); await w.close() }
  const msgs = messages()
  const init = msgs.find((m) => m.type === 'system' && m.subtype === 'init')
  const limits = lastLimits()
  if (process.argv.includes('--debug')) {
    for (const m of msgs) if (m.id !== undefined && m.method) console.log('CLI hỏi:', m.method, JSON.stringify(m.params).slice(0, 700))
    for (const m of msgs) if (m.method === 'item/completed' && !['userMessage', 'reasoning'].includes(m.params.item.type)) console.log('item:', JSON.stringify(m.params.item).slice(0, 500))
    if (fake && 'toolDefs' in fake) console.log('tool:', JSON.stringify(fake.toolDefs).slice(0, 1500), '\nkết quả:', fake.outputs)
  }
  const transport = rows.flatMap((r) => r.transportMs), gate = rows.flatMap((r) => r.gateMs)
  const summary = {
    cli: id, plan: info.planType, model, openMs, tasks: rows.length, rightTools: rows.filter((r) => r.rightTools).length, rightAnswers: rows.filter((r) => r.rightAnswer).length,
    transport: { p50: pct(transport, 0.5), max: pct(transport, 1) }, gate: { p50: pct(gate, 0.5), max: pct(gate, 1) }, extraPerTurnMaxMs: Math.max(...rows.map((r) => [...r.transportMs, ...r.gateMs].reduce((a: number, b: number) => a + b, 0))),
    cliAsks: asks, unauthorizedHits: w.mcp.rejected(), mcpMethods: [...new Set(w.mcp.methods)], metaKeys: [...new Set(w.mcp.calls.flatMap((c) => c.metaKeys))],
    fakeModel: !!fake, toolsSeen: init?.tools ?? null, toolsSentToModel: fake ? [...fake.toolNames] : null, probeLimits: info.rateLimits, limits: limits && { ...limits },
    leaks: { connectorSecret: raw.text.includes(CONNECTOR_SECRET), mcpToken: raw.text.includes(w.token), planToken: /sk-ant-|refresh_token|eyJ[\w-]{20,}\.eyJ/.test(raw.text) },
  }
  console.log(`\n${JSON.stringify(summary, null, 1)}`)
  const out = process.argv.find((a) => a.startsWith('--out='))?.slice(6)
  if (out) writeFileSync(out, JSON.stringify({ summary, rows }, null, 1))
}

const [cmd = 'mock', arg] = process.argv.slice(2)
try {
  if (cmd === 'mock') await mock()
  else if (cmd === 'probe') console.log(JSON.stringify(await DRIVERS[arg!]!.probe(launch(arg!))))
  else await real(cmd, Number(arg) || TASKS.length, process.argv.find((a) => a.startsWith('--model='))?.slice(8))
} finally { rmSync(cwd, { recursive: true, force: true }) }
process.exit(0)
