import '../styles/channels.css'
import { type KeyboardEvent, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { isOAuthKind, OAUTH_KIND_PROVIDER, type ChannelRowT } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { useRpc } from '../lib/rpc.ts'
import { menuArrowKeys } from '../lib/menuKeys.ts'
import { usePopover } from '../lib/usePopover.ts'
import { RoomOwnerInvites } from './channels/RoomOwnerInvites.tsx'
import { ChannelDetail } from './channels/ChannelDetail.tsx'
import { ChannelLogo } from '../components/ChannelLogo.tsx'
import { CHANNEL_KIND_LABEL, CHANNEL_STATUS_LABEL, isAppKind, kindLine, needsRescan, statusTone } from './channels/labels.ts'
import { ConnectOAuth } from './channels/ConnectOAuth.tsx'
import { ConnectApp } from './channels/ConnectApp.tsx'
import { ConnectTelegram } from './channels/ConnectTelegram.tsx'
import { ConnectZalo } from './channels/ConnectZalo.tsx'
import { ConnectEmail } from './channels/ConnectEmail.tsx'
import { ConnectWidget } from './channels/ConnectWidget.tsx'
import '../styles/care.css'

function RowMenu({ c, onOpen, onRemove }: { c: ChannelRowT; onOpen(): void; onRemove(): void }) {
  const pop = usePopover()
  return (
    <div className="fallback-wrap" ref={pop.ref} onClick={(e) => e.stopPropagation()}>
      <button type="button" className="icon-btn" aria-label={`Thao tác với ${c.name}`} aria-haspopup="menu" aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}><Icon name="more" /></button>
      {pop.open && (
        <div className="menu" role="menu">
          <button type="button" role="menuitem" onClick={() => { pop.setOpen(false); onOpen() }}><span>Cài đặt kênh</span></button>
          {c.role === 'owner' && <button type="button" role="menuitem" className="menu-none" onClick={() => { pop.setOpen(false); onRemove() }}><span>Xoá kênh</span></button>}
        </div>
      )}
    </div>
  )
}

/** Nút "Nối kênh" mở menu nhỏ ngay dưới nút (bản vẽ zalo-chon-kenh-*), khuôn `.menu` của app. */
type Kind = keyof typeof CHANNEL_KIND_LABEL
const MENU_KINDS: Kind[] = ['telegram', 'zalo_personal', 'zalo_bot', 'slack', 'lark', 'messenger', 'instagram', 'zalo_oa', 'web_widget', 'email']
function AddMenu({ onPick }: { onPick(k: Kind): void }) {
  const rpc = useRpc()
  const prov = useQuery({ queryKey: ['channel-providers'], queryFn: () => rpc.channels.providers(), staleTime: 60_000 })
  // Messenger/Instagram/Zalo OA cần app của aris đã cấu hình ở máy chủ; chưa thì mục xám, bấm không mở gì.
  const ready = (k: Kind) => !isOAuthKind(k) || !!prov.data?.[OAUTH_KIND_PROVIDER[k]]
  const pop = usePopover()
  const btn = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  // Mở thì focus mục đầu; đóng (chọn hoặc Esc) thì trả focus về nút, hộp nối mở ra sau sẽ trả focus về đây khi đóng.
  const close = () => { pop.setOpen(false); btn.current?.focus() }
  const pick = (k: Kind) => { close(); onPick(k) }
  const toggle = () => { pop.setOpen(!pop.open); if (!pop.open) setTimeout(() => menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus(), 0) }
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); close() } else menuArrowKeys(e, menu.current) }
  return (
    <div className="fallback-wrap ch-add" ref={pop.ref}>
      <button ref={btn} type="button" className="btn-primary" aria-haspopup="menu" aria-expanded={pop.open} onClick={toggle}><Icon name="plus" />Nối kênh</button>
      {pop.open && (
        <div className="menu" role="menu" ref={menu} onKeyDown={onKey}>
          {MENU_KINDS.map((k) => (
            <button key={k} type="button" role="menuitem" aria-disabled={!ready(k)} className={ready(k) ? undefined : 'ch-menu-off'} onClick={() => { if (ready(k)) pick(k) }}>
              <ChannelLogo kind={k} size={20} /><span>{CHANNEL_KIND_LABEL[k]}</span>{!ready(k) && <small className="ch-menu-note">Chưa cấu hình</small>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function Row({ c, onOpen, onRemove, onRescan }: { c: ChannelRowT; onOpen(): void; onRemove(): void; onRescan(): void }) {
  return (
    <div className="voice-key ch-row" role="button" tabIndex={0} onClick={onOpen} onKeyDown={(e) => { if (e.target === e.currentTarget && e.key === 'Enter') onOpen() }}>
      <ChannelLogo kind={c.kind} />
      <div className="who"><b>{c.name}</b><small>{kindLine(c)}</small></div>
      {c.defaultBot && <Mascot id={c.defaultBot.mascot} size={20} label={c.defaultBot.name} />}
      <span className={`voice-status ${statusTone(c.status)}`}>{CHANNEL_STATUS_LABEL[c.status]}</span>
      {c.role === 'owner' && needsRescan(c) && (
        <button type="button" className="kn-btn ch-rescan" onClick={(e) => { e.stopPropagation(); onRescan() }}>Quét lại</button>
      )}
      <RowMenu c={c} onOpen={onOpen} onRemove={onRemove} />
    </div>
  )
}

/** Cài đặt → Kênh (GĐ 6D, bản vẽ kenh-*): kênh mình nối, nút Nối kênh, khối kênh mình trực. */
export function Channels() {
  const rpc = useRpc()
  const q = useQuery({ queryKey: ['channels'], queryFn: () => rpc.channels.list() })
  // Dùng chung khoá với khung (useInboxSummary): công ty tắt Chăm sóc khách thì thay danh sách bằng trạng thái rỗng.
  const summary = useQuery({ queryKey: ['inbox-summary'], queryFn: () => rpc.channels.summary(), refetchInterval: 15_000 })
  const [open, setOpen] = useState<string | null>(null)
  const [adding, setAdding] = useState<Kind | null>(null)
  const [rescan, setRescan] = useState<string | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  if (open) return <ChannelDetail channelId={open} confirmRemove={removing === open} onBack={() => { setOpen(null); setRemoving(null); void q.refetch() }} />
  const v = q.data
  if (summary.data?.off) {
    return (
      <section className="voice-page ch-page">
        <h2>Kênh</h2>
        <div className="care-off">
          <span className="care-off-ico" aria-hidden="true"><Icon name="inbox" /></span>
          <h3>Chăm sóc khách đang tắt</h3>
          <p>Quản trị công ty bật lại ở Quản trị → Module. Các kênh và hội thoại vẫn được giữ.</p>
        </div>
      </section>
    )
  }
  return (
    <section className="voice-page ch-page">
      <h2>Kênh</h2>
      {/* Người chỉ được chọn làm chủ phòng (chưa nối, chưa trực kênh) không mở được trang kênh: khối nhận hiện ở đây. */}
      <RoomOwnerInvites hideIds={v ? [...v.mine, ...v.staffed].map((c) => c.id) : []} />
      <div className="block voice-keys">
        {v?.mine.map((c) => <Row key={c.id} c={c} onOpen={() => setOpen(c.id)} onRemove={() => { setOpen(c.id); setRemoving(c.id) }} onRescan={() => setRescan(c.id)} />)}
        {q.isPending && <p className="group-empty">Đang tải…</p>}
        {v && !v.mine.length && <p className="group-empty">Chưa nối kênh nào.</p>}
        <div className="voice-add-row"><AddMenu onPick={setAdding} /></div>
      </div>
      {!!v?.staffed.length && (
        <>
          <h3 className="ch-sub">Kênh bạn trực</h3>
          <div className="block voice-keys">{v.staffed.map((c) => <Row key={c.id} c={c} onOpen={() => setOpen(c.id)} onRemove={() => {}} onRescan={() => {}} />)}</div>
        </>
      )}
      {adding === 'telegram' && <ConnectTelegram onClose={() => setAdding(null)} onDone={(id) => { setAdding(null); void q.refetch(); setOpen(id) }} />}
      {adding === 'zalo_personal' && <ConnectZalo onClose={() => setAdding(null)} onDone={(id) => { setAdding(null); void q.refetch(); setOpen(id) }} />}
      {adding === 'web_widget' && <ConnectWidget onClose={() => setAdding(null)} onDone={(id) => { setAdding(null); void q.refetch(); setOpen(id) }} />}
      {adding === 'email' && <ConnectEmail onClose={() => setAdding(null)} onDone={(id) => { setAdding(null); void q.refetch(); setOpen(id) }} />}
      {adding && isAppKind(adding) && <ConnectApp kind={adding} onClose={() => setAdding(null)} onDone={(id) => { setAdding(null); void q.refetch(); setOpen(id) }} />}
      {adding && isOAuthKind(adding) && <ConnectOAuth kind={adding} onClose={() => { setAdding(null); void q.refetch() }} onDone={(id) => { setAdding(null); void q.refetch(); setOpen(id) }} />}
      {rescan && <ConnectZalo rescanId={rescan} onClose={() => setRescan(null)} onDone={() => { setRescan(null); void q.refetch() }} />}
    </section>
  )
}
