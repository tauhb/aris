import { useEffect, useId, useRef, useState } from 'react'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'

/** Hộp sửa nội dung một skill trong nháp; lưu vào skillOverrides (ghi vào skill khi áp nháp). */
export function SkillOverrideDialog({ skill, override, onSave, onClose }: {
  skill: { skillId: string; name: string; description: string }; override?: { name: string; description: string; body: string }
  onSave: (o: { name: string; description: string; body: string }) => Promise<unknown>; onClose: () => void
}) {
  const rpc = useRpc()
  const id = useId()
  const [body, setBody] = useState<string | null>(override?.body ?? null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy })
  // Chưa có bản sửa thì lấy nội dung gốc của skill (skill của mình, không thì skill công ty).
  useEffect(() => {
    if (override) return
    let live = true
    rpc.skills.get({ id: skill.skillId }).catch(() => rpc.skills.orgGet({ id: skill.skillId }))
      .then((s) => { if (live) setBody(s.body) })
      .catch((e: Error) => { if (live) setError(`Không đọc được nội dung skill: ${e.message}`) })
    return () => { live = false }
  }, [rpc, skill.skillId, override])
  return (
    <div className="settings-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} className="ap-dlg vt-dlg" role="dialog" aria-modal="true" aria-labelledby={`${id}-h`}>
        <div className="ap-head"><h2 id={`${id}-h`}>{`Sửa skill ${skill.name} trong nháp`}</h2><span className="muted">Chỉ đổi trong nháp; ghi vào skill khi áp dụng nháp.</span></div>
        <div className="vt-field">
          <label htmlFor={`${id}-b`}>Nội dung skill</label>
          <textarea id={`${id}-b`} rows={12} value={body ?? ''} disabled={body === null} onChange={(e) => setBody(e.target.value)} />
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="ap-end">
          <button type="button" className="ghost plain" disabled={busy} onClick={onClose}>Huỷ</button>
          <button type="button" className="btn-primary" disabled={busy || body === null}
            onClick={() => { setBusy(true); setError(null); onSave({ name: override?.name ?? skill.name, description: override?.description ?? skill.description, body: body ?? '' }).then(onClose).catch((e: Error) => { setError(e.message); setBusy(false) }) }}>Lưu vào nháp</button>
        </div>
      </div>
    </div>
  )
}
