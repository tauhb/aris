import { useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import type { AppPublicCard as AppPublicData } from '@aris/contracts/apps'
import { useAppPage } from '../apps/AppThumb.tsx'
import { fmtDmy } from '../apps/format.ts'
import { Icon } from '../components/Icon.tsx'
import { appPath, navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'

export type { AppPublicData }
const PW_MIN = 8, PW_MAX = 128
const errText = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Không làm được. Thử lại sau.')
const DONE: Record<'approved' | 'denied' | 'expired', string> = {
  approved: 'Đã duyệt, link công khai đã mở.', denied: 'Đã từ chối, link không đổi.', expired: 'Thẻ đã hết hạn, link chưa được mở.',
}

/**
 * Thẻ duyệt xin mở link công khai (NC8b; bản vẽ "Chat: thẻ duyệt công khai"). Bot xin mở link; người duyệt đọc điều bot đề nghị và tình trạng
 * link hiện tại, tự đặt mật khẩu nếu cần (8 đến 128 ký tự). Mật khẩu chỉ nằm trong ô nhập và lời gọi answerPublic. Gọi qua useMutation để
 * trang Hôm nay (và mọi nơi nghe mutation cache) biết thẻ đã xử lý; mật khẩu KHÔNG nằm trong variables hay closure của mutationFn
 * (đi qua một ref, đọc xong xoá ngay), nên không ở lại trong bộ đệm mutation; không log; gửi xong thì xoá khỏi state.
 */
export function AppPublicCard({ card }: { card: AppPublicData }) {
  const rpc = useRpc()
  const [done, setDone] = useState<null | 'approved' | 'denied'>(null)
  const [pw, setPw] = useState('')
  const pwRef = useRef('')
  const send = useMutation({
    mutationFn: async (decision: 'approved' | 'denied') => {
      const password = pwRef.current
      pwRef.current = ''
      await rpc.apps.answerPublic(decision === 'approved' && card.needPassword ? { cardId: card.id, decision, password } : { cardId: card.id, decision })
      return decision
    },
    onSuccess: (decision) => { setPw(''); setDone(decision) },
  })
  const busy = send.isPending
  const err = send.isError ? errText(send.error) : null
  const state = done ?? card.state
  const waiting = state === 'waiting'
  // answerPublic đòi quyền điều khiển bot, bất kể thread: quyền lấy từ bots.list như các trang (không theo ThreadAccess).
  const bots = useQuery({ queryKey: ['bots'], queryFn: () => rpc.bots.list({}), staleTime: 30_000 })
  const can = !!bots.data?.find((b) => b.id === card.botId)?.canManage
  const cur = useAppPage(card.pageId, waiting).data?.page
  const pwOk = !card.needPassword || (pw.length >= PW_MIN && pw.length <= PW_MAX)

  const answer = (decision: 'approved' | 'denied') => { pwRef.current = pw; send.mutate(decision) }
  const linkNow = cur ? (cur.public ? ['Đang công khai', cur.hasPassword ? 'có mật khẩu' : null, cur.expiresAt ? `hết hạn ${fmtDmy(cur.expiresAt)}` : null].filter(Boolean).join(' · ') + (cur.expired ? ' · đã hết hạn' : '') : 'Riêng') : null
  return (
    <article className="apv app-pub" aria-labelledby={`app-pub-${card.id}`}>
      <h2 id={`app-pub-${card.id}`}><Icon name="globe" /><span className="apv-title">Mở link công khai cho "{card.title}"?</span>
        <span className={`app-pill ${waiting ? 'warn' : state === 'approved' ? 'pos' : 'off'}`}>{waiting ? 'Chờ duyệt' : state === 'approved' ? 'Đã duyệt' : state === 'denied' ? 'Đã từ chối' : 'Hết hạn'}</span></h2>
      <dl className="app-pub-d">
        <dt>Bản hiện trên link</dt><dd>{card.pin ? `Ghim bản ${card.version}` : 'Luôn là bản mới nhất'}</dd>
        <dt>Hạn dùng</dt><dd>{card.expiresAt ? `Đến hết ${fmtDmy(card.expiresAt)}` : 'Không hết hạn'}</dd>
        {(waiting || card.needPassword) && <><dt>Mật khẩu</dt><dd>{card.needPassword ? 'Bot đề nghị có' : cur?.hasPassword ? 'Giữ mật khẩu hiện có' : 'Không đặt'}</dd></>}
        {waiting && linkNow && <><dt>Link hiện tại</dt><dd>{linkNow}</dd></>}
      </dl>
      {card.dataWarning && <p className="apv-why warn"><Icon name="warn" /><span>{card.dataWarning}</span></p>}
      {waiting && card.tainted && <p className="apv-why warn"><Icon name="warn" /><span>Lượt này có dữ liệu từ bên ngoài. Xem kỹ nội dung trang trước khi duyệt.</span></p>}
      {!waiting ? <p className={`apv-done${state === 'approved' ? '' : ' no'}`}><Icon name={state === 'approved' ? 'check' : 'x'} />{DONE[state as keyof typeof DONE]}{card.decidedBy && done === null ? <span className="faint"> · {card.decidedBy}</span> : null}</p>
        : !can ? <p className="muted small">Đang chờ người quản lý bot duyệt.</p>
        : (
          <>
            {card.needPassword && (
              <div className="rt-f">
                <label htmlFor={`app-pw-${card.id}`}>Mật khẩu do anh đặt</label>
                <input id={`app-pw-${card.id}`} type="password" autoComplete="new-password" minLength={PW_MIN} maxLength={PW_MAX} value={pw} disabled={busy} onChange={(e) => setPw(e.target.value)} />
                <small className="faint">Bot không thấy mật khẩu này; Aris chỉ lưu bản băm. Tối thiểu {PW_MIN} ký tự.</small>
              </div>
            )}
            <div className="apv-acts">
              <button type="button" className="btn-primary" disabled={busy || !pwOk} onClick={() => { answer('approved') }}>Duyệt và mở link</button>
              <button type="button" className="cmp-btn danger" disabled={busy} onClick={() => { answer('denied') }}>Từ chối</button>
              <a className="text-act" href={appPath(card.pageId)} onClick={(e) => { e.preventDefault(); navigate(appPath(card.pageId)) }}>Xem trang trước</a>
            </div>
          </>
        )}
      {!!err && <p className="form-error" role="alert">{err}</p>}
    </article>
  )
}
