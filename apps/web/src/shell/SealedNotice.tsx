import { useEffect, useRef, useState } from 'react'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { ConfirmDialog, rpcErrInfo } from '../tables/GridDialogs.tsx'

export const SEALED_NOTICE = 'Chỉ mình bạn đọc được cuộc trò chuyện này. Nhà cung cấp model vẫn nhận nội dung và người quản trị máy chủ vẫn đọc được. Tự xoá sau 60 ngày không có tin mới; bản sao lưu cũ có thể còn giữ bản mã hoá.'

/** GĐ 3 đợt 4: dải ghi chú luôn hiện trong cuộc mật, kèm nút xoá hẳn (hỏi lại) và về chat thường. */
export function SealedNotice({ botId, threadId, onDeleted, onBack }: { botId: string; threadId: string; onDeleted(): void; onBack(): void }) {
  const rpc = useRpc()
  const [confirm, setConfirm] = useState<{ busy: boolean; error: string | null } | null>(null)
  // Xoá có thể mất vài chục giây: người dùng đã sang chỗ khác thì không kéo họ về.
  const shown = useRef(true)
  useEffect(() => { shown.current = true; return () => { shown.current = false } }, [])
  const remove = async () => {
    setConfirm({ busy: true, error: null })
    try {
      await rpc.threads.sealed.remove({ botId, threadId })
      setConfirm(null)
      if (shown.current) onDeleted()
    } catch (e) { setConfirm({ busy: false, error: rpcErrInfo(e).message || 'Chưa xoá được, thử lại sau ít giây.' }) }
  }
  return (
    <div className="sealed-notice">
      <Icon name="lock" />
      <p>{SEALED_NOTICE}</p>
      <div className="sealed-acts">
        <button type="button" className="readonly-back" onClick={() => setConfirm({ busy: false, error: null })}>Xoá ngay</button>
        <button type="button" className="readonly-back" onClick={onBack}>Về chat thường</button>
      </div>
      {confirm && (
        <ConfirmDialog title="Xoá cuộc trò chuyện mật?" action="Xoá hẳn" busy={confirm.busy} error={confirm.error} onConfirm={() => void remove()} onClose={() => { if (!confirm.busy) setConfirm(null) }}>
          <p className="tb-pop-note">Mọi tin trong cuộc này bị xoá hẳn, không khôi phục được. Lượt đang chạy sẽ dừng.</p>
        </ConfirmDialog>
      )}
    </div>
  )
}
