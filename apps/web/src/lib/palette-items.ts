import type { IconName } from '../components/Icon.tsx'
import type { MessageHit } from '@aris/contracts'
import { SETTINGS_NAV } from '../settings/Settings.tsx'
import type { Density } from './density.ts'
import { matches } from './fold.ts'
import type { Recent, RecentKind } from './recent.ts'
import { ADMIN_SECTIONS, adminPath } from './route.ts'

export type PaletteCmd = 'new-bot' | 'new-group' | 'new-routine' | 'new-skill' | 'theme' | 'density'
/** `more`: tìm tiếp tin cũ hơn (bảng giữ nguyên, không đóng). */
export type PaletteAction = { go: string } | { settings: string } | { cmd: PaletteCmd } | { more: true }
/** Tìm tin: chưa có kết quả · còn tin cũ chưa quét · đang tìm tiếp · tìm tiếp bị lỗi · đã tìm hết. */
export type MessageState = 'none' | 'more' | 'loading' | 'failed' | 'done'
export type PaletteLead = { mascot: string } | { stack: Array<{ botId: string; mascot: string }> } | { icon: IconName } | { letter: string }
export type PaletteGroupKey = 'recent' | 'bots' | 'messages' | 'guests' | 'routines' | 'memory' | 'goto' | 'commands'
/** `snippet`: dòng tin nhắn (đoạn trích, tô theo `q`); `sub` khi đó là ngày. */
export type PaletteItem = { key: string; name: string; sub?: string; kind?: string; lead: PaletteLead; action: PaletteAction; snippet?: { text: string; q: string }; disabled?: true }
/** `foot`: dòng chữ cuối nhóm (không chọn được). */
export type PaletteGroup = { key: PaletteGroupKey; title: string; items: PaletteItem[]; foot?: string[] }
export type PaletteData = {
  bots: Array<{ id: string; name: string; mascot: string; spaceId: string }>
  groups: Array<{ id: string; name: string; spaceId: string; members: Array<{ botId: string; mascot: string }> }>
  spaces: Array<{ id: string; name: string }>
  routines: Array<{ id: string; name: string; botMascot: string; describe: string }>
  memory: Array<{ scope: 'shared' | 'bot'; id: string; name: string; mascot?: string; count: number }>
  /** Kết quả `threads.search` cho chữ đang gõ (nối mọi trang đã tải). */
  messages: MessageHit[]; messageState: MessageState
  /** Trang tìm tiếp mới nhất; vắng mặt khi mới có trang đầu. `scannedTo`: đã quét lùi tới giờ này. */
  messagePage?: { hits: number; scannedTo?: string | null }
  guests: Array<{ id: string; title: string; kind: 'direct' | 'group'; channelName: string; spaceName: string | null }>
  recentGuests: PaletteData['guests']
  ready: Record<RecentKind, boolean>
  canAdmin: boolean; inbox: boolean; theme: 'light' | 'dark'; density: Density
}

const TITLE: Record<PaletteGroupKey, string> = { recent: 'Gần đây', bots: 'Bot và nhóm', messages: 'Tin nhắn', guests: 'Khách', routines: 'Lịch việc', memory: 'Memory', goto: 'Đi tới', commands: 'Lệnh nhanh' }
const KIND: Record<RecentKind, string> = { bot: 'Bot', group: 'Nhóm', guest: 'Khách', routine: 'Lịch việc', memory: 'Memory' }
const LIMIT = 5
const GUEST_LIMIT = 8

/** Ngày của tin: hôm nay thì "hôm nay 09:12", còn lại "03/12" (khác năm thì "03/12/2025"). */
export function hitDate(at: string, now = new Date()): string {
  const d = new Date(at), p = (n: number) => String(n).padStart(2, '0')
  if (d.toDateString() === now.toDateString()) return `hôm nay ${p(d.getHours())}:${p(d.getMinutes())}`
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}${d.getFullYear() === now.getFullYear() ? '' : `/${d.getFullYear()}`}`
}

/** Đường tới tin: chat riêng, thread API của chính người xem (`?api=`), hay nhóm. Neo `#msg-<id>@<seq>` để tải trang quanh tin cũ. */
export function hitPath(h: MessageHit): string {
  const a = `#msg-${h.messageId}@${h.seq}`
  if (h.kind === 'group') return `/app/g/${h.groupId}${a}`
  return h.kind === 'api' ? `/app/${h.botId}?api=${encodeURIComponent(h.threadId)}${a}` : `/app/${h.botId}${a}`
}
const messageItem = (h: MessageHit, q: string): PaletteItem => ({
  key: `msg:${h.messageId}`, name: h.title,
  sub: h.kind === 'group' ? `nhóm · ${hitDate(h.at)}` : hitDate(h.at),
  lead: h.kind === 'group' ? { stack: h.members ?? [] } : { mascot: h.mascot ?? '' },
  action: { go: hitPath(h) }, snippet: { text: h.snippet, q },
})

/** Dòng cuối nhóm "Tin nhắn": giữ nguyên `key` qua mọi trạng thái để lựa chọn không nhảy sang mục khác. */
const moreItem = (name: string, disabled?: true): PaletteItem => ({ key: 'msg:more', name, lead: { icon: 'search' }, action: { more: true }, disabled })
const scanned = (at?: string | null) => (at ? `Đã quét tới ${hitDate(at)}, chưa thấy thêm` : 'Chưa thấy thêm trong các tin vừa quét')

/** Câu báo kết quả của lần "Tìm tiếp" cho trình đọc màn hình; chuỗi rỗng khi chưa bấm. */
export function messageStatus(d: Pick<PaletteData, 'messageState' | 'messagePage'>): string {
  const s = d.messageState, page = d.messagePage
  if (s === 'loading') return 'Đang tìm tin cũ hơn…'
  if (s === 'failed') return 'Không tìm tiếp được. Thử lại sau.'
  if (s === 'none' || !page) return ''
  if (page.hits) return `Tìm thêm được ${page.hits} tin${s === 'done' ? '. Đã tìm hết tin nhắn' : ''}`
  return s === 'done' ? 'Đã tìm hết tin nhắn' : scanned(page.scannedTo)
}

/**
 * Nhóm "Tin nhắn". Tìm hết ngay trang đầu mà không có gì: chỉ nói khi còn nhóm khác (`others`), không thì câu "Không thấy gì khớp" lo.
 * Trang tìm tiếp cuối cùng rỗng: nút đổi thành dòng mờ "Đã tìm hết tin nhắn" tại chỗ, không biến mất dưới tay người dùng.
 */
function messageGroup(k: string, d: PaletteData, others: boolean): PaletteGroup[] {
  const s = d.messageState, page = d.messagePage, hits = d.messages.map((h) => messageItem(h, k))
  const ended = s === 'done' && page?.hits === 0
  if (k.length < 2 || s === 'none' || (s === 'done' && !ended && !hits.length && !others)) return []
  const none = hits.length ? [] : ['Không thấy tin nhắn nào khớp']
  const foot = s === 'done' ? (ended ? none : hits.length ? ['Đã tìm hết tin nhắn'] : none)
    : s === 'failed' ? ['Không tìm tiếp được. Thử lại sau.']
      : s === 'more' && page?.hits === 0 ? [scanned(page.scannedTo)]
        : hits.length ? [] : ['Chưa thấy trong các tin đã quét']
  const last = ended ? [moreItem('Đã tìm hết tin nhắn', true)]
    : s === 'done' ? []
      : [s === 'loading' ? moreItem('Đang tìm tin cũ hơn…', true) : moreItem('Tìm tiếp tin cũ hơn')]
  return [{ key: 'messages', title: TITLE.messages, items: [...hits, ...last], foot }]
}

const join = (...xs: Array<string | null | undefined>) => xs.filter(Boolean).join(' · ')
const spaceName = (d: PaletteData, id: string) => d.spaces.find((s) => s.id === id)?.name
const memName = (m: PaletteData['memory'][number]) => (m.scope === 'shared' ? `Memory chung · ${m.name}` : `Ghi chú của ${m.name}`)

const botItem = (d: PaletteData, b: PaletteData['bots'][number]): PaletteItem => ({ key: `bot:${b.id}`, name: b.name, sub: spaceName(d, b.spaceId), lead: { mascot: b.mascot }, action: { go: `/app/${b.id}` } })
const groupItem = (d: PaletteData, g: PaletteData['groups'][number]): PaletteItem => ({ key: `group:${g.id}`, name: g.name, sub: spaceName(d, g.spaceId), lead: { stack: g.members }, action: { go: `/app/g/${g.id}` } })
const guestItem = (g: PaletteData['guests'][number]): PaletteItem => ({ key: `guest:${g.id}`, name: g.title, sub: join(g.channelName, g.spaceName), lead: { icon: g.kind === 'group' ? 'users' : 'inbox' }, action: { go: `/app/inbox/${g.id}` } })
const routineItem = (r: PaletteData['routines'][number]): PaletteItem => ({ key: `routine:${r.id}`, name: r.name, sub: r.describe, lead: { mascot: r.botMascot }, action: { go: `/app/routines/${r.id}` } })
const memoryItem = (m: PaletteData['memory'][number]): PaletteItem => ({
  key: `memory:${m.scope}:${m.id}`, name: memName(m), sub: `${m.count} ghi chú`,
  lead: m.scope === 'bot' && m.mascot ? { mascot: m.mascot } : { letter: (m.name.trim()[0] ?? '?').toUpperCase() },
  action: { go: `/app/memory/${m.scope === 'shared' ? 'space' : 'bot'}/${m.id}` },
})

function gotoItems(d: PaletteData): PaletteItem[] {
  const pages: PaletteItem[] = [
    ...(d.inbox ? [{ key: 'go:inbox', name: 'Hội thoại khách', lead: { icon: 'inbox' }, action: { go: '/app/inbox' } } as PaletteItem] : []),
    { key: 'go:routines', name: 'Lịch việc', lead: { icon: 'clock' }, action: { go: '/app/routines' } },
    { key: 'go:memory', name: 'Memory', lead: { icon: 'book' }, action: { go: '/app/memory' } },
    { key: 'go:skills', name: 'Skills và Kết nối', lead: { icon: 'apps' }, action: { go: '/app/skills/mine' } },
  ]
  const settings = SETTINGS_NAV.map(([k, label, icon]): PaletteItem => ({ key: `set:${k}`, name: `Cài đặt › ${label}`, lead: { icon }, action: { settings: k } }))
  const admin = d.canAdmin ? ADMIN_SECTIONS.map(([k, label, icon]): PaletteItem => ({ key: `adm:${k}`, name: `Quản trị › ${label}`, lead: { icon }, action: { go: adminPath(k) } })) : []
  return [...pages, ...settings, ...admin]
}

function commandItems(d: PaletteData): PaletteItem[] {
  return [
    { key: 'cmd:new-bot', name: 'Bot mới', lead: { icon: 'bot' }, action: { cmd: 'new-bot' } },
    { key: 'cmd:new-group', name: 'Nhóm mới', lead: { icon: 'users' }, action: { cmd: 'new-group' } },
    { key: 'cmd:new-routine', name: 'Lịch việc mới', lead: { icon: 'clock' }, action: { cmd: 'new-routine' } },
    { key: 'cmd:new-skill', name: 'Skill mới', lead: { icon: 'file' }, action: { cmd: 'new-skill' } },
    { key: 'cmd:theme', name: d.theme === 'dark' ? 'Đổi sang giao diện sáng' : 'Đổi sang giao diện tối', lead: { icon: d.theme === 'dark' ? 'sun' : 'moon' }, action: { cmd: 'theme' } },
    { key: 'cmd:density', name: d.density === 'compact' ? 'Mật độ danh sách: Thường' : 'Mật độ danh sách: Gọn', lead: { icon: 'menu' }, action: { cmd: 'density' } },
  ]
}

/** Một mục Gần đây → dòng theo dữ liệu hiện có; null khi không còn (đã xoá, mất quyền). */
function resolveRecent(d: PaletteData, r: Recent): PaletteItem | null {
  const withKind = (i: PaletteItem | null) => (i ? { ...i, kind: KIND[r.kind] } : null)
  switch (r.kind) {
    case 'bot': { const b = d.bots.find((x) => x.id === r.id); return withKind(b ? botItem(d, b) : null) }
    case 'group': { const g = d.groups.find((x) => x.id === r.id); return withKind(g ? groupItem(d, g) : null) }
    case 'guest': { const g = d.recentGuests.find((x) => x.id === r.id); return withKind(g ? guestItem(g) : null) }
    case 'routine': { const x = d.routines.find((y) => y.id === r.id); return withKind(x ? routineItem(x) : null) }
    case 'memory': { const m = d.memory.find((y) => y.id === r.id && (y.scope === 'shared' ? 'space' : 'bot') === r.scope); return withKind(m ? memoryItem(m) : null) }
  }
}

export function buildPalette(q: string, d: PaletteData, recent: Recent[]): { groups: PaletteGroup[]; gone: Recent[] } {
  const k = q.trim()
  const group = (key: PaletteGroupKey, items: PaletteItem[], limit = LIMIT): PaletteGroup[] => (items.length ? [{ key, title: TITLE[key], items: items.slice(0, limit) }] : [])
  if (!k) {
    const gone: Recent[] = []
    const items: PaletteItem[] = []
    for (const r of recent) {
      const it = resolveRecent(d, r)
      if (it) items.push(it); else if (d.ready[r.kind]) gone.push(r)
    }
    return { groups: [...group('recent', items), ...group('commands', commandItems(d), commandItems(d).length)], gone }
  }
  const hit = (i: PaletteItem) => matches(i.name, k)
  const bots = group('bots', [...d.bots.map((b) => botItem(d, b)), ...d.groups.map((g) => groupItem(d, g))].filter(hit))
  const rest = [
    ...group('guests', d.inbox ? d.guests.map(guestItem) : [], GUEST_LIMIT),
    ...group('routines', d.routines.map(routineItem).filter(hit)),
    ...group('memory', d.memory.map(memoryItem).filter(hit)),
    ...group('goto', gotoItems(d).filter(hit)),
    ...group('commands', commandItems(d).filter(hit)),
  ]
  // Tin nhắn chỉ khi gõ từ 2 ký tự.
  return { groups: [...bots, ...messageGroup(k, d, bots.length + rest.length > 0), ...rest], gone: [] }
}
