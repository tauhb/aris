import { useEffect, useRef, useState } from 'react'
import { Avatar, initial } from '../components/Avatar.tsx'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { fmtDay, fmtDayTime } from '../lib/time.ts'
import { ChannelLogo } from '../components/ChannelLogo.tsx'
import { useInboxAction, useThread } from './Conversation.tsx'
import { ROOM_TEXT } from './labels.ts'
import { RoomBlock } from './RoomBlock.tsx'

/**
 * Cột phải (1440) / ngăn kéo (390): khách, bot, phụ trách, các nút theo trạng thái (bản vẽ hop-thu-*, hop-thu-nhap-*, ai-dang-nhan-*).
 * Nhóm chờ duyệt chỉ có Duyệt/Từ chối; người lạ ở chat riêng có Cho bot trả lời; "Trả cho bot" chỉ khi đang do người tiếp quản.
 * Gán bot (Cho bot trả lời, đổi bot, Duyệt) chỉ chủ bot hoặc quản trị làm được: API từ chối thì hiện câu lỗi của API.
 */
export function ThreadSide({ threadId, drawer, onCloseDrawer }: { threadId: string; drawer: boolean; onCloseDrawer(): void }) {
  const rpc = useRpc()
  const q = useThread(threadId)
  const act = useInboxAction(threadId)
  const [pick, setPick] = useState('')
  // biome-ignore lint/correctness/useExhaustiveDependencies: đổi hội thoại thì bỏ bot đang chọn và lỗi cũ
  useEffect(() => { setPick(''); act.reset() }, [threadId])
  const x = useRef<HTMLButtonElement>(null)
  const close = useRef(onCloseDrawer)
  close.current = onCloseDrawer
  // Ngăn nổi (< 900, trên khung chat): mở thì focus nút ×, Escape đóng, đóng thì trả focus về chỗ cũ. Màn rộng là cột thường, không giữ focus.
  useEffect(() => {
    if (!drawer || !window.matchMedia?.('(max-width: 1279px)').matches) return
    const back = document.activeElement as HTMLElement | null
    x.current?.focus()
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close.current() }
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('keydown', key); if (back?.isConnected) back.focus() }
  }, [drawer])
  const t = q.data
  if (!t) return <aside id="ib-side" className={`ib-side${drawer ? ' open' : ''}`} aria-label="Thông tin hội thoại" />
  const pending = t.state === 'pending_group'
  // "Cho bot trả lời" chỉ cho người lạ ở chat riêng.
  const stranger = t.kind === 'direct' && t.stranger && !pending
  const choosing = stranger || pending
  // Hội thoại chưa có bot (ngoài lúc chọn bot cho người lạ, nhóm): ô Bot để trống "—", không giả là bot đầu danh sách.
  const noBot = !choosing && !t.bot
  const botId = noBot ? '' : (choosing ? pick : '') || t.bot?.id || t.bots[0]?.id || ''
  const cur = t.bots.find((b) => b.id === botId)
  const hasDraft = t.messages.some((m) => m.draft)
  const go = (f: () => Promise<unknown>) => act.mutate(f)
  const botSelect = (
    <span className="ib-bot-pick">
      {cur && <Mascot id={cur.mascot} size={18} />}
      <select aria-label="Bot" value={botId} disabled={act.isPending || !t.bots.length}
        onChange={(e) => { const v = e.target.value; if (!v) return; if (choosing) setPick(v); else go(() => rpc.channels.setBot({ threadId, botId: v })) }}>
        {noBot && <option value="">—</option>}
        {t.bots.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
      </select>
      <Icon name="down" />
    </span>
  )
  // Có nháp chờ duyệt (bản vẽ màn 5) hay đã có nút chính khác: Tiếp quản thành nút phụ.
  const take = (minor: boolean) => <button type="button" className={`${minor ? 'ghost' : 'btn-primary'} wide`} disabled={act.isPending} onClick={() => go(() => rpc.channels.takeover({ threadId }))}>Tiếp quản</button>
  const assignee = t.staff.find((u) => u.id === t.assignee?.id) ?? t.assignee
  return (
    <aside id="ib-side" className={`ib-side${drawer ? ' open' : ''}`} aria-label="Thông tin hội thoại">
      <button ref={x} type="button" className="icon-btn ib-side-x" aria-label="Đóng" onClick={onCloseDrawer}><Icon name="x" /></button>
      <div className="ib-who">
        <span className="ib-ava big" aria-hidden="true">{initial(t.title)}</span>
        <div><b>{t.title}</b><small><ChannelLogo kind={t.channelKind} size={16} />{t.channelName}</small></div>
      </div>
      {!choosing && <div className="ib-line"><span className="l">Bot</span>{botSelect}</div>}
      <div className="ib-line"><span className="l">Phụ trách</span>
        <span className="ib-assign">
          {assignee && <Avatar id={assignee.id} name={assignee.name} />}
          <select aria-label="Phụ trách" value={t.assignee?.id ?? ''} disabled={act.isPending} onChange={(e) => go(() => rpc.channels.assign({ threadId, userId: e.target.value || null }))}>
            <option value="">Chưa giao</option>
            {t.staff.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
          <Icon name="down" />
        </span>
      </div>
      {t.channelKind === 'web_widget' && t.contact && (<>
        {([['Tên', t.contactInfo?.name], ['Điện thoại', t.contactInfo?.phone], ['Email', t.contactInfo?.email]] as const).map(([l, v]) => <div key={l} className="ib-line"><span className="l">{l}</span><span className="v">{v || '—'}</span></div>)}
        <div className="ib-line"><span className="l">Đang xem</span><span className="v ib-page">{t.lastPage || '—'}</span></div>
        <div className="ib-line"><span className="l">Kênh</span><span className="v">{t.channelName}</span></div>
        <div className="ib-line"><span className="l">Lần đầu</span><span className="v">{fmtDayTime(new Date(t.contact.firstSeenAt))}</span></div>
        <p className="ib-side-note">Chỉ người trực của kênh thấy. Trang đang xem chỉ có địa chỉ, không có tham số.</p>
      </>)}
      {t.channelKind !== 'web_widget' && t.contact && <div className="ib-line"><span className="l">Lần đầu nhắn</span><span className="v">{fmtDay(new Date(t.contact.firstSeenAt))}</span></div>}
      <div className="ib-acts">
        {stranger ? (<>
          {botSelect}
          <button type="button" className="btn-primary wide" disabled={act.isPending || !botId} onClick={() => go(() => rpc.channels.allowStranger({ threadId, botId }))}>Cho bot trả lời</button>
          <button type="button" className="ghost wide danger" disabled={act.isPending} onClick={() => go(() => rpc.channels.block({ threadId }))}>Chặn</button>
        </>) : pending ? (<>
          {t.joinRoom && <p className="ib-join">{ROOM_TEXT.joinRoom(t.joinRoom.title)}</p>}
          {botSelect}
          <button type="button" className="btn-primary wide" disabled={act.isPending || !botId} onClick={() => go(() => rpc.channels.approveGroup({ threadId, botId }))}>Duyệt</button>
          <button type="button" className="ghost wide danger" disabled={act.isPending} onClick={() => act.mutate(() => rpc.channels.rejectGroup({ threadId }), { onSuccess: () => navigate('/app/inbox') })}>Từ chối</button>
        </>) : (<>
          {t.state === 'human'
            ? <button type="button" className="btn-primary wide" disabled={act.isPending} onClick={() => go(() => rpc.channels.release({ threadId }))}>Trả cho bot</button>
            : t.state === 'limited' && !t.overrideToday
              ? <><button type="button" className="btn-primary wide" disabled={act.isPending} onClick={() => go(() => rpc.channels.overrideToday({ threadId }))}>Cho tiếp hôm nay</button>{take(true)}</>
              : take(hasDraft)}
          {t.kind === 'direct' && <button type="button" className="ghost wide danger" disabled={act.isPending} onClick={() => go(() => rpc.channels.block({ threadId }))}>Chặn</button>}
        </>)}
        {act.error && <p className="form-error small" role="alert">{(act.error as Error).message}</p>}
      </div>
      {t.room && !pending && <RoomBlock t={t} />}
    </aside>
  )
}
