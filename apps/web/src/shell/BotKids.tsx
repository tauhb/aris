import { useEffect, useId, useState } from 'react'
import type { BotListItem } from '@aris/contracts'
import type { z } from 'zod'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { MODE_LABEL } from '../settings/Approvals.tsx'

type BotT = z.infer<typeof BotListItem>
/** Số bot con đang hoạt động tối đa của một bot (khớp giới hạn của runtime). */
const MAX_KIDS = 10

/** Dòng đầu tab Cài đặt của bot con: do bot nào tạo, bấm để mở bot cha. Cha đã lưu trữ (parent null) thì không có dòng. */
export function BotFrom({ bot, onOpen }: { bot: BotT; onOpen: (id: string) => void }) {
  const p = bot.parent
  if (!p) return null
  return (
    <section className="psec">
      <button type="button" className="from" onClick={() => onOpen(p.id)}>
        <Mascot id={p.mascot} size={20} /><span>Do <b>{p.name}</b> tạo</span><Icon name="chevron" />
      </button>
    </section>
  )
}


/**
 * Mục "Quản lý bot con" trong ngăn bot: công tắc cho phép bot tạo và sửa bot con, kèm danh sách con còn hoạt động.
 * Bot con (còn cha) không có mục này. Bot do bot khác tạo mà cha đã lưu trữ chỉ tắt được, không bật lại được.
 * Lỗi RPC của công tắc hiện ngay dưới mục; công tắc luôn theo trạng thái máy chủ (bot.fleetEnabled).
 */
export function BotKids({ bot, kids, onOpen, onPatch, readOnly = false }: {
  bot: BotT; kids: BotT[]
  /** Người xem không có quyền sửa bot: công tắc bị khoá. */
  readOnly?: boolean
  onOpen: (id: string) => void
  onPatch: (patch: Partial<BotT>) => Promise<void>
}) {
  const id = useId()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: đổi sang bot khác thì bỏ lỗi của bot trước
  useEffect(() => { setError(null) }, [bot.id])
  if (bot.parent) return null
  const on = bot.fleetEnabled
  const locked = bot.linked && !on
  const flip = async (next: boolean) => {
    setBusy(true); setError(null)
    try { await onPatch({ fleetEnabled: next }) } catch (e) { setError((e as Error).message || 'Không đổi được công tắc') } finally { setBusy(false) }
  }
  return (
    <section className="psec">
      <header>
        <label className="plain" htmlFor={id}>Quản lý bot con</label>
        <span className="psec-meta">{on || kids.length ? `${kids.length}/${MAX_KIDS}` : 'Tắt'}</span>
      </header>
      <div className="sw-row">
        <span className="d">{locked ? `${bot.name} do bot khác tạo nên không bật được quản lý bot con.` : `Cho ${bot.name} tạo bot con, đổi chỉ dẫn, model và đặt lịch cho chúng. Mỗi việc đều hỏi bạn trước.`}</span>
        <input id={id} className="switch" type="checkbox" role="switch" checked={on} aria-checked={on} disabled={busy || locked || readOnly} onChange={(e) => { void flip(e.target.checked) }} />
      </div>
      {error && <p className="form-error small mem-pad" role="alert">{error}</p>}
      {kids.length > 0 && (
        <div className="kids">
          {kids.map((k) => {
            return (
              <button type="button" className="kid" key={k.id} onClick={() => onOpen(k.id)}>
                <Mascot id={k.mascot} size={24} />
                <span className="t"><b>{k.name}</b>{k.description && <span>{k.description}</span>}</span>
                <span className="s">{MODE_LABEL[k.approvalMode]}</span>
              </button>
            )
          })}
        </div>
      )}
      {!on && kids.length > 0 && <p className="kids-note">Bot con vẫn chạy bình thường, chỉ là {bot.name} không tạo hay sửa được nữa.</p>}
    </section>
  )
}
