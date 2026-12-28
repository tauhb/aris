import { useEffect, useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { botFileName } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { downloadText } from '../lib/download.ts'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { FloatMenu } from './SectionMenu.tsx'

type Props = {
  bot: { id: string; name: string; mascot?: string }
  /** Số ghi chú riêng của bot; 0 thì hộp Export không có ô "Kèm ghi chú". */
  notes: number
  /** false với Aris (bot mặc định): không lưu trữ, không xoá. */
  canArchive: boolean
  onDuplicate: () => void; onArchive: () => void; onDelete: () => void
}

/** Nút ⋯ ở đầu ngăn bot (bản vẽ quan-ly-bot, hướng A): Nhân bản…, Export cấu hình…, Lưu trữ, Xoá …. Điện thoại: menu thành bảng dưới. */
export function BotMoreMenu({ bot, notes, canArchive, onDuplicate, onArchive, onDelete }: Props) {
  const btn = useRef<HTMLButtonElement>(null)
  const [at, setAt] = useState<null | { x: number; y: number }>(null)
  const [exporting, setExporting] = useState(false)
  const toggle = () => {
    if (at) { setAt(null); return }
    const r = btn.current!.getBoundingClientRect()
    setAt({ x: r.right - 248, y: r.bottom + 6 })
  }
  const pick = (fn: () => void) => () => { setAt(null); fn() }
  return (
    <>
      <button ref={btn} type="button" className="icon-btn" aria-label={`Thêm thao tác với ${bot.name}`} aria-haspopup="menu" aria-expanded={!!at}
        data-sect-menu onClick={toggle}><Icon name="more" /></button>
      {at && (
        <FloatMenu x={at.x} y={at.y} onClose={() => setAt(null)} label={`Thao tác với ${bot.name}`} className="bot-more">
          <div className="bot-more-head">{bot.name}</div>
          <button type="button" role="menuitem" className="lead" onClick={pick(onDuplicate)}><Icon name="copy" /><span>Nhân bản…</span></button>
          <button type="button" role="menuitem" className="lead" onClick={pick(() => setExporting(true))}><Icon name="download" /><span>Export cấu hình…</span></button>
          {canArchive && <>
            <button type="button" role="menuitem" className="lead" onClick={pick(onArchive)}><Icon name="box" /><span>Lưu trữ</span><small>khôi phục được</small></button>
            <div className="gap" />
            <button type="button" role="menuitem" className="lead danger" onClick={pick(onDelete)}><Icon name="trash" /><span>{`Xoá ${bot.name}…`}</span></button>
          </>}
          <button type="button" className="bot-more-close" onClick={() => setAt(null)}>Đóng</button>
        </FloatMenu>
      )}
      {exporting && <ExportBot bot={bot} notes={notes} onClose={() => { setExporting(false); btn.current?.focus() }} />}
    </>
  )
}

/** Hộp Export cấu hình: tên tệp, ô kèm ghi chú riêng, Tải về. Skill của người khác bị bỏ thì hộp ở lại báo số skill. */
function ExportBot({ bot, notes, onClose }: { bot: { id: string; name: string; mascot?: string }; notes: number; onClose: () => void }) {
  const rpc = useRpc()
  const [withMemory, setWithMemory] = useState(false)
  const exp = useMutation({
    mutationFn: () => rpc.bots.export({ id: bot.id, withMemory: notes > 0 && withMemory }),
    onSuccess: (r) => { downloadText(r.fileName, r.content, 'application/json'); if (!r.otherSkills) onClose() },
  })
  const boxRef = useRef<HTMLFormElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy: exp.isPending })
  useEffect(() => { boxRef.current?.querySelector<HTMLElement>('input,button[type=submit]')?.focus() }, [])
  const skipped = exp.data?.otherSkills
  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <form ref={boxRef} className="ng bot-export" role="dialog" aria-modal="true" aria-labelledby="bx-exp-title"
        onSubmit={(e) => { e.preventDefault(); if (skipped) onClose(); else if (!exp.isPending) exp.mutate() }}>
        <div className="ng-head dup-head">{bot.mascot && <Mascot id={bot.mascot} size={26} />}<h2 id="bx-exp-title">{`Export cấu hình ${bot.name}`}</h2><button type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button></div>
        <p className="ng-note">Tệp <b className="mono">{botFileName(bot.name)}</b> gồm tên, linh vật, chỉ dẫn và model. Không có bí mật.</p>
        {notes > 0 && (
          <label className="bot-export-mem">
            <input type="checkbox" checked={withMemory} disabled={!!skipped} onChange={(e) => setWithMemory(e.target.checked)} />
            <span><span>{`Kèm ${notes} ghi chú riêng`}</span><small>{`Ghi chú của bạn với ${bot.name}, người nhập tệp đọc được`}</small></span>
          </label>
        )}
        {exp.error && <p className="form-error" role="alert">{(exp.error as Error).message}</p>}
        {!!skipped && <p className="ng-note" role="status">{`Đã tải về. ${skipped} skill của người khác không được export.`}</p>}
        <div className="ng-foot">
          {!skipped && <button type="button" className="btn-text" onClick={onClose}>Huỷ</button>}
          <button type="submit" className="btn-primary" disabled={exp.isPending}>{skipped ? 'Xong' : 'Tải về'}</button>
        </div>
      </form>
    </div>
  )
}
