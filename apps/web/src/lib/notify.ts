import { useCallback, useEffect, useRef } from 'react'
import type { BotNotify, ProductEventT, WaitingKind } from '@aris/contracts'
import { navigate } from './route.ts'

export type NotifyKind = 'done' | 'failed' | 'approve' | 'ask' | 'secret' | 'connect' | 'takeover' | 'budget'
export interface NotifySignal { botId: string; botName: string; kind: NotifyKind; runId: string; /** Việc của cuộc mật: thông báo chỉ có câu chung. */ sealedThreadId?: string }
export type NotifyPermission = NotificationPermission | 'unsupported'
export interface NotifyContext { botNotify: BotNotify; /** tab đang focus đúng bot của tín hiệu */ focused: boolean; permission: NotifyPermission }
export interface Notice { title: string; body: string; botId: string; tag: string; /** Đường mở khi bấm; không có thì mở bot. */ href?: string }
export interface InboxAlert { threadId: string; channelName: string; kind: 'needs' | 'stranger' | 'group' | 'limited' | 'failed'; at: Date }

const CARD_KIND: Record<WaitingKind, NotifyKind> = { 'tool-approval': 'approve', approval: 'approve', ask: 'ask', 'secret-request': 'secret', connect: 'connect', need: 'takeover', 'app-public': 'approve', budget_stop: 'budget' }
const NEEDS_YOU = new Set<NotifyKind>(['approve', 'ask', 'secret', 'connect', 'takeover', 'budget'])
const SEEN_MAX = 500

// Thông báo hiện trên màn hình khoá: chỉ tên bot và loại việc, không có chữ của tin hay lệnh.
const TITLE: Record<NotifyKind, (bot: string) => string> = {
  done: (b) => `${b} đã xong`, failed: (b) => `${b} gặp lỗi`, approve: (b) => `${b} cần bạn duyệt`,
  ask: (b) => `${b} hỏi bạn`, secret: (b) => `${b} cần bí mật`, connect: (b) => `${b} cần bạn nối kết nối`, takeover: (b) => `${b} cần bạn cầm máy`, budget: (b) => `${b} dừng chờ ngân sách`,
}

/** Cùng câu với thông báo của máy chủ (GĐ 3 đợt 4): không tên bot, không loại việc. */
const SEALED_TITLE = 'Bạn có tin mới trong cuộc trò chuyện mật'

/** Event SSE của một bot thành tín hiệu; null khi không phải việc đáng báo. */
export function signalOf(botId: string, botName: string, event: ProductEventT): NotifySignal | null {
  // Routine gọi routine_skip hoặc lượt nhận việc từ bot khác (quiet): không báo xong.
  if (event.type === 'run.completed') return event.skipped || event.quiet ? null : { botId, botName, kind: 'done', runId: event.runId }
  if (event.type === 'run.failed') return { botId, botName, kind: 'failed', runId: event.runId }
  if (event.type !== 'thread.message.created' || !event.message.runId) return null
  for (const b of event.message.blocks) {
    if (b.type !== 'card' || b.card.state !== 'waiting') continue
    const kind = CARD_KIND[b.card.kind as WaitingKind]
    if (kind) return { botId, botName, kind, runId: event.message.runId }
  }
  return null
}

export function shouldNotify(s: NotifySignal, o: NotifyContext): Notice | null {
  if (o.permission !== 'granted' || o.focused || o.botNotify === 'off') return null
  if (o.botNotify === 'needs' && !NEEDS_YOU.has(s.kind)) return null
  const n: Notice = { title: TITLE[s.kind](s.botName), body: '', botId: s.botId, tag: `aris:${s.botId}:${s.runId}:${s.kind}` }
  return s.sealedThreadId ? { ...n, title: SEALED_TITLE, href: `/app/${s.botId}?sealed=${encodeURIComponent(s.sealedThreadId)}` } : n
}

/** Mỗi (runId, loại) chỉ báo một lần trong tab; `tag` gộp giữa các tab. */
export function createNotifier(show: (n: Notice) => void) {
  const seen = new Set<string>()
  return {
    fire(s: NotifySignal, o: NotifyContext) {
      const n = shouldNotify(s, o)
      if (!n || seen.has(n.tag)) return
      seen.add(n.tag)
      if (seen.size > SEEN_MAX) seen.delete(seen.values().next().value!)
      show(n)
    },
  }
}

export interface BotDiffRow { id: string; name: string; waiting: { messageId: string; runId: string; kind: WaitingKind } | null; lastRun: { id: string; status: string; skipped?: boolean; quiet?: boolean } | null }

/** SSE chỉ mở cho bot đang xem; bot khác so hai lần tải danh sách. Bot mới thấy lần đầu không báo chuyện cũ. */
export function diffBots(prev: readonly BotDiffRow[], next: readonly BotDiffRow[]): NotifySignal[] {
  const out: NotifySignal[] = []
  const before = new Map(prev.map((b) => [b.id, b]))
  for (const b of next) {
    const p = before.get(b.id)
    if (!p) continue
    const signal = (kind: NotifyKind, runId: string) => out.push({ botId: b.id, botName: b.name, kind, runId })
    const r = b.lastRun
    if (r && !r.skipped && (r.status === 'failed' || (r.status === 'completed' && !r.quiet)) && (p.lastRun?.id !== r.id || p.lastRun.status !== r.status || (p.lastRun.quiet && !r.quiet))) signal(r.status === 'completed' ? 'done' : 'failed', r.id)
    if (b.waiting && b.waiting.messageId !== p.waiting?.messageId) signal(CARD_KIND[b.waiting.kind], b.waiting.runId)
  }
  return out
}

export const tabTitle = (unread: number) => (unread > 0 ? `(${unread}) aris` : 'aris')

export const permission = (): NotifyPermission => (typeof Notification === 'undefined' ? 'unsupported' : Notification.permission)

const INBOX_TITLE: Record<InboxAlert['kind'], string> = {
  needs: 'khách cần người', stranger: 'có người lạ nhắn tới', group: 'bot được thêm vào nhóm mới', limited: 'khách chạm giới hạn', failed: 'có tin gửi không được',
}
/** Hộp thư khách: chỉ tên kênh và loại việc, không có chữ của khách. focused: tab đang mở đúng hội thoại đó. */
export function inboxNotice(a: InboxAlert, o: { permission: NotifyPermission; focused: boolean }): Notice | null {
  if (o.permission !== 'granted' || o.focused) return null
  return { title: `${a.channelName}: ${INBOX_TITLE[a.kind]}`, body: '', botId: '', tag: `aris:inbox:${a.threadId}:${a.kind}:${new Date(a.at).getTime()}`, href: `/app/inbox/${a.threadId}` }
}

export function showNotice(n: Notice) {
  try {
    const shown = new Notification(n.title, { body: n.body, tag: n.tag })
    shown.onclick = () => { window.focus(); navigate(n.href ?? `/app/${n.botId}`); shown.close() }
  } catch { /* trình duyệt không cho tạo từ trang (Android): chấm chưa đọc và tiêu đề tab vẫn chạy */ }
}

/** Báo cho bot đang mở qua SSE (hàm trả về) và cho các bot còn lại qua danh sách bot. */
export function useNotifications<T extends BotDiffRow & { notify: BotNotify }>(bots: readonly T[] | undefined, activeId: string | null) {
  const notifier = useRef(createNotifier(showNotice))
  const latest = useRef({ bots, activeId })
  latest.current = { bots, activeId }
  const fire = useCallback((s: NotifySignal) => {
    const cur = latest.current
    notifier.current.fire(s, {
      botNotify: cur.bots?.find((b) => b.id === s.botId)?.notify ?? 'all',
      focused: s.botId === cur.activeId && document.hasFocus(),
      permission: permission(),
    })
  }, [])
  const prev = useRef<readonly T[] | undefined>(undefined)
  useEffect(() => {
    if (!bots) return
    if (prev.current) for (const s of diffBots(prev.current, bots)) fire(s)
    prev.current = bots
  }, [bots, fire])
  return useCallback((event: ProductEventT, sealedThreadId?: string | null) => {
    const { bots: list, activeId: id } = latest.current
    const b = list?.find((x) => x.id === id)
    const s = b && signalOf(b.id, b.name, event)
    if (s) fire(sealedThreadId ? { ...s, sealedThreadId } : s)
  }, [fire])
}
