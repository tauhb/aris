// NC11: lõi "chạy một lượt + stream SSE" dùng chung. Không biết gì về khoá hay cookie: người gọi đưa `read` (khoá API: withTenant
// của chủ khoá; widget NC8: systemDb cho thread khách). Chỉ phát chữ của bot; sự kiện nội bộ khác không ra ngoài.
import { and, eq, gte, inArray, isNull } from 'drizzle-orm'
import { encodeSse, TERMINAL_EVENTS, type PublicEventT, type PublicRunT } from '@aris/contracts/public-api'
import { listEvents, runBotOutput, schema, waitingCardsOfRuns, WAITING_CARD_KINDS, type Db, type Tx } from '@aris/db'
import type { EventBus } from '../event-bus.ts'
import { sendMessage, type UserCtx } from '../send.ts'

export type Reader = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>
/**
 * `actionUrl`: nơi người dùng mở để xử lý thẻ đang chờ. Bỏ trống thì là trang bot trên web, mục Từ API (đúng cho khoá API).
 * Người gọi khác (widget NC8: khách không vào được web) tự đưa hàm của mình.
 */
export type StreamDeps = { master: Buffer; events: EventBus; baseUrl: string; systemDb: Db; actionUrl?: (botId: string, threadId: string) => string }

const KIND = { 'tool-approval': 'approval', approval: 'approval', ask: 'question', 'secret-request': 'secret', connect: 'connect', need: 'other', 'app-public': 'approval', budget_stop: 'budget' } as const
const errorText = (e: unknown) => (e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : 'Lượt chạy hỏng')
const actionUrl = (d: StreamDeps, botId: string, threadId: string) => d.actionUrl?.(botId, threadId) ?? `${d.baseUrl}/app/${botId}?api=${threadId}`

export function startRun(ctx: UserCtx, p: { botId: string; threadId: string; input: string; clientNonce: string; apiKeyId?: string }) {
  return sendMessage(ctx, { botId: p.botId, text: p.input, clientNonce: p.clientNonce, apiThreadId: p.threadId, apiKeyId: p.apiKeyId })
}

/**
 * Còn việc giao cho đồng đội chưa có kết quả. Quy tắc: lấy các chuỗi (chain) có ít nhất một bot_message do CHÍNH lượt này gửi (from_run_id = lượt),
 * rồi chỉ tính các 'ask' chưa có result_status được tạo từ lúc lượt này bắt đầu. Ask cũ chưa trả lời trong một chuỗi dùng lại từ lượt trước
 * (tạo trước lượt này) không chặn. Đọc bằng systemDb, chỉ trả boolean.
 */
async function teamPending(sys: Db, runId: string, startedAt: Date): Promise<boolean> {
  const M = schema.botMessage
  const chains = sys.select({ c: M.chainId }).from(M).where(eq(M.fromRunId, runId))
  const [row] = await sys.select({ id: M.id }).from(M).where(and(eq(M.kind, 'ask'), isNull(M.resultStatus), gte(M.createdAt, startedAt), inArray(M.chainId, chains))).limit(1)
  return !!row
}

export async function publicStatus(read: Reader, d: StreamDeps, runId: string, o: { team?: boolean } = {}): Promise<PublicRunT | null> {
  const got = await read(async (tx) => {
    const [r] = await tx.select().from(schema.run).where(eq(schema.run.id, runId))
    if (!r) return null
    const cards = r.status === 'running' || r.status === 'parked' ? await waitingCardsOfRuns(tx, d.master, r.spaceId, [r.id]) : []
    const output = r.status === 'completed' ? (await runBotOutput(tx, d.master, r.id)).text : null
    return { r, cards, output }
  })
  if (!got) return null
  const { r, cards, output } = got
  const base = { runId: r.id, conversationId: r.threadId, botId: r.botId, output: null, error: null, waiting: null, createdAt: r.createdAt.toISOString(), endedAt: r.endedAt?.toISOString() ?? null }
  if (r.status === 'waiting' || r.status === 'queued') return { ...base, status: 'queued' }
  // `parked`: lượt đỗ chờ người duyệt, API công khai coi như đang chờ người (needs_input), không phải xong hay lỗi.
  if (r.status === 'running' || r.status === 'parked') {
    const c = cards[0]
    return c ? { ...base, status: 'needs_input', waiting: { kind: KIND[c.kind], actionUrl: actionUrl(d, r.botId, r.threadId) } } : { ...base, status: 'running' }
  }
  if (r.status === 'completed') return o.team && await teamPending(d.systemDb, r.id, r.createdAt) ? { ...base, status: 'running' } : { ...base, status: 'completed', output: output ?? '' }
  if (r.status === 'failed') return { ...base, status: 'failed', error: errorText(r.error) }
  return { ...base, status: 'cancelled' }
}

const TERMINAL_STATUS_EVENT: Partial<Record<PublicRunT['status'], 'run.completed' | 'run.failed' | 'run.cancelled'>> = { completed: 'run.completed', failed: 'run.failed', cancelled: 'run.cancelled' }
const textOf = (blocks: Array<{ type: string; text?: string }>) => blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n')
const hasWaitingCard = (blocks: Array<{ type: string; card?: Record<string, unknown> }>) =>
  blocks.some((b) => b.type === 'card' && b.card?.state === 'waiting' && (WAITING_CARD_KINDS as readonly string[]).includes(String(b.card?.kind)))

type Internal = Awaited<ReturnType<typeof listEvents>>[number]['event']

async function toPublic(read: Reader, d: StreamDeps, e: Internal): Promise<PublicEventT[]> {
  switch (e.type) {
    case 'run.started': return [{ event: 'run.started', data: { runId: e.runId } }]
    case 'thread.progress': return [{ event: 'message.delta', data: { runId: e.runId, text: e.delta } }]
    case 'thread.message.created':
    case 'thread.message.updated': {
      const m = e.message
      const budgetWait = m.role === 'system' && (m.blocks as Array<{ type: string; card?: Record<string, unknown> }>).some((b) => b.type === 'card' && b.card?.kind === 'budget_stop')
      if ((m.role !== 'bot' && !budgetWait) || !m.runId) return []
      const out: PublicEventT[] = []
      const text = textOf(m.blocks as Array<{ type: string; text?: string }>)
      if (e.type === 'thread.message.created' && text) out.push({ event: 'message.completed', data: { runId: m.runId, messageId: m.id, text } })
      if (hasWaitingCard(m.blocks as Array<{ type: string; card?: Record<string, unknown> }>)) {
        const s = await publicStatus(read, d, m.runId)
        if (s?.status === 'needs_input' && s.waiting) out.push({ event: 'run.needs_input', data: { runId: m.runId, kind: s.waiting.kind, actionUrl: s.waiting.actionUrl } })
      }
      return out
    }
    case 'run.completed': return [{ event: 'run.completed', data: { runId: e.runId, output: (await read((tx) => runBotOutput(tx, d.master, e.runId))).text } }]
    case 'run.failed': return [{ event: 'run.failed', data: { runId: e.runId, error: e.error } }]
    case 'run.cancelled': return [{ event: 'run.cancelled', data: { runId: e.runId } }]
    default: return []
  }
}

export async function* streamRun(read: Reader, d: StreamDeps, p: { threadId: string; afterSeq: number; runId?: string; signal: AbortSignal; /** false: chủ khoá mất quyền, đóng luồng ngay. */ alive?: () => Promise<boolean> }): AsyncGenerator<{ id: number; event: PublicEventT }> {
  let after = p.afterSeq
  while (!p.signal.aborted) {
    if (p.alive && !(await p.alive())) return
    const wake = d.events.waitFor(p.threadId, 15_000, p.signal)
    const items = await read((tx) => listEvents(tx, d.master, { threadId: p.threadId, afterSeq: after, limit: 200 }))
    for (const it of items) {
      after = it.seq
      for (const ev of await toPublic(read, d, it.event)) {
        if (p.runId && ev.data.runId !== p.runId) continue
        yield { id: it.seq, event: ev }
        if (p.runId && (TERMINAL_EVENTS as readonly string[]).includes(ev.event)) return
      }
    }
    if (items.length === 200) continue
    // Lượt đã kết thúc từ trước mốc afterSeq (trình duyệt nối lại với Last-Event-ID = seq của sự kiện kết thúc): phát lại sự kiện kết thúc rồi đóng,
    // không thì luồng treo mãi với ping và giữ một chỗ trong 20 luồng của khoá.
    if (!items.length && p.runId) {
      const s = await publicStatus(read, d, p.runId)
      const term = s && TERMINAL_STATUS_EVENT[s.status]
      if (s && term) {
        const ev = term === 'run.completed' ? { event: term, data: { runId: s.runId, output: s.output ?? '' } } as const
          : term === 'run.failed' ? { event: term, data: { runId: s.runId, error: s.error ?? 'Lượt chạy hỏng' } } as const
          : { event: term, data: { runId: s.runId } } as const
        yield { id: after, event: ev }
        return
      }
    }
    await wake
  }
}

/** Ghi SSE: ping mỗi 15 giây, `recheck` mỗi 60 giây (false thì đóng), đóng khi người gọi ngắt. */
export function sseResponse(open: (signal: AbortSignal) => AsyncIterable<{ id: number; event: PublicEventT }>, o: { recheck?: () => Promise<boolean>; onClose?: () => void } = {}): Response {
  const ac = new AbortController()
  const enc = new TextEncoder()
  let ping: ReturnType<typeof setInterval> | undefined, check: ReturnType<typeof setInterval> | undefined
  const stop = () => { if (ac.signal.aborted) return; ac.abort(); clearInterval(ping); clearInterval(check); o.onClose?.() }
  const body = new ReadableStream<Uint8Array>({
    async start(ctrl) {
      ping = setInterval(() => { try { ctrl.enqueue(enc.encode(': ping\n\n')) } catch { stop() } }, 15_000)
      let fails = 0
      const close = () => { stop(); try { ctrl.close() } catch {} }
      if (o.recheck) check = setInterval(() => {
        o.recheck!().then((ok) => { fails = 0; if (!ok) close() }).catch((e: unknown) => {
          // Không ghi nội dung lỗi (có thể chứa khoá); chỉ tên lỗi. Lỗi liên tiếp 3 lần thì đóng, không mở mãi khi không kiểm lại được.
          console.error(`[v1 sse] recheck lỗi ${++fails}/3: ${(e as Error)?.name ?? 'Error'}`)
          if (fails >= 3) close()
        })
      }, 60_000)
      try {
        for await (const it of open(ac.signal)) ctrl.enqueue(enc.encode(encodeSse({ id: it.id, event: it.event.event, data: it.event.data })))
      } catch (e) { if (!ac.signal.aborted) console.error(`[v1 sse] ${(e as Error).name}`) }
      stop()
      try { ctrl.close() } catch {}
    },
    cancel() { stop() },
  })
  return new Response(body, { headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' } })
}
