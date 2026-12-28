import { type Ask, guardOf } from '../../computers/approvals.ts'
import { readJsonLines } from '../rpc.ts'
import { clip, failureText, ThreadGone, withInstructions, type AgentDriver, type AgentProbe, type AgentSession, type AgentStream, type OpenOptions, type TurnInput } from '../driver.ts'
import type { BridgeMessage } from '../../projector.ts'

/** Giao thức stream-json đã đo trên Claude Code 2.1.260, xem docs/design/agent-cli/ghi-chep-do.md. */
const PROBE_MS = 20_000
const RPC_MS = 60_000
const SESSION_ID = /^[0-9a-f-]{36}$/i
const NO_SESSION = /no conversation found/i
/** Công cụ hỏi lại người dùng không qua được chat của Aris: bot hỏi trong câu trả lời. */
const ASK_USER = 'AskUserQuestion'
const NAMES = { name: 'Claude Code', plan: 'Claude' }

class ControlError extends Error {}

/** Lệnh điều khiển gửi đi và phản hồi của chúng. Tin còn lại chuyển cho `onMessage`. */
class Control {
  private seq = 0
  private pending = new Map<string, { resolve(v: any): void; reject(e: Error): void; timer: NodeJS.Timeout }>()
  private ended = false

  constructor(private stream: AgentStream, onMessage: (m: any) => void, onEnd: () => void) {
    readJsonLines(stream, (m) => {
      if (m.type !== 'control_response') return onMessage(m)
      const p = this.pending.get(m.response?.request_id)
      if (!p) return
      this.pending.delete(m.response.request_id); clearTimeout(p.timer)
      if (m.response.subtype === 'success') p.resolve(m.response.response ?? {})
      else p.reject(new ControlError(String(m.response.error ?? 'Claude Code từ chối lệnh')))
    }, () => {
      this.ended = true
      for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(new ControlError('luồng CLI đã đóng')) }
      this.pending.clear()
      onEnd()
    })
  }

  write(o: unknown) { this.stream.write(Buffer.from(`${JSON.stringify(o)}\n`)) }

  request<T = any>(request: Record<string, unknown>, ms: number): Promise<T> {
    if (this.ended) return Promise.reject(new ControlError('luồng CLI đã đóng'))
    const id = `aris-${++this.seq}`
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new ControlError(`lệnh ${String(request.subtype)} quá ${ms} ms`)) }, ms)
      this.pending.set(id, { resolve, reject, timer })
      this.write({ type: 'control_request', request_id: id, request })
    })
  }
}

/** Câu trả lời có email: chỉ lấy loại và tên gói, không đưa gì khác ra khỏi hàm này. */
function accountOf(a: { tokenSource?: string; subscriptionType?: string; email?: string; apiKeySource?: string } | null | undefined) {
  if (!a || a.tokenSource === 'none') return { accountType: null, planType: null }
  if (a.subscriptionType) return { accountType: 'plan', planType: a.subscriptionType }
  return a.email || a.apiKeySource ? { accountType: 'api', planType: null } : { accountType: null, planType: null }
}

/** `default` không phải model: là model mặc định của gói, trùng một mục khác trong danh sách. */
const modelsOf = (models: Array<{ value?: string }> | undefined) => (models ?? []).map((m) => String(m.value ?? '')).filter((m) => m && m !== 'default')

async function probe(stream: AgentStream): Promise<AgentProbe> {
  const link = new Control(stream, () => {}, () => {})
  try {
    const r = await link.request({ subtype: 'initialize' }, PROBE_MS)
    return { ...accountOf(r.account), models: modelsOf(r.models), rateLimits: null }
  } finally { stream.close() }
}

function askOf(tool: string, input: Record<string, any>, cwd: string): Ask {
  const path = String(input.file_path ?? input.notebook_path ?? input.path ?? input.pattern ?? '')
  switch (tool) {
    case 'Bash': return { kind: 'command', command: String(input.command ?? ''), cwd, shell: true }
    case 'Write': case 'Edit': case 'MultiEdit': case 'NotebookEdit': return { kind: 'write', path }
    case 'Read': case 'Grep': case 'Glob': case 'LS': return { kind: 'read', path }
    case 'WebFetch':
      try { return { kind: 'site', origin: new URL(String(input.url)).origin } } catch { return { kind: 'site', origin: String(input.url ?? '') } }
    default: return { kind: 'command', command: `${tool} ${JSON.stringify(input)}`, cwd }
  }
}

function stepOf(tool: { name: string; input: Record<string, any> }, failed: boolean): string {
  const path = String(tool.input.file_path ?? tool.input.path ?? '')
  switch (tool.name) {
    case 'Bash': return `${failed ? 'Lệnh lỗi' : 'Đã chạy'}: ${String(tool.input.command ?? '')}`
    case 'Write': case 'Edit': case 'MultiEdit': case 'NotebookEdit': return `${failed ? 'Không sửa được' : 'Đã sửa'} ${path}`
    case 'Read': return `${failed ? 'Không đọc được' : 'Đã đọc'} ${path}`
    case 'WebSearch': return `Đã tìm: ${String(tool.input.query ?? '')}`
    default: return `Đã dùng ${tool.name}`
  }
}

/** Dịch sự kiện của một lượt sang đúng các tin Projector đang nhận từ runner. */
export class ClaudeTurn {
  private tools = new Map<string, { name: string; input: Record<string, any> }>()
  private wrote = false
  denied = new Set<string>()
  stopping = false
  private resetsAt: number | null = null

  constructor(private c: { botId: string; runId: string; model: string }) {}

  private base() { return { botId: this.c.botId, runId: this.c.runId } }
  private durable(eventType: string, data: unknown): BridgeMessage { return { type: 'event.durable', ...this.base(), eventType, data } }
  start() { return this.durable('turn/start', {}) }

  handle(m: any): BridgeMessage[] {
    switch (m.type) {
      case 'stream_event': {
        const delta = m.event?.delta
        if (m.parent_tool_use_id || delta?.type !== 'text_delta' || typeof delta.text !== 'string') return []
        return [{ type: 'stream.chunk', ...this.base(), text: delta.text }]
      }
      case 'assistant': return m.parent_tool_use_id ? [] : (m.message?.content ?? []).flatMap((b: any) => this.block(b))
      case 'user': return (Array.isArray(m.message?.content) ? m.message.content : []).flatMap((b: any) => this.toolResult(b))
      case 'rate_limit_event':
        if (m.rate_limit_info?.status === 'rejected') this.resetsAt = Number(m.rate_limit_info.resetsAt ?? 0) || null
        return []
      case 'result': return this.result(m)
      default: return []
    }
  }

  private block(b: any): BridgeMessage[] {
    if (b.type === 'text' && b.text) { this.wrote = true; return [this.durable('assistant/message', { message: { content: [{ type: 'text', text: b.text }] } })] }
    if (b.type !== 'tool_use') return []
    this.tools.set(b.id, { name: String(b.name), input: b.input ?? {} })
    return [this.durable('tool/call', { toolCallId: b.id })]
  }

  private toolResult(b: any): BridgeMessage[] {
    const tool = b.type === 'tool_result' ? this.tools.get(b.tool_use_id) : undefined
    if (!tool) return []
    this.tools.delete(b.tool_use_id)
    const denied = this.denied.has(b.tool_use_id), failed = b.is_error === true && !denied
    return [
      ...(denied ? [] : [{ type: 'agent.step', ...this.base(), text: clip(stepOf(tool, failed)) } as BridgeMessage]),
      this.durable('tool/result', { message: { toolCallId: b.tool_use_id, isError: failed } }),
    ]
  }

  private result(m: any): BridgeMessage[] {
    const u = m.usage ?? {}
    const usage: BridgeMessage = {
      type: 'usage', ...this.base(), kind: 'turn', model: this.c.model, billing: 'plan',
      usage: { inputTokens: Number(u.input_tokens ?? 0), outputTokens: Number(u.output_tokens ?? 0), cacheReadTokens: Number(u.cache_read_input_tokens ?? 0), cacheWriteTokens: Number(u.cache_creation_input_tokens ?? 0) },
    }
    if (this.stopping) return [usage, this.durable('turn/end', { reason: { kind: 'cancelled' } })]
    if (m.is_error || m.subtype !== 'success') {
      const raw = String(m.result ?? m.errors?.[0] ?? '')
      return [usage, this.durable('turn/end', { reason: { kind: 'error', message: failureText(NAMES, raw, this.resetsAt) } })]
    }
    // CLI đã chạy mà không có khối chữ nào thì lấy phần kết của `result`.
    const tail = !this.wrote && m.result ? [this.durable('assistant/message', { message: { content: [{ type: 'text', text: String(m.result) }] } })] : []
    return [...tail, usage, this.durable('turn/end', { reason: { kind: 'completed' } })]
  }
}

async function open(stream: AgentStream, o: OpenOptions): Promise<AgentSession> {
  const cwd = stream.cwd ?? ''
  let threadId = o.threadId && SESSION_ID.test(o.threadId) ? o.threadId : ''
  let model = ''
  let first = true
  let active: { turn: ClaudeTurn; approval: TurnInput['approval'] } | null = null
  let gone = false

  const answer = (requestId: string, response: unknown) => link.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } })
  const decide = async (m: any) => {
    const { tool_name: tool, input = {}, tool_use_id: useId } = m.request
    const allow = { behavior: 'allow', updatedInput: input }
    if (tool === ASK_USER) return answer(m.request_id, { behavior: 'deny', message: 'Hãy hỏi người dùng ngay trong câu trả lời.' })
    const ask = askOf(tool, input, cwd)
    // Lưới chặn: lệnh shell nguy hiểm hay không đọc hết vẫn hỏi người, kể cả chế độ Không hỏi.
    if (active?.approval === 'never' && !guardOf(ask)) return answer(m.request_id, allow)
    const outcome = await o.hooks.ask(ask)
    if (outcome === 'allowed') return answer(m.request_id, allow)
    if (useId) active?.turn.denied.add(useId)
    return answer(m.request_id, { behavior: 'deny', message: 'Người dùng không cho phép việc này.', ...(outcome === 'denied' ? {} : { interrupt: true }) })
  }
  const link: Control = new Control(stream, (m) => {
    if (m.type === 'result' && NO_SESSION.test(String(m.errors?.[0] ?? ''))) gone = true
    if (typeof m.session_id === 'string' && m.session_id && (m.type === 'result' || m.subtype === 'init') && m.session_id !== threadId && !gone) {
      threadId = m.session_id
      o.hooks.threadChanged(threadId)
    }
    if (m.type === 'control_request' && m.request?.subtype === 'can_use_tool') {
      void decide(m).catch((e) => console.error('duyệt Claude Code:', (e as Error).message))
      return
    }
    if (!active) return
    for (const out of active.turn.handle(m)) o.hooks.emit(out)
    if (m.type === 'result') { active = null; o.hooks.turnDone() }
  }, () => o.hooks.ended())

  const setModel = async (next: string) => {
    if (next === model) return
    await link.request({ subtype: 'set_model', model: next }, RPC_MS)
    model = next
  }
  try {
    await link.request({ subtype: 'initialize' }, RPC_MS)
    await setModel(o.model)
  } catch (e) {
    stream.close()
    if (gone) throw new ThreadGone()
    throw e
  }
  return {
    get threadId() { return threadId },
    threadLost: false,
    async turn(input: TurnInput) {
      await setModel(input.model)
      const turn = new ClaudeTurn({ botId: o.botId, runId: input.runId, model: o.usageKey(input.model) })
      active = { turn, approval: input.approval }
      o.hooks.emit(turn.start())
      const text = first ? withInstructions(o, input.text) : input.text
      first = false
      const content = input.images?.length
        ? [{ type: 'text', text }, ...input.images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.data } }))]
        : text
      link.write({ type: 'user', message: { role: 'user', content }, session_id: '', parent_tool_use_id: null })
    },
    async interrupt() {
      if (!active) return
      active.turn.stopping = true
      await link.request({ subtype: 'interrupt' }, RPC_MS)
    },
    close: () => stream.close(),
  }
}

export const claude: AgentDriver = { id: 'claude', ...NAMES, resumeAtOpen: true, probe, open }
