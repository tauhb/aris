import { useMutation } from '@tanstack/react-query'
import type { ChannelDetailT } from '@aris/contracts'
import { Avatar } from '../../components/Avatar.tsx'
import { Icon } from '../../components/Icon.tsx'
import { useRpc } from '../../lib/rpc.ts'

/** Chế độ Thành viên (bản vẽ e1-chi-tiet-thanh-vien): tài khoản Slack/Lark đã gắn với người trong công ty; người nối gỡ được. */
export function MemberLinks({ d, onChanged }: { d: ChannelDetailT; onChanged(): void }) {
  const rpc = useRpc()
  const unlink = useMutation({ mutationFn: (externalUserId: string) => rpc.channels.unlinkMember({ channelId: d.id, externalUserId }), onSuccess: onChanged })
  return (
    <>
      <h3 className="ch-sub">Đã gắn</h3>
      <div className="block ch-block">
        {!d.links.length && <p className="group-empty">Chưa có ai nhắn bot.</p>}
        {d.links.map((l) => (
          <div key={l.externalUserId} className="ch-line ch-link-row">
            <Avatar id={l.userId} name={l.name} />
            <span className="who"><b>{l.name}</b><small>{l.email || 'Nối bằng mã'}</small></span>
            {d.canEdit && <button type="button" className="icon-btn" aria-label={`Gỡ ${l.name}`} disabled={unlink.isPending} onClick={() => unlink.mutate(l.externalUserId)}><Icon name="x" /></button>}
          </div>
        ))}
      </div>
    </>
  )
}
