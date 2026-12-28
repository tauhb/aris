import { useEffect, useRef, useState } from 'react'
import type { BotListItem } from '@aris/contracts'
import type { z } from 'zod'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { useDialogTrap } from '../lib/useDialogTrap.ts'

type BotT = z.infer<typeof BotListItem>
const MIN = 2
const MAX = 10

/** Hộp Nhóm mới (bản vẽ màn 6). Bot đầu tiên được chọn là bot chính; bot chạy bằng CLI chưa vào được nhóm. */
export function NewGroup({ spaces, defaultSpaceId, bots, onCreate, onClose }: {
  spaces: Array<{ id: string; name: string }>; defaultSpaceId: string; bots: BotT[]
  onCreate: (v: { spaceId: string; name: string; botIds: string[] }) => Promise<void>; onClose: () => void
}) {
  const [spaceId, setSpaceId] = useState(defaultSpaceId)
  const [name, setName] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)
  // Chưa có trường quyền điều khiển trong danh sách bot: liệt kê cả space, API báo FORBIDDEN nếu không được.
  const list = bots.filter((b) => b.spaceId === spaceId && b.engine !== 'agent')
  const ready = !!name.trim() && picked.length >= MIN && picked.length <= MAX && !busy

  // Tab đi vòng trong hộp, Esc đóng (trừ lúc đang tạo), đóng thì trả focus về nút "+" ở sidebar.
  const boxRef = useRef<HTMLFormElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy })
  useEffect(() => { nameRef.current?.focus() }, [])

  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))
  const submit = async () => {
    if (!ready) return
    setError(null); setBusy(true)
    try { await onCreate({ spaceId, name: name.trim(), botIds: picked }) } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <form ref={boxRef} className="ng" role="dialog" aria-modal="true" aria-labelledby="ng-title" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <div className="ng-head"><h2 id="ng-title">Nhóm mới</h2><button type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button></div>
        <div className={spaces.length > 1 ? 'ng-fields two' : 'ng-fields'}>
          {spaces.length > 1 && (
            <div className="field"><label htmlFor="ng-space">Space</label>
              <select id="ng-space" value={spaceId} onChange={(e) => { setSpaceId(e.target.value); setPicked([]) }}>
                {spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select></div>
          )}
          <div className="field"><label htmlFor="ng-name">Tên nhóm</label><input id="ng-name" ref={nameRef} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /></div>
        </div>
        <fieldset className="ng-bots">
          <legend>Bot trong nhóm <span>· chọn từ {MIN} tới {MAX}</span></legend>
          {list.length ? (
            <div className="ng-list">
              {list.map((b) => {
                const on = picked.includes(b.id)
                return (
                  <label key={b.id} className="ng-pick">
                    <input type="checkbox" aria-label={b.name} checked={on} disabled={!on && picked.length >= MAX} onChange={() => toggle(b.id)} />
                    <Mascot id={b.mascot} size={26} /><span className="ng-name">{b.name}</span><span className="ng-tag">{picked[0] === b.id ? 'Bot chính' : ''}</span>
                  </label>
                )
              })}
            </div>
          ) : <p className="ng-empty">Space này chưa có bot nào vào được nhóm.</p>}
          <p className="ng-note">Bot đầu tiên bạn chọn là bot chính, trả lời khi chưa chọn được bot phù hợp. Chỉ có bot bạn điều khiển được. Bot chạy bằng CLI trên máy chưa vào được nhóm.</p>
        </fieldset>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="ng-foot">
          <button type="button" className="btn-text" onClick={onClose}>Huỷ</button>
          <button type="submit" className="btn-primary" disabled={!ready}>Tạo nhóm</button>
        </div>
      </form>
    </div>
  )
}
