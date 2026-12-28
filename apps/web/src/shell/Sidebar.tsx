import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { MQ, useMedia } from '../lib/useMedia.ts'
import type { BotListItem } from '@aris/contracts'
import type { Rpc } from '../lib/rpc.ts'
import type { z } from 'zod'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { waitingText } from '../lib/activity.ts'
import { useDensity } from '../lib/density.ts'
import { navigate, ratingsTabPath } from '../lib/route.ts'
import { usePopover } from '../lib/usePopover.ts'
import { fmtListTime } from '../lib/time.ts'
import { matches } from '../lib/fold.ts'
import { PaletteButton } from './PaletteButton.tsx'
import { ListSearch } from './ListSearch.tsx'
import { BotMenu, SectionHeadMenu, type SectionT } from './SectionMenu.tsx'
import { UndoToast } from './UndoToast.tsx'

type BotT = z.infer<typeof BotListItem>
export type GroupT = Awaited<ReturnType<Rpc['groups']['list']>>[number]

/** Dòng phụ của nhóm: bot đang làm, hoặc tin cuối kèm người nói. */
function groupSub(g: GroupT, meId: string | undefined): { text: string; working: boolean } {
  const nameOf = (id: string | null | undefined) => g.members.find((m) => m.botId === id)?.name ?? 'Bot'
  if (g.running.length) {
    const first = nameOf(g.running[0])
    return { text: g.running.length === 1 ? `${first} đang làm…` : `${first} và ${g.running.length - 1} bot khác đang làm…`, working: true }
  }
  if (!g.last) return { text: g.members.map((m) => m.name).join(', '), working: false }
  if (g.last.role === 'bot') return { text: `${nameOf(g.last.botId)}: ${g.last.text}`, working: false }
  if (g.last.role === 'user') {
    // Chưa biết mình là ai thì chưa phân được tin của mình với tin người khác: chỉ hiện chữ.
    if (!meId) return { text: g.last.text, working: false }
    if (g.last.authorId && g.last.authorId === meId) return { text: `Bạn: ${g.last.text}`, working: false }
    return { text: g.last.authorName ? `${g.last.authorName}: ${g.last.text}` : g.last.text, working: false }
  }
  return { text: g.last.text, working: false }
}

/** Chồng linh vật tối đa 3 thành viên đầu trong ô 30px, như bản vẽ. */
export function MascotStack({ members }: { members: Array<{ botId: string; mascot: string }> }) {
  return <span className="g-stack" aria-hidden="true">{members.slice(0, 3).map((m) => <Mascot key={m.botId} id={m.mascot} size={20} />)}</span>
}

/** Bot đang chờ người lên đầu, các bot khác giữ thứ tự. */
const waitingFirst = (list: BotT[]) => [...list.filter((b) => b.waiting), ...list.filter((b) => !b.waiting)]

type MenuState = { kind: 'bot'; botId: string; x: number; y: number } | { kind: 'sect'; id: string; x: number; y: number }

/**
 * Cột danh sách trong tấm (GĐ 7A): ô tìm (⌘K) và nút "+" ở đầu cột 56px, nhóm và bot theo space, chân cột là chip space.
 */
/** Lý do bot cần xem, hiện ở tooltip và chữ ẩn của chấm. */
const reviewText = (n: { down: number; failed: number }) => `Cần xem: ${n.down} 👎, ${n.failed} lượt lỗi`

export function Sidebar({ spaces, bots, groups = [], activeGroupId = null, onCreateGroup, onImport, onImportTeam, onExportTeam, onCreateSpace, sections = [], activeId, runningBotId, me, onCreate, onPin, onMove, onCreateSection, onRenameSection, onRemoveSection, arisBotId, onArchive, onDelete, onDuplicate, toast, query, onQuery, spaceName, onSpaces, onPick, title }: {
  spaces: Array<{ id: string; name: string }>; bots: BotT[]; activeId: string | null; runningBotId: string | null
  me: { id?: string; name: string } | undefined; onCreate: () => void
  groups?: GroupT[]; activeGroupId?: string | null; onCreateGroup?: () => void
  /** Mở hộp Nhập bot từ tệp. */
  onImport?: () => void
  /** Mở hộp Nhập đội từ tệp. */
  onImportTeam?: () => void
  /** Mở hộp Xuất đội. */
  onExportTeam?: () => void
  /** Mở hộp Space mới; mục cuối menu +, sau vạch chia. */
  onCreateSpace?: () => void
  onPin?: (id: string, pinned: boolean) => void
  sections?: SectionT[]
  onMove?: (botId: string, sectionId: string | null) => void
  onCreateSection?: (botId: string, name: string) => void
  onRenameSection?: (id: string, name: string) => void
  onRemoveSection?: (id: string) => void
  /** Bot mặc định của tổ chức: không lưu trữ, không xoá được. */
  arisBotId?: string
  onArchive?: (botId: string) => void; onDelete?: (botId: string) => void
  /** Mở hộp Nhân bản; mục có với mọi bot quản lý được, kể cả Aris. */
  onDuplicate?: (botId: string) => void
  /** Thông báo ở cuối sidebar (Đã lưu trữ … · Hoàn tác, hoặc lời lỗi). `id` đổi thì hẹn giờ ẩn chạy lại. */
  toast?: { id?: number; text: string; onUndo?: () => void; onDone: () => void } | null
  /** GĐ 7A: chữ trong ô tìm đầu cột (Shell giữ). */
  query: string; onQuery(q: string): void
  /** Chân cột: chip space đang mở (bấm mở Cài đặt › Space). */
  spaceName?: string; onSpaces?(): void
  /** Bấm một dòng (điện thoại: sang màn chat dù bấm lại bot đang mở). */
  onPick?(): void
  /** Điện thoại: tiêu đề to "Bot" trên ô tìm. */
  title?: string
}) {
  const [menu, setMenu] = useState<MenuState | null>(null)
  const drawer = useMedia(MQ.drawer)
  const toastBox = toast && <div className="sidebar-toast"><UndoToast key={toast.id ?? toast.text} text={toast.text} onUndo={toast.onUndo} onDone={toast.onDone} /></div>
  const q = query.trim()
  const shownBots = q ? bots.filter((b) => matches(b.name, q)) : bots
  const shownGroups = q ? groups.filter((g) => matches(g.name, q)) : groups
  const none = !!q && !shownBots.length && !shownGroups.length
  const plus = usePopover()
  const plusBtn = useRef<HTMLButtonElement>(null)
  const plusMenu = useRef<HTMLDivElement>(null)
  useEffect(() => { if (plus.open) plusMenu.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus() }, [plus.open])
  // Giữ lâu 500 ms mở menu; thả tay ngay sau đó không được coi là bấm vào bot.
  const compact = useDensity() === 'compact'
  const press = useRef<{ timer?: ReturnType<typeof setTimeout>; fired: boolean }>({ fired: false })
  const cancelPress = () => { clearTimeout(press.current.timer) }
  const row = (b: BotT) => {
    // Bot cần xem (và không đang chờ người): bấm dòng mở thẳng tab Đánh giá.
    const review = !!b.needsReview && !b.waiting
    const href = review ? ratingsTabPath(b.id) : `/app/${b.id}`
    return (
    <a key={b.id} className="bot-row" href={href} aria-current={b.id === activeId ? 'page' : undefined}
      onClick={(e) => { e.preventDefault(); if (press.current.fired) { press.current.fired = false; return } onPick?.(); navigate(href) }}
      onContextMenu={(e) => { e.preventDefault(); setMenu({ kind: 'bot', botId: b.id, x: e.clientX, y: e.clientY }) }}
      onTouchStart={(e) => {
        const t = e.touches[0]; press.current.fired = false
        press.current.timer = setTimeout(() => { press.current.fired = true; setMenu({ kind: 'bot', botId: b.id, x: t?.clientX ?? 0, y: t?.clientY ?? 0 }) }, 500)
      }}
      onTouchEnd={cancelPress} onTouchMove={cancelPress} onTouchCancel={cancelPress}>
      <Mascot id={b.mascot} size={compact ? 20 : 30} working={!b.waiting && (b.id === runningBotId || !!b.assignedBy)} />
      <span className="name">{b.name}</span>
      {/* Gọn: chỉ tên + giờ; bot chờ người có chấm thay giờ, có tin chưa đọc thì số thay giờ (một hàng 34px), không dòng tin cuối. */}
      {!(compact && (b.waiting || review || (b.unread > 0 && b.id !== activeId))) && <span className="time">{b.last ? fmtListTime(new Date(b.last.at)) : ''}</span>}
      {!compact && (b.waiting
        ? <span className="preview status">{waitingText(b.waiting.kind, b.waiting.tool)}</span>
        : b.assignedBy
        ? <span className="preview status working">Đang làm việc {b.assignedBy} giao</span>
        : b.id === runningBotId || b.lastRun?.status === 'running'
        ? <span className="preview status working">Đang làm…</span>
        : <span className="preview">{b.last?.text || b.description || (b.modelUsable ? 'Sẵn sàng' : b.modelId ? 'Model không khả dụng' : 'Chưa chọn model')}</span>)}
      {b.waiting && <span className="wait-dot"><span className="visually-hidden"> đang chờ bạn</span></span>}
      {review && (
        <>
          <span className="review-dot" aria-hidden="true" title={reviewText(b.needsReview!)} />
          <span className="visually-hidden">{` ${reviewText(b.needsReview!).toLowerCase()}`}</span>
        </>
      )}
      {!b.waiting && b.unread > 0 && b.id !== activeId && <span className="unread num">{b.unread}<span className="visually-hidden"> tin chưa đọc</span></span>}
      <button type="button" className="icon-btn pin" aria-label={`${b.pinned ? 'Bỏ ghim' : 'Ghim'} ${b.name}`} aria-pressed={b.pinned}
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); onPin?.(b.id, !b.pinned) }}><Icon name="pin" /></button>
    </a>
    )
  }
  const groupRow = (g: GroupT) => {
    const sub = groupSub(g, me?.id)
    const active = g.id === activeGroupId
    return (
      <a key={`g-${g.id}`} className="group-row" href={`/app/g/${g.id}`} aria-current={active ? 'page' : undefined}
        onClick={(e) => { e.preventDefault(); onPick?.(); navigate(`/app/g/${g.id}`) }}>
        <MascotStack members={g.members} />
        <span className="name">{g.name}</span>{!(compact && g.unread > 0 && !active) && <span className="time">{g.last ? fmtListTime(new Date(g.last.at)) : ''}</span>}
        {!compact && <span className={sub.working ? 'preview status working' : 'preview'}>{sub.text}</span>}
        {g.unread > 0 && !active && <span className="unread num">{g.unread}<span className="visually-hidden"> tin chưa đọc</span></span>}
      </a>
    )
  }
  const pinned = waitingFirst(shownBots.filter((b) => b.pinned))
  // Section của space: không có spaceId thì coi là của mọi space.
  const sectionsOf = (spaceId: string) => sections.filter((s) => !s.spaceId || s.spaceId === spaceId).sort((a, b) => a.name.localeCompare(b.name, 'vi'))
  const sectionHead = (s: SectionT) => (
    <div key={`sect-${s.id}`} className="sect"><span>{s.name}</span>
      <button type="button" className="icon-btn" data-sect-menu aria-haspopup="menu" aria-label={`Tuỳ chọn section ${s.name}`} aria-expanded={menu?.kind === 'sect' && menu.id === s.id}
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ kind: 'sect', id: s.id, x: r.left, y: r.bottom + 4 }) }}><Icon name="more" /></button>
    </div>
  )
  const spaceBody = (spaceId: string, list: BotT[]) => {
    const secs = sectionsOf(spaceId)
    const out: React.ReactNode[] = []
    // Nhóm của space nằm trên bot, dưới nhãn "Nhóm"; nhóm không ghim trong phần 3.
    const own = shownGroups.filter((g) => g.spaceId === spaceId)
    if (own.length) out.push(<div key="groups" className="sect"><span>Nhóm</span></div>, ...own.map(groupRow))
    let inSection = false
    for (const s of secs) {
      const inside = waitingFirst(list.filter((b) => b.sectionId === s.id))
      if (!inside.length) continue
      inSection = true
      out.push(sectionHead(s), ...inside.map(row))
    }
    const loose = waitingFirst(list.filter((b) => !b.sectionId || !secs.some((s) => s.id === b.sectionId)))
    if (loose.length && (inSection || own.length > 0)) out.push(<div key="loose" className="sect"><span>Chưa xếp</span></div>)
    out.push(...loose.map(row))
    return out
  }
  // Menu "+": mở thì focus mục đầu, mũi tên đi giữa các mục, Esc hay chọn xong thì focus về nút "+"
  // (hộp Bot mới, Nhóm mới đóng lại thì trả focus về chỗ đã focus lúc mở, tức nút này).
  const pickPlus = (fn: () => void) => { plus.setOpen(false); plusBtn.current?.focus(); fn() }
  const plusKeys = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = [...(plusMenu.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])]
    const i = items.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus() }
    else if (e.key === 'Home') { e.preventDefault(); items[0]?.focus() }
    else if (e.key === 'End') { e.preventDefault(); items.at(-1)?.focus() }
    else if (e.key === 'Escape') { e.preventDefault(); plus.setOpen(false); plusBtn.current?.focus() }
  }
  const menuBot = menu?.kind === 'bot' ? bots.find((b) => b.id === menu.botId) : undefined
  const menuSect = menu?.kind === 'sect' ? sections.find((s) => s.id === menu.id) : undefined
  return (
    <aside className="sidebar" aria-label="Nhóm và bot của bạn" data-density={compact ? 'compact' : undefined}>
      {title && <div className="list-bar"><h1 className="list-title">{title}</h1><PaletteButton /></div>}
      <div className="col-head">
        <ListSearch label="Tìm bot, nhóm…" value={query} onChange={onQuery} hotkey />
        <div className="plus-menu" ref={plus.ref}>
          <button type="button" ref={plusBtn} className="icon-btn" aria-label="Tạo mới" aria-haspopup="menu" aria-expanded={plus.open} onClick={() => plus.setOpen(!plus.open)}><Icon name="plus" /></button>
          {plus.open && (
            <div className="menu" role="menu" aria-label="Tạo mới" ref={plusMenu} onKeyDown={plusKeys}>
              <button type="button" role="menuitem" onClick={() => pickPlus(onCreate)}><Icon name="bot" /><span>Bot mới</span></button>
              {onCreateGroup && <button type="button" role="menuitem" onClick={() => pickPlus(onCreateGroup)}><Icon name="users" /><span>Nhóm mới</span></button>}
              {onImport && <button type="button" role="menuitem" onClick={() => pickPlus(onImport)}><Icon name="upload" /><span>Nhập bot từ tệp</span></button>}
              {onImportTeam && <button type="button" role="menuitem" onClick={() => pickPlus(onImportTeam)}><Icon name="upload" /><span>Nhập đội từ tệp</span></button>}
              {onExportTeam && <button type="button" role="menuitem" onClick={() => pickPlus(onExportTeam)}><Icon name="download" /><span>Xuất đội…</span></button>}
              {onCreateSpace && <><hr className="menu-sep" /><button type="button" role="menuitem" onClick={() => pickPlus(onCreateSpace)}><Icon name="space" /><span>Space mới</span></button></>}
            </div>
          )}
        </div>
      </div>
      <nav className="roster">
        {pinned.length > 0 && <div><div className="space-head"><span>Đã ghim</span></div>{pinned.map(row)}</div>}
        {spaces.map((s) => {
          const list = shownBots.filter((b) => b.spaceId === s.id && !b.pinned)
          if (!list.length && !shownGroups.some((g) => g.spaceId === s.id) && pinned.some((b) => b.spaceId === s.id)) return null
          if (q && !list.length && !shownGroups.some((g) => g.spaceId === s.id)) return null
          return <div key={s.id}>{spaces.length > 1 && <div className="space-head"><span>{s.name}</span></div>}{spaceBody(s.id, list)}</div>
        })}
        {none && (
          <div className="list-none-wrap">
            <p className="list-none">Không có bot hay nhóm nào khớp</p>
            <button type="button" className="text-act" onClick={() => onQuery('')}>Xoá tìm kiếm</button>
          </div>
        )}
      </nav>
      {menuBot && menu?.kind === 'bot' && (
        <BotMenu botName={menuBot.name} current={menuBot.sectionId} sections={sectionsOf(menuBot.spaceId)} x={menu.x} y={menu.y} onClose={() => setMenu(null)}
          onMove={(sid) => onMove?.(menuBot.id, sid)} onCreate={(name) => onCreateSection?.(menuBot.id, name)}
          canManage={!!menuBot.canManage && menuBot.id !== arisBotId && !!onArchive && !!onDelete}
          onArchive={() => onArchive?.(menuBot.id)} onDelete={() => onDelete?.(menuBot.id)}
          onDuplicate={menuBot.canManage && onDuplicate ? () => onDuplicate(menuBot.id) : undefined} />
      )}
      {menuSect && menu?.kind === 'sect' && (
        <SectionHeadMenu name={menuSect.name} x={menu.x} y={menu.y} onClose={() => setMenu(null)}
          onRename={(name) => onRenameSection?.(menuSect.id, name)} onRemove={() => onRemoveSection?.(menuSect.id)} />
      )}
      {toast && (drawer ? createPortal(toastBox, document.body) : toastBox)}
      <div className="sidebar-foot">
        {spaceName && (
          <button type="button" className="space-chip" onClick={onSpaces}>
            <span className="space-ic" aria-hidden="true">{spaceName.trim()[0]?.toUpperCase() ?? '?'}</span><span>{spaceName}</span>
          </button>
        )}
        {onCreateSpace && <button type="button" className="icon-btn" aria-label="Thêm space" onClick={onCreateSpace}><Icon name="plus" /></button>}
      </div>
    </aside>
  )
}
