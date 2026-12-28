import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { highlight } from '../lib/fold.ts'
import { openPath } from '../lib/msg-hash.ts'
import { closePalette, usePaletteOpen } from '../lib/palette.ts'
import { buildPalette, messageStatus, type MessageState, type PaletteCmd, type PaletteData, type PaletteItem, type PaletteLead } from '../lib/palette-items.ts'
import { dropRecent, type Recent, readRecent } from '../lib/recent.ts'
import { useRpc } from '../lib/rpc.ts'
import { openSettings } from '../lib/settings-param.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { MQ, useMedia } from '../lib/useMedia.ts'
import { MascotStack } from './Sidebar.tsx'
import type { PaletteBase } from './usePaletteData.ts'

type Data = PaletteBase & Pick<PaletteData, 'theme' | 'density'>

/** Bảng tìm nhanh ⌘K (GĐ 7 P2, bản vẽ BangTim / DtBangTim): tự đọc kho mở bảng, chỉ vẽ khi mở. */
export function CommandPalette({ data, onCommand }: { data: Data; onCommand(c: PaletteCmd): void }) {
  const open = usePaletteOpen()
  return open ? <Palette data={data} onCommand={onCommand} /> : null
}

function Lead({ lead }: { lead: PaletteLead }) {
  if ('mascot' in lead) return <span className="cmdk-m"><Mascot id={lead.mascot} size={24} /></span>
  if ('stack' in lead) return <span className="cmdk-m"><MascotStack members={lead.stack} /></span>
  if ('icon' in lead) return <span className="cmdk-ic"><Icon name={lead.icon} /></span>
  return <span className="cmdk-ic">{lead.letter}</span>
}

function Palette({ data, onCommand }: { data: Data; onCommand(c: PaletteCmd): void }) {
  const rpc = useRpc()
  const box = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const uid = useId()
  const phone = useMedia(MQ.phone)
  const listId = `${uid}-list`
  const optId = (key: string) => `${uid}-${key.replace(/[^\w-]/g, '_')}`
  useDialogTrap(box, { onClose: closePalette })
  useEffect(() => { inputRef.current?.focus() }, [])

  const [q, setQ] = useState('')
  const k = q.trim()
  const [dq, setDq] = useState('')
  useEffect(() => { const t = setTimeout(() => setDq(k), 200); return () => clearTimeout(t) }, [k])
  const [mq, setMq] = useState('')
  useEffect(() => { const t = setTimeout(() => setMq(k), 250); return () => clearTimeout(t) }, [k])
  // Gần đây đọc một lần mỗi lần mở (bảng gỡ khi đóng).
  const [recent] = useState<Recent[]>(() => readRecent())

  const guests = useQuery({ queryKey: ['palette-guests', dq], queryFn: () => rpc.channels.inboxSearch({ q: dq }), enabled: data.inbox && dq.length >= 2 && dq.length <= 100, retry: false })
  // Tin nhắn (NC23a): chữ đổi thì khoá truy vấn đổi, yêu cầu cũ bị huỷ (signal) và kết quả cũ không hiện.
  const msgOk = mq.length >= 2 && mq.length <= 100
  // Mỗi trang là một lần quét phía server; "Tìm tiếp" tải trang kế. Không tự tải lại khi cửa sổ lấy lại focus (đỡ quét lại mọi trang).
  const messages = useInfiniteQuery({
    queryKey: ['palette-messages', mq], queryFn: ({ pageParam, signal }) => rpc.threads.search({ q: mq, cursor: pageParam }, { signal }),
    initialPageParam: undefined as string | undefined, getNextPageParam: (last) => last.cursor ?? undefined,
    enabled: msgOk, retry: false, gcTime: 5000, refetchOnWindowFocus: false, refetchOnReconnect: false,
  })
  const msgSettled = k.length >= 2 && mq === k
  const pages = msgSettled ? messages.data?.pages : undefined
  const messageState: MessageState = !pages ? 'none' : messages.isFetchingNextPage ? 'loading' : messages.isFetchNextPageError ? 'failed' : messages.hasNextPage ? 'more' : 'done'
  const lastPage = pages && pages.length > 1 ? pages.at(-1)! : undefined
  const messagePage = lastPage && { hits: lastPage.hits.length, scannedTo: lastPage.scannedTo }
  const ids = recent.filter((r) => r.kind === 'guest').map((r) => r.id)
  const recentGuests = useQuery({ queryKey: ['palette-recent-guests', ids], queryFn: () => rpc.channels.inboxSearch({ ids }), enabled: data.inbox && ids.length > 0 })
  const ready = { ...data.ready, guest: data.inboxReady && (!data.inbox || !ids.length || recentGuests.isSuccess) }
  const settled = k.length >= 2 && dq === k
  const { groups, gone } = buildPalette(q, { ...data, messages: pages?.flatMap((p) => p.hits) ?? [], messageState, messagePage, guests: settled ? guests.data?.items ?? [] : [], recentGuests: recentGuests.data?.items ?? [], ready }, recent)
  const goneKey = JSON.stringify(gone)
  // biome-ignore lint/correctness/useExhaustiveDependencies: theo chuỗi các mục đã mất, không theo tham chiếu mảng mới mỗi lần vẽ
  useEffect(() => { dropRecent(gone) }, [goneKey])

  // Nhóm Khách khi đang chờ hay lỗi: thay bằng một dòng chữ ở vị trí thứ 2 (sau Bot và nhóm).
  const guestNote = data.inbox && k.length >= 2 && k.length <= 100
    ? (!settled || guests.isLoading ? 'Đang tìm khách…' : guests.isError ? 'Không tìm được khách. Thử lại sau.' : null)
    : null
  const msgNote = k.length >= 2 && k.length <= 100
    ? (!msgSettled || messages.isLoading ? 'Đang tìm tin nhắn…' : messages.isError && !messages.data ? 'Không tìm được tin nhắn. Thử lại sau.' : null)
    : null
  const shown = guestNote ? groups.filter((g) => g.key !== 'guests') : groups
  const flat = shown.flatMap((g) => g.items)
  // Lựa chọn nhớ theo `key` chứ không theo số thứ tự: dòng hiện thêm hay mất đi không làm Enter chạy nhầm mục. null = dòng đầu.
  const [sel, setSel] = useState<string | null>(null)
  const find = (key: string | null | undefined) => flat.find((i) => i.key === key)
  // Nút "Tìm tiếp" biến mất vì trang cuối có kết quả: chọn kết quả mới đầu tiên, đúng chỗ nút vừa đứng.
  const cur = find(sel) ?? (sel === 'msg:more' && lastPage?.hits[0] ? find(`msg:${lastPage.hits[0].messageId}`) : undefined) ?? flat[0]
  const at = cur ? flat.indexOf(cur) : -1
  const activeId = cur ? optId(cur.key) : undefined
  // biome-ignore lint/correctness/useExhaustiveDependencies: `at` để cuộn theo khi dòng đang chọn bị đẩy xuống
  useEffect(() => { if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: 'nearest' }) }, [activeId, at])

  const pick = (item: PaletteItem) => {
    if (item.disabled) return
    const a = item.action
    if ('more' in a) { void messages.fetchNextPage(); return }
    closePalette()
    if ('go' in a) openPath(a.go)
    else if ('settings' in a) openSettings(a.settings)
    else onCommand(a.cmd)
  }
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    const n = flat.length
    const go = (i: number) => setSel(flat[i]?.key ?? null)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (n) go((at + (e.key === 'ArrowDown' ? 1 : n - 1)) % n) }
    else if (e.key === 'Home') { e.preventDefault(); go(0) }
    else if (e.key === 'End') { e.preventDefault(); go(n - 1) }
    // Giữ Enter không chạy lặp (mở nhầm mục vừa hiện ra dưới dòng đang chọn).
    else if (e.key === 'Enter') { e.preventDefault(); if (cur && !e.repeat) pick(cur) }
    // Esc do bảng tự xử lý (còn chữ thì xoá chữ), không để useDialogTrap đóng.
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (q) { setQ(''); setSel(null) } else closePalette() }
  }

  const note = (title: string, text: string) => (
    // biome-ignore lint/a11y/useSemanticElements: nhóm trong listbox theo mẫu combobox ARIA
    <li key={`${title}-note`} role="group" aria-label={title}><div className="cmdk-gh" aria-hidden="true">{title}</div><div className="cmdk-note">{text}</div></li>
  )
  const rows = shown.map((g) => ({ key: g.key, node: (
    // biome-ignore lint/a11y/useSemanticElements: nhóm trong listbox theo mẫu combobox ARIA
    <li key={g.key} role="group" aria-label={g.title}>
      <div className="cmdk-gh" aria-hidden="true">{g.title}</div>
      <ul role="none">
        {g.items.map((it) => {
          return (
            // biome-ignore lint/a11y: mẫu combobox ARIA: phím và focus ở ô nhập (aria-activedescendant), dòng option không nhận focus
            <li key={it.key} id={optId(it.key)} role="option" aria-selected={it === cur} className={it.snippet ? 'cmdk-op cmdk-msg' : 'cmdk-op'} aria-disabled={it.disabled}
              onMouseMove={() => { if (it.key !== sel) setSel(it.key) }} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(it)}>
              <Lead lead={it.lead} />
              {it.snippet ? (
                <span className="cmdk-mt">
                  <span className="cmdk-mh"><b className="cmdk-nm">{it.name}</b>{it.sub && <span className="cmdk-sub">{it.sub}</span>}</span>
                  <span className="cmdk-sn">{highlight(it.snippet.text, it.snippet.q).map((p, n) => (p.hit ? <mark key={`${n}-${p.text}`}>{p.text}</mark> : p.text))}</span>
                </span>
              ) : (
                <>
                  <span className="cmdk-nm">{it.name}</span>
                  {it.sub && <span className="cmdk-sub">{it.sub}</span>}
                  {it.kind && <span className="cmdk-kd">{it.kind}</span>}
                </>
              )}
            </li>
          )
        })}
      </ul>
      {g.foot?.map((t) => <div key={t} className="cmdk-gf">{t}</div>)}
    </li>
  ) }))
  // Dòng chờ/lỗi của Tin nhắn và Khách chiếm đúng chỗ nhóm của chúng (sau Bot và nhóm).
  const RANK: Record<string, number> = { recent: 0, bots: 1, messages: 2, guests: 3 }
  const notes = [
    ...(msgNote && !shown.some((g) => g.key === 'messages') ? [{ key: 'messages', node: note('Tin nhắn', msgNote) }] : []),
    ...(guestNote ? [{ key: 'guests', node: note('Khách', guestNote) }] : []),
  ]
  const items = [...rows, ...notes].map((e, n) => ({ ...e, n })).sort((a, b) => (RANK[a.key] ?? 4) - (RANK[b.key] ?? 4) || a.n - b.n).map((e) => e.node)

  return (
    <div className="cmdk-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) closePalette() }}>
      <div ref={box} className="cmdk" role="dialog" aria-modal="true" aria-label="Tìm nhanh">
        <div className="cmdk-top">
          {phone && <button type="button" className="icon-btn cmdk-back" aria-label="Quay lại" onClick={closePalette}><Icon name="back" /></button>}
          <div className="cmdk-field">
            <Icon name="search" />
            <input ref={inputRef} type="text" role="combobox" aria-label="Tìm nhanh" aria-expanded="true" aria-controls={listId} aria-activedescendant={activeId}
              aria-autocomplete="list" autoComplete="off" spellCheck={false} placeholder="Tìm bot, khách, lịch việc, cài đặt…" value={q}
              onChange={(e) => { setQ(e.target.value); setSel(null) }} onKeyDown={onKey} />
          </div>
        </div>
        {/* biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: listbox của combobox, chọn bằng ô nhập */}
        <ul id={listId} role="listbox" aria-label="Tìm nhanh" className="cmdk-list" hidden={!items.length}>{items}</ul>
        {!items.length && <div className="cmdk-none">Không thấy gì khớp</div>}
        {/* Luôn có mặt để trình đọc màn hình nghe được khi chữ đổi. */}
        <div role="status" className="visually-hidden">{messageStatus({ messageState, messagePage })}</div>
        <div className="cmdk-foot" aria-hidden="true"><span><kbd>↑</kbd><kbd>↓</kbd>chọn</span><span><kbd>Enter</kbd>mở</span><span><kbd>Esc</kbd>đóng</span></div>
      </div>
    </div>
  )
}
