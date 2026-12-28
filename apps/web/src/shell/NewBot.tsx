import { useEffect, useRef, useState } from 'react'
import type { Mascot as MascotId } from '@aris/contracts'
import { Mascot } from '../components/Mascot.tsx'
import { MASCOTS } from '../lib/mascots.ts'
import { Icon } from '../components/Icon.tsx'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { MQ, useMedia } from '../lib/useMedia.ts'

/** Hộp Bot mới: khung .ng của Nhóm mới, rộng 480px; điện thoại là tấm toàn màn có nút quay lại. */
export function NewBot({ spaces, defaultSpaceId, usedMascots = [], onCreate, onClose }: {
  spaces: Array<{ id: string; name: string }>; defaultSpaceId: string; usedMascots?: string[]
  onCreate: (v: { spaceId: string; name: string; mascot: MascotId }) => Promise<void>; onClose: () => void
}) {
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Hộp có thể mở trước khi danh sách bot về: chưa tự chọn thì space và linh vật theo gợi ý mới nhất.
  const [pickedSpace, setSpaceId] = useState<string | null>(null)
  const [pickedMascot, setMascot] = useState<string | null>(null)
  const spaceId = pickedSpace ?? defaultSpaceId
  // Gợi ý linh vật chưa bot nào dùng, để các bot nhìn là phân biệt được.
  const mascot = pickedMascot ?? MASCOTS.slice(0, 24).find((m) => !usedMascots.includes(m.id))?.id ?? 'aris'
  const phone = useMedia(MQ.phone)
  const nameRef = useRef<HTMLInputElement>(null)

  // Tab đi vòng trong hộp, Esc đóng (trừ lúc đang tạo), đóng thì trả focus về nút "+" ở sidebar.
  const boxRef = useRef<HTMLFormElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy })
  useEffect(() => { nameRef.current?.focus() }, [])

  const ready = !!name.trim() && !busy
  const submit = async () => {
    if (!ready) return
    setError(null); setBusy(true)
    try { await onCreate({ spaceId, name: name.trim(), mascot: mascot as MascotId }) } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <div className="ng-overlay nb-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <form ref={boxRef} className="ng nb" role="dialog" aria-modal="true" aria-labelledby="nb-title" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <div className="ng-head">
          {phone && <button type="button" className="icon-btn" aria-label="Quay lại" onClick={onClose}><Icon name="back" /></button>}
          <h2 id="nb-title">Bot mới</h2>
          {!phone && <button type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button>}
        </div>
        <div className="ng-fields">
          <div className="field"><label htmlFor="nb-name">Tên bot</label><input id="nb-name" ref={nameRef} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /></div>
          <div className="field"><label htmlFor="nb-space">Space</label>
            <select id="nb-space" value={spaceId} onChange={(e) => setSpaceId(e.target.value)}>
              {spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select></div>
          <div className="field"><span>Linh vật</span><div className="mascot-grid">
            {MASCOTS.slice(0, 24).map((m) => (
              <button key={m.id} type="button" aria-pressed={m.id === mascot} aria-label={m.shape} onClick={() => setMascot(m.id)}><Mascot id={m.id} size={24} /></button>
            ))}
          </div></div>
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="ng-foot">
          <button type="submit" className="btn-primary" disabled={!ready}>Tạo</button>
        </div>
      </form>
    </div>
  )
}
