import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { teamFileName } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { downloadText } from '../lib/download.ts'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'

/**
 * Hộp Xuất đội (bản vẽ NC10, bảng 4): chọn space, bot (mặc định tick hết bot xuất được), tên và mô tả đội rồi tải tệp .md.
 * Bot không xuất được hiện mờ kèm lý do. Không có ô memory: tệp không bao giờ chứa ghi chú.
 */
export function ExportTeam({ spaces, defaultSpaceId, onClose, onNotice }: {
  spaces: Array<{ id: string; name: string }>; defaultSpaceId: string; onClose: () => void; onNotice?: (text: string) => void
}) {
  const rpc = useRpc()
  const [spaceId, setSpaceId] = useState(defaultSpaceId)
  const info = useQuery({ queryKey: ['team-export-info', spaceId], queryFn: () => rpc.teams.exportInfo({ spaceId }) })
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [off, setOff] = useState<Set<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const boxRef = useRef<HTMLFormElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy })
  // biome-ignore lint/correctness/useExhaustiveDependencies: chỉ cần chạy lại khi đổi space, không phụ thuộc giá trị nào khác
  useEffect(() => { setOff(new Set()); setName(''); setError(null) }, [spaceId])
  const teamName = name || info.data?.spaceName || spaces.find((s) => s.id === spaceId)?.name || ''
  const ok = (info.data?.bots ?? []).filter((b) => !b.reason)
  const chosen = ok.filter((b) => !off.has(b.id))
  const fileName = teamFileName(teamName)

  const submit = async () => {
    if (busy || !chosen.length || !teamName.trim()) return
    setError(null); setBusy(true)
    try {
      const r = await rpc.teams.export({ spaceId, botIds: chosen.map((b) => b.id), name: teamName.trim(), description: description.trim() })
      downloadText(r.fileName, r.content, 'text/markdown')
      const lines = [
        r.notes.otherSkills > 0 && `${r.notes.otherSkills} playbook của thành viên khác không vào tệp.`,
        r.notes.droppedGroups > 0 && `${r.notes.droppedGroups} nhóm chỉ còn 1 bot nên không vào tệp.`,
      ].filter((x): x is string => !!x)
      onNotice?.(['Đã tải tệp đội.', ...lines].join(' '))
      onClose()
    } catch (e) { setError((e as Error).message); setBusy(false) }
  }
  const toggle = (id: string) => { const n = new Set(off); if (n.has(id)) n.delete(id); else n.add(id); setOff(n) }

  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <form ref={boxRef} className="ng imp tm tm-export" role="dialog" aria-modal="true" aria-labelledby="tx-title" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <div className="ng-head"><h2 id="tx-title">Xuất đội</h2><button type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button></div>
        <p className="ng-note">Đóng gói các bot anh chọn thành một tệp .md. Tệp không chứa khoá, hội thoại, ghi chú hay kết nối của anh.</p>
        {spaces.length > 1 && <div className="field imp-space"><label htmlFor="tx-space">Space</label>
          <select id="tx-space" value={spaceId} onChange={(e) => setSpaceId(e.target.value)}>{spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>}
        <div className="field"><label htmlFor="tx-name">Tên đội</label><input id="tx-name" aria-label="Tên đội" value={name} placeholder={info.data?.spaceName ?? ''} maxLength={100} onChange={(e) => setName(e.target.value)} /></div>
        <div className="field"><label htmlFor="tx-desc">Mô tả (không bắt buộc)</label><input id="tx-desc" value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} /></div>
        <section className="tm-sec">
          <div className="tm-sec-h"><b>Bot trong đội</b><span>{`${chosen.length} trong ${(info.data?.bots ?? []).length} được chọn`}</span></div>
          <div className="imp-list">
            {info.isLoading && <p className="tm-hint">Đang tải danh sách bot…</p>}
            {(info.data?.bots ?? []).map((b) => (
              <label key={b.id} className={b.reason ? 'tm-line tm-dim' : 'tm-line'}>
                <input type="checkbox" aria-label={`Chọn bot ${b.name}`} disabled={!!b.reason} checked={!b.reason && !off.has(b.id)} onChange={() => toggle(b.id)} />
                <Mascot id={b.mascot} size={26} />
                <span className="tm-grow"><b>{b.name}</b>{b.reason && <span className="tm-sub">{b.reason}</span>}</span>
                {!b.reason && <span className="tm-sub">{[b.playbooks ? `${b.playbooks} playbook` : '', b.routines ? `${b.routines} lịch` : ''].filter(Boolean).join(' · ')}</span>}
              </label>
            ))}
          </div>
        </section>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="ng-foot">
          <button type="button" className="btn-text" onClick={onClose}>Huỷ</button>
          <button type="submit" className="btn-primary" disabled={busy || !chosen.length || !teamName.trim()}>{busy ? 'Đang xuất…' : `Tải về ${fileName}`}</button>
        </div>
      </form>
    </div>
  )
}
