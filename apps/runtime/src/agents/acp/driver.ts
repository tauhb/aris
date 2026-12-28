import { type Ask, guardOf } from '../../computers/approvals.ts'
import type { BridgeMessage } from '../../projector.ts'
import { LineRpc, METHOD_NOT_FOUND, RpcError, STREAM_ENDED } from '../rpc.ts'
import { agentErrors, clip, failureText, withInstructions, type AgentDriver, type AgentId, type AgentProbe, type AgentSession, type AgentStream, type OpenOptions, type TurnInput } from '../driver.ts'

/** Agent Client Protocol theo tài liệu giao thức. Chưa đo với CLI thật, xem docs/design/agent-cli/ghi-chep-do.md. */
const PROBE_MS = 20_000
const RPC_MS = 60_000
/** Lượt có thể chờ người duyệt rất lâu; Aris tự dừng lượt quá giờ. */
const PROMPT_MS = 24 * 3_600_000
const AUTH_REQUIRED = -32000
/** CLI không báo danh sách model: dùng model CLI đang đặt. */
const CLI_DEFAULT = 'default'

interface Config { id: AgentId; name: string; plan: string; authenticate?: { methodId: string; _meta?: unknown } }

const hello = { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } }
const needsLogin = (e: unknown) => e instanceof RpcError && e.code !== STREAM_ENDED && (e.code === AUTH_REQUIRED || /authenticat|log ?in/i.test(e.message))
const selectOf = (r: any) => (r?.configOptions ?? []).find((c: any) => c?.category === 'model' && c?.type === 'select')

function modelsOf(r: any): string[] {
  const listed = (r?.models?.availableModels ?? []).map((m: any) => String(m?.modelId ?? ''))
  const options = (selectOf(r)?.options ?? []).map((m: any) => String(m?.value ?? ''))
  const all = [...listed, ...options].filter(Boolean)
  return all.length ? all : [CLI_DEFAULT]
}

function askOf(call: any, cwd: string): Ask {
  const path = String(call?.locations?.[0]?.path ?? call?.title ?? '')
  switch (call?.kind) {
    case 'execute': return { kind: 'command', command: String(call?.rawInput?.command ?? call?.title ?? ''), cwd, shell: true }
    case 'edit': case 'delete': case 'move': return { kind: 'write', path }
    case 'read': case 'search': return { kind: 'read', path }
    default: return { kind: 'command', command: String(call?.title ?? `${call?.kind ?? 'tool'} ${JSON.stringify(call?.rawInput ?? {})}`), cwd }
  }
}

function stepOf(call: { title: string; kind: string }, failed: boolean): string {
  switch (call.kind) {
    case 'execute': return `${failed ? 'Lệnh lỗi' : 'Đã chạy'}: ${call.title}`
    case 'edit': case 'delete': case 'move': return `${failed ? 'Không sửa được' : 'Đã sửa'}: ${call.title}`
    case 'read': return `${failed ? 'Không đọc được' : 'Đã đọc'}: ${call.title}`
    default: return `Đã dùng ${call.title}`
  }
}

/** Dịch cập nhật của một lượt sang đúng các tin Projector đang nhận từ runner. */
export class AcpTurn {
  private text = ''
  private calls = new Map<string, { title: string; kind: string }>()
  denied = new Set<string>()

  constructor(private d: Pick<AgentDriver, 'name' | 'plan'>, private c: { botId: string; runId: string; model: string }) {}

  private base() { return { botId: this.c.botId, runId: this.c.runId } }
  private durable(eventType: string, data: unknown): BridgeMessage { return { type: 'event.durable', ...this.base(), eventType, data } }
  start() { return this.durable('turn/start', {}) }

  /** Chữ đang chạy thành một tin: lời trước tool và thẻ duyệt phải nằm đúng thứ tự. */
  flush(): BridgeMessage[] {
    if (!this.text) return []
    const text = this.text
    this.text = ''
    return [this.durable('assistant/message', { message: { content: [{ type: 'text', text }] } })]
  }

  handle(u: any): BridgeMessage[] {
    switch (u?.sessionUpdate) {
      case 'agent_message_chunk': {
        const text = u.content?.type === 'text' ? String(u.content.text ?? '') : ''
        if (!text) return []
        this.text += text
        return [{ type: 'stream.chunk', ...this.base(), text }]
      }
      case 'tool_call': {
        this.calls.set(u.toolCallId, { title: String(u.title ?? ''), kind: String(u.kind ?? 'other') })
        return [...this.flush(), this.durable('tool/call', { toolCallId: u.toolCallId }), ...this.finished(u)]
      }
      case 'tool_call_update': return this.finished(u)
      default: return []
    }
  }

  private finished(u: any): BridgeMessage[] {
    if (u.status !== 'completed' && u.status !== 'failed') return []
    const call = this.calls.get(u.toolCallId)
    if (!call) return []
    this.calls.delete(u.toolCallId)
    const denied = this.denied.has(u.toolCallId), failed = u.status === 'failed' && !denied
    return [
      ...(denied ? [] : [{ type: 'agent.step', ...this.base(), text: clip(stepOf(call, failed)) } as BridgeMessage]),
      this.durable('tool/result', { message: { toolCallId: u.toolCallId, isError: failed } }),
    ]
  }

  end(r: { stopReason?: string; usage?: Record<string, number> }): BridgeMessage[] {
    const u = r?.usage
    const usage: BridgeMessage[] = u ? [{
      type: 'usage', ...this.base(), kind: 'turn', model: this.c.model, billing: 'plan',
      usage: { inputTokens: Number(u.inputTokens ?? 0), outputTokens: Number(u.outputTokens ?? 0), cacheReadTokens: Number(u.cachedReadTokens ?? 0), cacheWriteTokens: Number(u.cachedWriteTokens ?? 0) },
    }] : []
    const reason = r?.stopReason === 'end_turn' ? { kind: 'completed' } : r?.stopReason === 'cancelled' ? { kind: 'cancelled' } : { kind: 'error', message: `${this.d.name} dừng lượt giữa chừng (${String(r?.stopReason ?? 'không rõ lý do')}).` }
    return [...this.flush(), ...usage, this.durable('turn/end', { reason })]
  }

  failed(e: Error): BridgeMessage[] {
    return [...this.flush(), this.durable('turn/end', { reason: { kind: 'error', message: failureText(this.d, e.message) } })]
  }
}

function acp(cfg: Config): AgentDriver {
  const errors = agentErrors(cfg.name)
  /** Bắt tay; lỗi đăng nhập ném ra để bên gọi quyết định. Trả khả năng CLI báo. */
  const handshake = async (rpc: LineRpc, ms: number) => {
    const init = await rpc.call<{ agentCapabilities?: any }>('initialize', hello, ms)
    if (cfg.authenticate) await rpc.call('authenticate', cfg.authenticate, ms)
    return init.agentCapabilities ?? {}
  }

  async function probe(stream: AgentStream): Promise<AgentProbe> {
    const rpc = new LineRpc(stream, {}, { jsonrpc: true })
    try {
      await handshake(rpc, PROBE_MS)
      // ACP không có lệnh đọc tài khoản: mở được phiên nghĩa là đã đăng nhập. Mở phiên không tốn lượt.
      const r = await rpc.call('session/new', { cwd: stream.cwd, mcpServers: [] }, PROBE_MS)
      return { accountType: 'plan', planType: null, models: modelsOf(r), rateLimits: null }
    } catch (e) {
      if (needsLogin(e)) return { accountType: null, planType: null, models: [], rateLimits: null }
      throw e
    } finally { rpc.close() }
  }

  async function open(stream: AgentStream, o: OpenOptions): Promise<AgentSession> {
    const cwd = stream.cwd ?? ''
    let active: { turn: AcpTurn; approval: TurnInput['approval'] } | null = null
    const emit = (ms: BridgeMessage[]) => { for (const m of ms) o.hooks.emit(m) }

    const permission = async (p: any) => {
      const options: Array<{ optionId: string; kind: string }> = p?.options ?? []
      // Chỉ cấp từng lần: không dùng lựa chọn nới quyền lâu dài của CLI.
      const once = options.find((x) => x.kind === 'allow_once')
      const reject = options.find((x) => x.kind === 'reject_once')
      const selected = (x: { optionId: string } | undefined) => ({ outcome: x ? { outcome: 'selected', optionId: x.optionId } : { outcome: 'cancelled' } })
      const turn = active
      if (turn) emit(turn.turn.flush())
      if (!once) return selected(reject)
      const ask = askOf(p?.toolCall, cwd)
      // Lưới chặn: lệnh shell nguy hiểm hay không đọc hết vẫn hỏi người, kể cả chế độ Không hỏi.
      if (turn?.approval === 'never' && !guardOf(ask)) return selected(once)
      const outcome = await o.hooks.ask(ask)
      if (outcome === 'allowed') return selected(once)
      if (p?.toolCall?.toolCallId) turn?.turn.denied.add(p.toolCall.toolCallId)
      return outcome === 'denied' ? selected(reject) : { outcome: { outcome: 'cancelled' } }
    }

    const rpc: LineRpc = new LineRpc(stream, {
      onNotification: (method, params) => { if (method === 'session/update' && active) emit(active.turn.handle(params?.update)) },
      onRequest: async (method, params) => {
        if (method === 'session/request_permission') return permission(params)
        throw new RpcError(METHOD_NOT_FOUND, `không hỗ trợ ${method}`)
      },
      onEnd: () => o.hooks.ended(),
    }, { jsonrpc: true })

    let first = true
    let state: any, sessionId = '', threadLost = false
    let current = ''
    const setModel = async (model: string) => {
      if (model === current || model === CLI_DEFAULT) return
      const select = selectOf(state)
      if (select) await rpc.call('session/set_config_option', { sessionId, configId: select.id, value: model }, RPC_MS)
      else if (state?.models) await rpc.call('session/set_model', { sessionId, modelId: model }, RPC_MS)
      current = model
    }
    try {
      const caps = await handshake(rpc, RPC_MS)
      const params = { cwd, mcpServers: [] }
      if (o.threadId) {
        // Nối lại nếu CLI có; `session/load` phát lại tin cũ nhưng chưa có lượt nên không vào hội thoại.
        const method = caps.sessionCapabilities?.resume ? 'session/resume' : caps.loadSession ? 'session/load' : null
        if (method) {
          try {
            state = await rpc.call(method, { sessionId: o.threadId, ...params }, RPC_MS)
            sessionId = o.threadId
          } catch (e) { if (needsLogin(e) || (e as RpcError).code === STREAM_ENDED) throw e }
        }
        threadLost = !sessionId
      }
      if (!sessionId) {
        state = await rpc.call<{ sessionId: string }>('session/new', params, RPC_MS)
        sessionId = state.sessionId
      }
      await setModel(o.model)
    } catch (e) {
      rpc.close()
      throw needsLogin(e) ? new Error(errors.auth_required) : e
    }
    const id = sessionId
    return {
      threadId: id, threadLost,
      async turn(input: TurnInput) {
        await setModel(input.model)
        const turn = new AcpTurn(cfg, { botId: o.botId, runId: input.runId, model: o.usageKey(input.model) })
        const a = { turn, approval: input.approval }
        active = a
        o.hooks.emit(turn.start())
        const text = first ? withInstructions(o, input.text) : input.text
        first = false
        const prompt = [{ type: 'text', text }, ...(input.images ?? []).map((i) => ({ type: 'image', mimeType: i.mediaType, data: i.data }))]
        const finish = (ms: BridgeMessage[]) => { if (active !== a) return; emit(ms); active = null; o.hooks.turnDone() }
        // Không chờ ở đây: lượt kết thúc khi `session/prompt` trả lời, có thể rất lâu.
        void rpc.call('session/prompt', { sessionId: id, prompt }, PROMPT_MS).then(
          (r) => finish(turn.end(r)),
          (e: RpcError) => { if (!rpc.ended) finish(turn.failed(e)) },
        )
      },
      async interrupt() { if (active) rpc.notify('session/cancel', { sessionId: id }) },
      close: () => rpc.close(),
    }
  }

  return { id: cfg.id, name: cfg.name, plan: cfg.plan, probe, open }
}

export const acpDrivers = {
  grok: acp({ id: 'grok', name: 'Grok Build', plan: 'SuperGrok', authenticate: { methodId: 'cached_token', _meta: { headless: true } } }),
  copilot: acp({ id: 'copilot', name: 'Copilot CLI', plan: 'Copilot' }),
  opencode: acp({ id: 'opencode', name: 'OpenCode', plan: 'OpenCode Go' }),
  muse: acp({ id: 'muse', name: 'Muse Code', plan: 'Muse' }),
}
