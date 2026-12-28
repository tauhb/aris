import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ZaloLoginT } from '@aris/contracts'
import { initial } from '../../components/Avatar.tsx'
import { ChannelLogo } from '../../components/ChannelLogo.tsx'
import { Icon } from '../../components/Icon.tsx'
import { useRoute } from '../../lib/route.ts'
import { useRpc } from '../../lib/rpc.ts'
import { useDialogTrap } from '../../lib/useDialogTrap.ts'
import { apiErrText } from '../ApiKeyDialog.tsx'

export const ZALO_WARN = 'Zalo có thể khoá số dùng tự động. Nên dùng số riêng cho bán hàng.'
const POLL_MS = 1500
const ended = (l: ZaloLoginT) => l.state !== 'qr' && l.state !== 'scanned'

/**
 * Hộp Nối Zalo cá nhân (bản vẽ zalo-qr-*, zalo-cho-xac-nhan-*, dt-zalo-qr-*): mã QR nền trắng → tên tài khoản + "Xác nhận đăng nhập trên điện thoại".
 * Không có nút chính, chỉ nút đóng. Hỏi trạng thái mỗi 1,5 giây; đóng giữa chừng thì huỷ lượt ở server. rescanId: "Quét lại" kênh đã có.
 */
export function ConnectZalo({ onClose, onDone, rescanId }: { onClose(): void; onDone(channelId: string): void; rescanId?: string }) {
  const rpc = useRpc()
  const route = useRoute()
  const qc = useQueryClient()
  const pickBot = async () => {
    const list = await qc.ensureQueryData({ queryKey: ['bots', 'all'], queryFn: () => rpc.bots.list({}) })
    const usable = list.filter((b) => b.canManage && b.engine === 'dsh')
    return (route.name === 'app' && usable.find((b) => b.id === route.botId)?.id) || usable[0]?.id
  }
  const [login, setLogin] = useState<{ id: string; state: ZaloLoginT } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const start = useMutation({
    mutationFn: async () => {
      if (rescanId) return rpc.channels.zaloStart({ channelId: rescanId })
      const botId = await pickBot()
      if (!botId) throw new Error('Cần một bot của bạn để trả lời khách')
      return rpc.channels.zaloStart({ botId })
    },
    onSuccess: (r) => { setErr(null); setLogin({ id: r.loginId, state: r.login }) },
    onError: (e) => setErr(apiErrText(e)),
  })
  // biome-ignore lint/correctness/useExhaustiveDependencies: lấy mã một lần khi mở hộp
  useEffect(() => { start.mutate() }, [])
  const waiting = !!login && (login.state.state === 'qr' || login.state.state === 'scanned')
  // Lượt đã kết thúc (confirmed/expired/declined/failed) thì thôi hỏi: server có thể đã dọn lượt, hỏi tiếp sẽ ra NOT_FOUND.
  const poll = useQuery({
    queryKey: ['zalo-login', login?.id], enabled: waiting, gcTime: 0, retry: false, refetchOnWindowFocus: false,
    refetchInterval: (q) => (q.state.data && ended(q.state.data) ? false : POLL_MS),
    queryFn: () => rpc.channels.zaloStatus({ loginId: login!.id }),
  })
  // Kết quả cuối từ server giữ nguyên câu (không để lỗi hỏi sau đè thành "Mã đã hết hạn").
  const last = waiting ? poll.data : undefined
  const s: ZaloLoginT | undefined = last && ended(last) ? last : poll.isError ? { state: 'expired' } : last || login?.state
  const done = useRef(onDone); done.current = onDone
  useEffect(() => { if (s?.state === 'confirmed') done.current(s.channelId) }, [s])
  const idRef = useRef<string | null>(null); idRef.current = login?.id ?? null
  useEffect(() => () => { const id = idRef.current; if (id) void rpc.channels.zaloCancel({ loginId: id }).catch(() => {}) }, [rpc])
  const boxRef = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose })
  const again = <button type="button" className="kn-btn" disabled={start.isPending} onClick={() => { const id = login?.id; if (id) void rpc.channels.zaloCancel({ loginId: id }).catch(() => {}); setLogin(null); start.mutate() }}>Lấy mã mới</button>
  const stopped = !!err || s?.state === 'expired' || s?.state === 'declined' || s?.state === 'failed'
  return (
    <div className="ng-overlay ch-sheet" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} className="ng kn-dlg ch-connect ch-zalo" role="dialog" aria-modal="true" aria-labelledby="chz-h">
        <div className="ng-head"><ChannelLogo kind="zalo_personal" /><h2 id="chz-h">Nối Zalo cá nhân</h2><button type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button></div>
        <div className="chz-body" aria-live="polite">
          {s?.state === 'scanned' && !err ? (
            <div className="chz-who">
              <span className="chz-ava" aria-hidden="true">{initial(s.name)}</span>
              <b>{s.name}</b>
              <span className="chz-wait"><span className="chz-spin" aria-hidden="true" />Xác nhận đăng nhập trên điện thoại</span>
            </div>
          ) : stopped ? (
            <div className="chz-who">
              <p className="chz-msg">{err ?? (s?.state === 'declined' ? 'Đã từ chối trên điện thoại' : s?.state === 'failed' ? s.message : 'Mã đã hết hạn')}</p>
              {again}
            </div>
          ) : (
            <>
              <div className="chz-qr">{s?.state === 'qr' ? <img src={s.image} alt="Mã QR đăng nhập Zalo" width={172} height={172} /> : <span className="chz-spin" role="img" aria-label="Đang lấy mã" />}</div>
              <p className="chz-hint">Mở Zalo trên điện thoại, quét mã này</p>
            </>
          )}
        </div>
        <p className="chz-warn"><Icon name="warn" />{ZALO_WARN}</p>
      </div>
    </div>
  )
}
