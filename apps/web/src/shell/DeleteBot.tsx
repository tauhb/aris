import { useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'

/** Hộp Xoá hẳn (bản vẽ 4D màn `delete`): nói rõ không khôi phục được, gợi ý Lưu trữ,
 *  và khi bot có ghi chú riêng thì hỏi chuyển vào memory chung hay xoá luôn. */
export function DeleteBot({ bot, archived, onClose, onDeleted, onArchive }: {
  bot: { id: string; name: string; mascot: string; spaceName: string }
  /** Bot đang lưu trữ (mở từ Cài đặt → Đã lưu trữ): không gợi ý Lưu trữ nữa. */
  archived?: boolean
  onClose(): void; onDeleted(): void; onArchive?(): void
}) {
  const rpc = useRpc()
  const mem = useQuery({ queryKey: ['memory', 'bot', bot.id], queryFn: () => rpc.memory.get({ scope: 'bot', botId: bot.id }) })
  const [choice, setChoice] = useState<'move' | 'delete'>('move')
  const n = mem.data?.items.length ?? 0
  const remove = useMutation({ mutationFn: () => rpc.bots.remove({ id: bot.id, memory: n ? choice : 'delete' }), onSuccess: onDeleted })
  const busy = remove.isPending
  // Tab đi vòng trong hộp, Esc đóng (trừ lúc đang xoá), đóng thì trả focus về chỗ đã mở.
  const boxRef = useRef<HTMLDivElement>(null)
  useDialogTrap(boxRef, { onClose, busy })
  return (
    <div className="settings-overlay">
      <div ref={boxRef} className="del-bot del-hard" role="alertdialog" aria-modal="true" aria-labelledby="del-bot-h">
        <h2 id="del-bot-h"><Mascot id={bot.mascot} size={28} />{`Xoá ${bot.name}?`}</h2>
        <p className="muted">{`${bot.name} và lịch sử chat riêng với ${bot.name} bị xoá, không khôi phục được. Tin ${bot.name} đã viết trong nhóm vẫn giữ.`}</p>
        {!archived && onArchive && (
          <div className="del-keep">
            <Icon name="box" />
            <span>{`Muốn giữ lại để dùng sau thì lưu trữ: ${bot.name} ẩn đi và khôi phục được trong Cài đặt.`}</span>
            <button type="button" className="cmp-btn sm" disabled={busy} onClick={() => { onArchive(); onClose() }}>Lưu trữ</button>
          </div>
        )}
        {n > 0 && (
          <div className="del-choice" role="radiogroup" aria-label="Ghi chú riêng">
            <p className="del-choice-h">{`${bot.name} có ${n} ghi chú riêng`}</p>
            <label><input type="radio" name="del-mem" checked={choice === 'move'} onChange={() => setChoice('move')} />
              <span><b>Chuyển ghi chú vào memory chung</b><span>{`Mọi bot trong ${bot.spaceName} sẽ đọc được ${n} ghi chú này.`}</span></span></label>
            <label><input type="radio" name="del-mem" checked={choice === 'delete'} onChange={() => setChoice('delete')} />
              <span><b>Xoá luôn ghi chú</b><span>Không khôi phục được.</span></span></label>
          </div>
        )}
        {mem.isError && !mem.isFetching && (
          <p className="form-error del-mem-err" role="alert">{`Không tải được ghi chú của ${bot.name}. `}
            <button type="button" onClick={() => { void mem.refetch() }}>Thử lại</button>.</p>
        )}
        {remove.error && <p className="form-error" role="alert">{(remove.error as Error).message}</p>}
        <div className="del-end">
          <button type="button" className="cmp-btn" disabled={busy} onClick={onClose}>Huỷ</button>
          <button type="button" className="cmp-btn danger" disabled={!mem.data || busy} onClick={() => remove.mutate()}>{`Xoá ${bot.name}`}</button>
        </div>
      </div>
    </div>
  )
}
