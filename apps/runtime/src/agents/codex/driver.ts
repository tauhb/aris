import { LineRpc, METHOD_NOT_FOUND, RpcError } from '../rpc.ts'
import { agentErrors, type AgentDriver, type AgentProbe, type AgentSession, type AgentStream, type ApprovalOutcome, type OpenOptions, type PlanLimits, type TurnInput } from '../driver.ts'
import { displayCommand, TurnTranslator } from './translate.ts'

const SHORT_WINDOW_MINS = 300
const MODEL_PAGES = 5
const PROBE_MS = 20_000
/** Lượt có thể chờ người duyệt rất lâu; `turn/start` chỉ cần nhận lệnh. */
const RPC_MS = 60_000
const THREAD_ID = /^[0-9a-f-]{36}$/i
const CLIENT = { clientInfo: { name: 'aris', title: 'Aris', version: '0' }, capabilities: { experimentalApi: true } }
const DECISION: Record<ApprovalOutcome, 'accept' | 'decline' | 'cancel'> = { allowed: 'accept', denied: 'decline', timeout: 'cancel', cancelled: 'cancel' }
const ERRORS = agentErrors('Codex')

interface Window { usedPercent?: number; windowDurationMins?: number; resetsAt?: number }

/** Cửa sổ 5 giờ và cửa sổ tuần theo độ dài, không theo vị trí primary/secondary. */
export function limitsOf(r: { primary?: Window | null; secondary?: Window | null } | null | undefined): PlanLimits | null {
  const all = [r?.primary, r?.secondary].filter((w): w is Window => !!w)
  const short = all.find((w) => w.windowDurationMins === SHORT_WINDOW_MINS)
  const week = all.find((w) => (w.windowDurationMins ?? 0) > SHORT_WINDOW_MINS)
  if (!short && !week) return null
  return { shortPercent: short?.usedPercent ?? 0, shortResetAt: short?.resetsAt ?? 0, weekPercent: week?.usedPercent ?? 0, weekResetAt: week?.resetsAt ?? 0 }
}

/** Đọc gói và model qua một phiên ngắn. Không có lời gọi nào trong này tốn lượt của gói. */
async function probe(stream: AgentStream): Promise<AgentProbe> {
  const rpc = new LineRpc(stream)
  try {
    await rpc.call('initialize', CLIENT, PROBE_MS)
    rpc.notify('initialized')
    // Chỉ lấy loại và gói. Câu trả lời có email: không đưa ra khỏi hàm này.
    const { account } = await rpc.call<{ account: { type?: string; planType?: string | null } | null }>('account/read', { refreshToken: false }, PROBE_MS)
    const models: string[] = []
    let cursor: string | null = null
    for (let page = 0; page < MODEL_PAGES; page++) {
      const r: { data?: Array<{ id: string; hidden?: boolean }>; nextCursor?: string | null } = await rpc.call('model/list', cursor ? { cursor } : {}, PROBE_MS)
      models.push(...(r.data ?? []).filter((m) => !m.hidden).map((m) => m.id))
      cursor = r.nextCursor ?? null
      if (!cursor) break
    }
    let rateLimits: PlanLimits | null = null
    if (account) {
      // Đăng nhập bằng khoá API thì không có hạn mức gói.
      rateLimits = await rpc.call<{ rateLimits?: Parameters<typeof limitsOf>[0] }>('account/rateLimits/read', {}, PROBE_MS).then((r) => limitsOf(r.rateLimits), (e) => { if (e instanceof RpcError) return null; throw e })
    }
    return { accountType: account?.type ?? null, planType: account?.planType ?? null, models, rateLimits }
  } finally { rpc.close() }
}

const policyOf = (approval: OpenOptions['approval']) => (approval === 'never' ? 'never' : 'untrusted')
const pathsOf = (paths: string[]) => (paths.length > 1 ? `${paths[0]} và ${paths.length - 1} tệp khác` : paths[0] ?? 'tệp trong thư mục làm việc')

async function open(stream: AgentStream, o: OpenOptions): Promise<AgentSession> {
  const fileChanges = new Map<string, string[]>()
  let active: { turnId: string | null; translator: TurnTranslator } | null = null
  const rpc: LineRpc = new LineRpc(stream, {
    onNotification: (method, params) => {
      const item = params?.item
      if (method === 'item/started' && item?.type === 'fileChange') fileChanges.set(item.id, (item.changes ?? []).map((c: { path?: unknown }) => String(c.path ?? '')))
      if (!active) return
      if (method === 'turn/started' && params?.turn?.id) active.turnId = params.turn.id
      for (const m of active.translator.handle(method, params)) o.hooks.emit(m)
      if (method === 'turn/completed') {
        active = null
        fileChanges.clear()
        o.hooks.turnDone()
      }
    },
    onRequest: async (method, params) => {
      switch (method) {
        case 'item/commandExecution/requestApproval':
          return { decision: DECISION[await o.hooks.ask({ kind: 'command', command: displayCommand(params), cwd: String(params.cwd ?? ''), shell: true })] }
        case 'item/fileChange/requestApproval':
          return { decision: DECISION[await o.hooks.ask({ kind: 'write', path: pathsOf(fileChanges.get(params.itemId) ?? []) })] }
        // Nới quyền luôn bị từ chối: không cấp gì. Quyền của bot chỉ do hand đặt.
        case 'item/permissions/requestApproval': return { permissions: {}, scope: 'turn' }
        default: throw new RpcError(METHOD_NOT_FOUND, `không hỗ trợ ${method}`)
      }
    },
    onEnd: () => o.hooks.ended(),
  })
  try {
    await rpc.call('initialize', CLIENT, RPC_MS)
    rpc.notify('initialized')
    const { account } = await rpc.call<{ account: unknown }>('account/read', { refreshToken: false }, RPC_MS)
    if (!account) throw new Error(ERRORS.auth_required)
    // Không đặt sandbox: hand đã đặt hồ sơ quyền khi mở tiến trình.
    const params = { model: o.model, approvalPolicy: policyOf(o.approval), developerInstructions: `Bạn là ${o.botName}.${o.instructions ? `\n\n${o.instructions}` : ''}` }
    let threadId: string | null = null, threadLost = false
    if (o.threadId && THREAD_ID.test(o.threadId)) {
      try {
        threadId = (await rpc.call<{ thread: { id: string } }>('thread/resume', { threadId: o.threadId, ...params }, RPC_MS)).thread.id
      } catch (e) {
        if (!(e instanceof RpcError) || !/no rollout/i.test(e.message)) throw e
        threadLost = true
      }
    }
    threadId ??= (await rpc.call<{ thread: { id: string } }>('thread/start', params, RPC_MS)).thread.id
    const id = threadId
    return {
      threadId: id, threadLost,
      async turn(input: TurnInput) {
        const a = { turnId: null as string | null, translator: new TurnTranslator({ botId: o.botId, runId: input.runId, model: o.usageKey(input.model) }) }
        active = a
        const items: unknown[] = [{ type: 'text', text: input.text }, ...(input.images ?? []).map((i) => ({ type: 'image', url: `data:${i.mediaType};base64,${i.data}` }))]
        try {
          const r = await rpc.call<{ turn: { id: string } }>('turn/start', { threadId: id, input: items, model: input.model, approvalPolicy: policyOf(input.approval) }, RPC_MS)
          a.turnId ??= r.turn.id
        } catch (e) {
          if (active === a) active = null
          throw e
        }
      },
      async interrupt() {
        const turnId = active?.turnId
        if (turnId) await rpc.call('turn/interrupt', { threadId: id, turnId }, RPC_MS)
      },
      close: () => rpc.close(),
    }
  } catch (e) {
    rpc.close()
    throw e
  }
}

async function login(stream: AgentStream, done: () => void) {
  const rpc: LineRpc = new LineRpc(stream, { onNotification: (m) => { if (m === 'account/login/completed') done() }, onEnd: () => {} })
  try {
    await rpc.call('initialize', CLIENT, PROBE_MS)
    rpc.notify('initialized')
    const r = await rpc.call<{ loginId: string; verificationUrl: string; userCode: string }>('account/login/start', { type: 'chatgptDeviceCode' }, PROBE_MS)
    return {
      verificationUrl: r.verificationUrl, userCode: r.userCode,
      cancel: async () => { await rpc.call('account/login/cancel', { loginId: r.loginId }, PROBE_MS).catch(() => {}) },
      close: () => rpc.close(),
    }
  } catch (e) {
    rpc.close()
    throw e
  }
}

export const codex: AgentDriver = { id: 'codex', name: 'Codex', plan: 'ChatGPT', probe, open, login }
