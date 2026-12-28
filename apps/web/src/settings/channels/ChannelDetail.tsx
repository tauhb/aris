import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isMemberKind, isOAuthKind, RATING_EMOJI, REPLY_WINDOW, type ChannelDetailT } from '@aris/contracts'
import { Avatar } from '../../components/Avatar.tsx'
import { Icon } from '../../components/Icon.tsx'
import { Mascot } from '../../components/Mascot.tsx'
import { useRpc } from '../../lib/rpc.ts'
import { apiErrText } from '../ApiKeyDialog.tsx'
import { BlockedDialog } from './BlockedDialog.tsx'
import { ChannelLogo } from '../../components/ChannelLogo.tsx'
import { CHANNEL_STATUS_LABEL, isAppKind, needsRescan, statusTone } from './labels.ts'
import { ConnectOAuth } from './ConnectOAuth.tsx'
import { ConnectEmail } from './ConnectEmail.tsx'
import { MailAliasesDialog } from './MailAliasesDialog.tsx'
import { MailSignatureDialog } from './MailSignatureDialog.tsx'
import { ConnectApp } from './ConnectApp.tsx'
import { MemberGroups } from './MemberGroups.tsx'
import { RoomOwnerInvites } from './RoomOwnerInvites.tsx'
import { MemberLinks } from './MemberLinks.tsx'
import { ConnectTelegram } from './ConnectTelegram.tsx'
import { ConnectZalo } from './ConnectZalo.tsx'
import { CareSettings } from './CareSettings.tsx'
import { LimitsDialog } from './LimitsDialog.tsx'
import { PhrasesDialog } from './PhrasesDialog.tsx'
import { StaffPicker } from './StaffPicker.tsx'
import { WidgetBlocks } from './WidgetBlocks.tsx'

type Patch = Parameters<ReturnType<typeof useRpc>['channels']['update']>[0]['patch']
const SWITCHES: Array<[keyof Pick<ChannelDetailT, 'autoReplyStrangers' | 'docsOnly' | 'approveBeforeSend'>, string]> = [
  ['autoReplyStrangers', 'Tự trả lời người lạ'], ['docsOnly', 'Chỉ theo tài liệu'], ['approveBeforeSend', 'Duyệt trước khi gửi'],
]

/** Chi tiết kênh (bản vẽ chi-tiet-kenh-*). Chỉ người nối sửa; người trực xem. */
export function ChannelDetail({ channelId, onBack, confirmRemove = false }: { channelId: string; onBack(): void; confirmRemove?: boolean }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const key = ['channel', channelId]
  const q = useQuery({ queryKey: key, queryFn: () => rpc.channels.get({ channelId }) })
  const [err, setErr] = useState<string | null>(null)
  const [dlg, setDlg] = useState<null | 'limits' | 'phrases' | 'blocked' | 'staff' | 'reconnect' | 'remove' | 'member' | 'signature' | 'aliases'>(confirmRemove ? 'remove' : null)
  // Lỗi của API (vd. đổi bot mặc định khi không phải chủ bot) hiện nguyên câu tiếng Việt; select tự về giá trị server vì dữ liệu không đổi.
  const update = useMutation({ mutationFn: (patch: Patch) => rpc.channels.update({ channelId, patch }), onSuccess: (d) => { qc.setQueryData(key, d); setErr(null) }, onError: (e) => setErr(apiErrText(e)) })
  const removeStaff = useMutation({ mutationFn: (userId: string) => rpc.channels.removeStaff({ channelId, userId }), onSuccess: () => { setErr(null); void q.refetch() }, onError: (e) => setErr(apiErrText(e)) })
  const remove = useMutation({ mutationFn: () => rpc.channels.remove({ channelId }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['channels'] }); onBack() }, onError: (e) => { setDlg(null); setErr(apiErrText(e)) } })
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get(), staleTime: 60_000 })
  const d = q.data
  if (!d) return <section className="voice-page ch-page" aria-busy="true">{q.isPending && <p className="kn-empty">Đang tải…</p>}</section>
  const edit = d.canEdit
  const companyAdmin = !!me.data && me.data.role !== 'member'
  const member = d.audience === 'member'
  const appKind = isAppKind(d.kind)
  const hasAudience = isMemberKind(d.kind)
  /** Nhãn loại kênh cạnh tên: chỉ khi logo không đủ phân biệt (Zalo OA dùng ô "Z" như Zalo cá nhân). */
  const kindLabel = d.kind === 'zalo_oa' ? 'Zalo OA' : d.kind === 'email' ? 'Email' : null
  const mail = d.kind === 'email' ? d.mail ?? null : null
  return (
    <section className="voice-page ch-page">
      <div className="ch-head">
        <button type="button" className="icon-btn" aria-label="Quay lại" onClick={onBack}><Icon name="back" /></button>
        <ChannelLogo kind={d.kind} />
        {/* Điện thoại: kênh có nhãn loại thì hai dòng (tên đủ; dòng dưới "Zalo OA · Đã nối" nhỏ, xám). Màn rộng: một dòng. */}
        <div className={`ch-title${kindLabel ? ' has-kind' : ''}`}>
          <h2>{d.name}</h2>
          <div className="ch-meta">
            {kindLabel && <span className="ch-kind">{kindLabel}</span>}
            {!mail && <span className={`voice-status ${statusTone(d.status)}`}>{CHANNEL_STATUS_LABEL[d.status]}</span>}
          </div>
        </div>
        {(d.kind === 'zalo_personal' ? needsRescan(d) : d.status !== 'connected') && d.kind !== 'zalo_oa' && d.kind !== 'web_widget' && !mail && edit && <button type="button" className="kn-btn" onClick={() => setDlg('reconnect')}>{d.kind === 'zalo_personal' ? 'Quét lại' : 'Nối lại'}</button>}
      </div>
      {mail && (
        // NC4 Email (bản vẽ E4, E10): ba dòng đầu trang. Chấm trạng thái ở dòng Hộp thư; mất quyền đăng nhập (auth) dùng màu cảnh báo.
        <div className="block ch-block em-detail">
          <div className="ch-line"><span className="l"><b>Hộp thư</b><small>{mail.address} · {mail.imapHost}</small></span>
            <span className={`voice-status ${d.statusDetail === 'auth' && d.status !== 'connected' ? 'warn' : statusTone(d.status)}`}>{CHANNEL_STATUS_LABEL[d.status]}</span>
            {edit && <button type="button" className="kn-btn" onClick={() => setDlg('reconnect')}>Nối lại</button>}
          </div>
          {mail.sentFolder === null && <div className="ch-line em-warn"><Icon name="warn" /><span className="l">Không tìm thấy thư mục Đã gửi: bot không biết khi nhân viên trả lời từ hộp thư</span></div>}
          <button type="button" className="ch-line ch-link" disabled={!edit} onClick={() => setDlg('signature')}>
            <span className="l"><b>Chữ ký</b><small>{mail.signature ? mail.signature.split('\n')[0] : 'Chưa đặt'}</small></span>{edit && <Icon name="chevron" />}
          </button>
          <button type="button" className="ch-line ch-link" disabled={!edit} onClick={() => setDlg('aliases')}>
            <span className="l"><b>Địa chỉ khác của hộp này</b><small>Thư gửi tới các địa chỉ này cũng tính là gửi tới hộp</small></span><span className="v">{mail.aliases.length}</span>{edit && <Icon name="chevron" />}
          </button>
        </div>
      )}
      {d.kind === 'zalo_oa' && d.refreshExpiresAt && (() => {
        const left = new Date(d.refreshExpiresAt).getTime() - Date.now()
        const days = Math.max(0, Math.ceil(left / 86_400_000))
        return (
          <div className="block ch-block">
            <div className="ch-line ch-token">
              {left <= REPLY_WINDOW.zaloRefreshNoticeMs && <Icon name="warn" />}
              <span className="l">Mã Zalo hết hạn sau {days} ngày</span>
              {edit && <button type="button" className="kn-btn" onClick={() => setDlg('reconnect')}>Nối lại</button>}
            </div>
          </div>
        )
      })()}
      {d.kind === 'slack' && d.ratingsReady === false && (
        <div className="block ch-block">
          <div className="ch-line ch-token">
            <Icon name="warn" />
            <span className="l">Thiếu quyền reactions:read</span>
            {edit && <button type="button" className="kn-btn" onClick={() => setDlg('reconnect')}>Cài lại app</button>}
          </div>
          <p className="kn-note">Kênh vẫn trả lời bình thường. Cài lại app Slack để thả 👍/👎 lên tin bot được tính là đánh giá.</p>
          <p className="kn-note">Cảm xúc được tính: {RATING_EMOJI.up.join(' ')} là hài lòng · {RATING_EMOJI.down.join(' ')} là chê. Emoji khác bỏ qua.</p>
        </div>
      )}
      {d.kind === 'slack' && d.ratingsReady === null && edit && (
        <div className="block ch-block">
          <div className="ch-line ch-token">
            <span className="l">Chưa kiểm được quyền nhận cảm xúc. Nếu cảm xúc 👍/👎 không được tính, hãy Cài lại app.</span>
            <button type="button" className="kn-btn" onClick={() => setDlg('reconnect')}>Cài lại app</button>
          </div>
        </div>
      )}
      {d.kind === 'web_widget' && <WidgetBlocks key={d.id} channel={d} />}
      <div className="block ch-block">
        <div className="ch-line"><span className="l" id="ch-bot">Bot mặc định</span>
          <span className="ch-bot-select">
            {d.defaultBot && <Mascot id={d.defaultBot.mascot} size={20} />}
            <select aria-labelledby="ch-bot" value={d.defaultBot?.id ?? ''} disabled={!edit || update.isPending} onChange={(e) => update.mutate({ defaultBotId: e.target.value || null })}>
              {!d.defaultBot && <option value="">—</option>}
              {d.bots.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </span>
        </div>
        {hasAudience && (
          <div className="ch-line"><span className="l" id="ch-aud">Người nhắn là</span>
            <fieldset className="seg" aria-labelledby="ch-aud">
              {([['guest', 'Khách'], ['member', 'Thành viên công ty']] as const).map(([a, label]) => {
                // Chỉ quản trị công ty bật được chế độ Thành viên; đổi về Khách ai nối cũng được.
                const locked = a === 'member' && !companyAdmin
                return <button key={a} type="button" aria-pressed={d.audience === a} disabled={!edit || update.isPending || locked} title={locked && edit ? 'Chỉ quản trị công ty bật được' : undefined} onClick={() => { if (d.audience === a) return; if (a === 'member') setDlg('member'); else update.mutate({ audience: a }) }}>{label}</button>
              })}
            </fieldset>
          </div>
        )}
      </div>
      {member && <RoomOwnerInvites channelId={d.id} />}
      {member && <MemberGroups d={d} />}
      {member && <MemberLinks d={d} onChanged={() => void q.refetch()} />}
      {!member && <div className="block ch-block">
        {SWITCHES.map(([k, label]) => (
          <div key={k} className="switch-row ch-line">
            <span className="t" id={`ch-${k}`}>{label}</span>
            <input type="checkbox" className="switch" role="switch" aria-labelledby={`ch-${k}`} checked={d[k]} aria-checked={d[k]} disabled={!edit || update.isPending} onChange={(e) => update.mutate({ [k]: e.target.checked })} />
          </div>
        ))}
      </div>}
      <div className="block ch-block">
        {!member && <button type="button" className="ch-line ch-link" disabled={!edit} onClick={() => setDlg('limits')}>
          <span className="l">Giới hạn mỗi khách</span><span className="v">{d.limitPerHour} tin/giờ · {d.limitPerDay} tin/ngày</span>{edit && <Icon name="chevron" />}
        </button>}
        <div className="ch-line"><span className="l">Người trực</span>
          <span className="ch-avatars">
            {[d.owner, ...d.staff].map((u) => (
              <span key={u.id} className="ch-ava" title={u.name}><Avatar id={u.id} name={u.name} />
                {edit && u.id !== d.owner.id && <button type="button" className="ch-ava-x" aria-label={`Bỏ ${u.name} khỏi người trực`} onClick={() => removeStaff.mutate(u.id)}><Icon name="x" /></button>}
              </span>
            ))}
            {edit && <button type="button" className="ch-ava-add" aria-label="Thêm người trực" onClick={() => setDlg('staff')}><Icon name="plus" /></button>}
          </span>
        </div>
      </div>
      {!member && <CareSettings d={d} edit={edit && !update.isPending} onSave={(patch) => update.mutateAsync(patch)} />}
      <div className="block ch-block">
        {!member && <button type="button" className="ch-line ch-link" disabled={!edit} onClick={() => setDlg('phrases')}><span className="l">Cụm từ chuyển người thật</span><span className="v">{d.handoffPhrases.length}</span>{edit && <Icon name="chevron" />}</button>}
        {!member && <button type="button" className="ch-line ch-link" onClick={() => setDlg('blocked')}><span className="l">Danh sách chặn</span><span className="v">{d.blockedCount}</span><Icon name="chevron" /></button>}
        {edit && <button type="button" className="ch-line ch-danger" onClick={() => setDlg('remove')}>Xoá kênh</button>}
      </div>
      {err && <p className="form-error" role="alert">{err}</p>}
      {dlg === 'limits' && <LimitsDialog d={d} onClose={() => setDlg(null)} onSave={(p) => update.mutateAsync(p).then(() => setDlg(null))} />}
      {dlg === 'phrases' && <PhrasesDialog phrases={d.handoffPhrases} onClose={() => setDlg(null)} onSave={(handoffPhrases) => update.mutateAsync({ handoffPhrases }).then(() => setDlg(null))} />}
      {dlg === 'blocked' && <BlockedDialog channelId={channelId} canEdit={edit} onClose={() => { setDlg(null); void q.refetch() }} />}
      {dlg === 'staff' && <StaffPicker channelId={channelId} onClose={() => { setDlg(null); void q.refetch() }} />}
      {dlg === 'signature' && mail && <MailSignatureDialog value={mail.signature} onClose={() => setDlg(null)} onSave={(signature) => update.mutateAsync({ signature }).then(() => setDlg(null))} />}
      {dlg === 'aliases' && mail && <MailAliasesDialog aliases={mail.aliases} address={mail.address} onClose={() => setDlg(null)} onSave={(mailAliases) => update.mutateAsync({ mailAliases }).then(() => setDlg(null))} />}
      {dlg === 'reconnect' && (d.kind === 'email' ? <ConnectEmail reconnectId={channelId} address={mail?.address} imapHost={mail?.imapHost} onClose={() => setDlg(null)} onDone={() => { setDlg(null); void q.refetch() }} />
        : d.kind === 'zalo_personal'
        ? <ConnectZalo rescanId={channelId} onClose={() => setDlg(null)} onDone={() => { setDlg(null); void q.refetch() }} />
        : isOAuthKind(d.kind) ? <ConnectOAuth kind={d.kind} reconnectId={channelId} onClose={() => setDlg(null)} onDone={() => { setDlg(null); void q.refetch() }} />
        : appKind ? <ConnectApp kind={d.kind as 'zalo_bot' | 'slack' | 'lark'} reconnectId={channelId} onClose={() => setDlg(null)} onDone={() => { setDlg(null); void q.refetch() }} />
        : <ConnectTelegram reconnectId={channelId} onClose={() => setDlg(null)} onDone={() => { setDlg(null); void q.refetch() }} />)}
      {dlg === 'member' && (
        // Bật Thành viên: trong nhóm bot trả lời bằng dữ liệu riêng của người nhắc, cả nhóm thấy. Cùng khuôn hộp xác nhận Xoá kênh.
        <div className="ng-overlay"><div className="ng kn-dlg" role="alertdialog" aria-modal="true" aria-labelledby="cha-h">
          <div className="ng-head"><h2 id="cha-h">Bật chế độ Thành viên?</h2></div>
          <p className="kn-note">Trong nhóm, bot trả lời bằng dữ liệu riêng của người nhắc và cả nhóm đều thấy.</p>
          <div className="kn-end"><button type="button" className="kn-btn" onClick={() => setDlg(null)}>Huỷ</button><button type="button" className="kn-btn primary" disabled={update.isPending} onClick={() => update.mutate({ audience: 'member' }, { onSettled: () => setDlg(null) })}>Bật</button></div>
        </div></div>
      )}
      {dlg === 'remove' && (
        <div className="ng-overlay"><div className="ng kn-dlg" role="alertdialog" aria-modal="true" aria-labelledby="chr-h">
          <div className="ng-head"><h2 id="chr-h">Xoá kênh {d.name}?</h2></div>
          <p className="kn-note">Bot rời kênh, hội thoại và tin bị xoá.</p>
          <div className="kn-end"><button type="button" className="kn-btn" onClick={() => setDlg(null)}>Huỷ</button><button type="button" className="kn-btn ch-del" disabled={remove.isPending} onClick={() => remove.mutate()}>Xoá</button></div>
        </div></div>
      )}
    </section>
  )
}
