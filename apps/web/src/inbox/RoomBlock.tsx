import { useState } from 'react'
import type { InboxThreadDetailT, RoomPatchT } from '@aris/contracts'
import { Mascot } from '../components/Mascot.tsx'
import { useRpc } from '../lib/rpc.ts'
import { usePopover } from '../lib/usePopover.ts'
import { useInboxAction } from './Conversation.tsx'
import { RoomFields } from './RoomFields.tsx'

/**
 * Khối "Phòng" ở ngăn phải (bản vẽ e3-phong-*, dt-e3-phong-*): dưới nút Tiếp quản, có đường kẻ và tiêu đề riêng. Dòng bot: Mai ghi "Bot chính";
 * bấm dòng bot khác mở menu nhỏ "Đặt làm bot chính" (quyết định của người điều phối).
 */
export function RoomBlock({ t }: { t: InboxThreadDetailT }) {
  const rpc = useRpc()
  const act = useInboxAction(t.id)
  const pop = usePopover()
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const room = t.room!
  const patch = (p: RoomPatchT) => act.mutate(() => rpc.channels.roomUpdate({ roomId: room.id, patch: p }))
  return (
    <section className="ib-room" aria-labelledby={`ib-room-${room.id}`}>
      <h3 id={`ib-room-${room.id}`}>Phòng</h3>
      <div className="ib-room-bots" ref={pop.ref}>
        {room.bots.map((b) => (
          <div key={b.channelId} className="ib-room-bot">
            <button type="button" className="ib-room-botbtn" aria-haspopup={b.primary ? undefined : 'menu'} aria-expanded={b.primary ? undefined : pop.open && menuFor === b.channelId}
              disabled={!room.canEdit || b.primary || act.isPending} onClick={() => { const open = !(pop.open && menuFor === b.channelId); setMenuFor(b.channelId); pop.setOpen(open) }}>
              {b.bot && <Mascot id={b.bot.mascot} size={18} />}
              <span className="n">{b.bot?.name ?? b.channelName}</span>
              {b.primary && <span className="v">Bot chính</span>}
            </button>
            {pop.open && menuFor === b.channelId && (
              <div className="menu ib-room-menu" role="menu" aria-label={b.bot?.name ?? b.channelName}>
                <button type="button" role="menuitem" onClick={() => { pop.setOpen(false); patch({ primaryChannelId: b.channelId }) }}>Đặt làm bot chính</button>
              </div>
            )}
          </div>
        ))}
      </div>
      <RoomFields room={room} busy={act.isPending} onPatch={patch} onUnmark={(contactId) => act.mutate(() => rpc.channels.markAutomated({ threadId: t.id, contactId, automated: false }))} />
      {act.error && <p className="form-error small" role="alert">{(act.error as Error).message}</p>}
    </section>
  )
}
