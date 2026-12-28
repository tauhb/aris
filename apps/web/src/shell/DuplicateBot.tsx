import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'

/** Phần "Chép theo": cấu hình luôn chép, skill và lịch chỉ kể khi có. Lịch chỉ đếm lịch sẽ chép được. */
const copiedText = (skills: number, routines: number) =>
  ['chỉ dẫn, model, chế độ duyệt', skills > 0 && `${skills} skill`, routines > 0 && `${routines} lịch`].filter(Boolean).join(', ')

/**
 * Hộp Nhân bản bot (bản vẽ 4D màn `clone`). Lỗi của API (trùng tên) hiện dưới ô tên, hộp không đóng.
 * Xong thì onDone(id bot mới); lịch nào không chép được (lịch một lần đã quá giờ) thì báo qua onNotice.
 */
export function DuplicateBot({ bot, onClose, onDone, onNotice }: {
  bot: { id: string; name: string; mascot: string }; onClose: () => void; onDone: (botId: string) => void
  /** Một dòng ngắn sau khi nhân bản, hiện ở chỗ thông báo của Shell. */
  onNotice?: (text: string) => void
}) {
  const rpc = useRpc()
  const info = useQuery({ queryKey: ['bot-copy-info', bot.id], queryFn: () => rpc.bots.copyInfo({ id: bot.id }), gcTime: 0 })
  // null là chưa sửa: hiện tên gợi ý của máy chủ khi tải xong.
  const [typed, setTyped] = useState<string | null>(null)
  const [withMemory, setWithMemory] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)
  const name = typed ?? info.data?.copyName ?? ''
  const ready = !!info.data && !!name.trim() && !busy

  // Tab đi vòng trong hộp, Esc đóng (trừ lúc đang gửi), đóng thì trả focus về menu chuột phải hay nút trong ngăn bot.
  const boxRef = useRef<HTMLFormElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy })
  // Ô tên chỉ vẽ khi tải xong: lúc đó focus và chọn hết để gõ đè luôn.
  const loaded = !!info.data
  useEffect(() => { if (loaded) { nameRef.current?.focus(); nameRef.current?.select() } }, [loaded])

  const submit = async () => {
    if (!ready || !info.data) return
    setError(null); setBusy(true)
    try {
      const copy = await rpc.bots.duplicate({ id: bot.id, name: name.trim(), withMemory: info.data.notes > 0 && withMemory })
      if (copy.skippedRoutines > 0) onNotice?.(`${copy.skippedRoutines} lịch chạy một lần đã quá giờ nên không chép.`)
      onDone(copy.id)
    } catch (e) { setError((e as Error).message); setBusy(false) }
  }

  const d = info.data
  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <form ref={boxRef} className="ng dup" role="dialog" aria-modal="true" aria-labelledby="dup-title" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <div className="ng-head dup-head"><Mascot id={bot.mascot} size={28} /><h2 id="dup-title">{`Nhân bản ${bot.name}`}</h2>
          <button type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button></div>
        {info.error ? <p className="form-error" role="alert">{(info.error as Error).message}</p> : !d ? <p className="ng-note">Đang tải…</p> : <>
          <div className="field dup-name"><label htmlFor="dup-name">Tên bot mới</label>
            <input id="dup-name" ref={nameRef} value={name} maxLength={60} aria-invalid={!!error || undefined} aria-describedby={error ? 'dup-error' : undefined}
              onChange={(e) => { setTyped(e.target.value); setError(null) }} />
            {error && <p id="dup-error" className="form-error" role="alert">{error}</p>}
          </div>
          <div className="dup-list">
            <div className="dup-row"><span className="dup-ic yes"><Icon name="check" /></span><span className="dup-lab">Chép theo</span><span className="dup-sub">{copiedText(d.skills, d.routines)}</span></div>
            <div className="dup-row"><span className="dup-ic"><Icon name="x" /></span><span className="dup-lab">Không chép</span><span className="dup-sub">lịch sử chat, máy, bí mật, nhóm</span></div>
            {d.notes > 0 && <label className="dup-row dup-mem"><input type="checkbox" checked={withMemory} onChange={(e) => setWithMemory(e.target.checked)} /><span className="dup-lab">{`Chép cả ${d.notes} ghi chú riêng`}</span></label>}
          </div>
          <p className="ng-note">{`Lịch tự động của bản sao ở trạng thái tạm dừng, bạn bật lại khi cần. Bản sao nằm cùng section với ${bot.name}.`}</p>
        </>}
        <div className="ng-foot">
          <button type="button" className="btn-text" onClick={onClose}>Huỷ</button>
          <button type="submit" className="btn-primary" disabled={!ready}>Nhân bản</button>
        </div>
      </form>
    </div>
  )
}
