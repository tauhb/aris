import { useId, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { ScopePicker, scopeEmpty, scopeOut } from './ScopePicker.tsx'
import { type Dept, type OrgScope, type OrgSkill, type PendingSkill, type SpaceItem, dm } from './util.ts'

const ALL: OrgScope = { all: true, spaceIds: [], departmentIds: [] }
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Khung hộp: desktop ở giữa màn, điện thoại là tấm trượt từ dưới (CSS). */
export function Dialog({ title, sub, onClose, busy, children, end, labelId }: { title: React.ReactNode; sub?: string; onClose: () => void; busy: boolean; children: React.ReactNode; end: React.ReactNode; labelId: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(ref, { onClose, busy })
  return (
    <div className="settings-overlay adm-overlay">
      <div ref={ref} className="adm-dlg" role="dialog" aria-modal="true" aria-labelledby={labelId}>
        <header className="adm-dlg-head">
          <div><h2 id={labelId}>{title}</h2>{sub && <p className="adm-sub">{sub}</p>}</div>
          <button type="button" className="icon-btn" aria-label="Đóng" onClick={requestClose}><Icon name="x" /></button>
        </header>
        {children}
        <footer className="adm-dlg-end">{end}</footer>
      </div>
    </div>
  )
}

export const Title = ({ verb, name }: { verb: string; name: string }) => <>{`${verb} `}<span className="mono">{name}</span></>

/** Đọc nội dung một skill (chỉ đọc). */
export function ReadDialog({ skillId, name, onClose }: { skillId: string; name: string; onClose: () => void }) {
  const rpc = useRpc()
  const id = useId()
  const body = useQuery({ queryKey: ['admin', 'skill-read', skillId], queryFn: () => rpc.admin.skills.read({ id: skillId }) })
  return (
    <Dialog labelId={id} title={<Title verb="Nội dung" name={name} />} sub={body.data ? `Của ${body.data.ownerName}` : undefined} busy={false} onClose={onClose} end={<button type="button" className="adm-ghost" onClick={onClose}>Đóng</button>}>
      {body.isError ? <p className="form-error" role="alert">{(body.error as Error).message}</p> : <pre className="adm-pre">{body.data?.body ?? 'Đang tải…'}</pre>}
    </Dialog>
  )
}

/** Hộp Duyệt (admin-skill-duyet-*, dt-admin-duyet-*): nội dung, phạm vi, Bắt buộc, khối Sau khi duyệt tính lại theo phạm vi. */
export function ApproveDialog({ item, departments, spaces, onClose }: { item: PendingSkill; departments: Dept[]; spaces: SpaceItem[]; onClose: () => void }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const id = useId()
  const [scope, setScope] = useState<OrgScope>(ALL)
  const [mandatory, setMandatory] = useState(false)
  const body = useQuery({ queryKey: ['admin', 'skill-read', item.skillId], queryFn: () => rpc.admin.skills.read({ id: item.skillId }) })
  const out = scopeOut(scope)
  const empty = scopeEmpty(scope)
  const preview = useQuery({ queryKey: ['admin', 'approve-preview', item.requestId, JSON.stringify(out)], queryFn: () => rpc.admin.skills.approvePreview({ requestId: item.requestId, scope: out }), enabled: !empty })
  const approve = useMutation({ mutationFn: () => rpc.admin.skills.approve({ requestId: item.requestId, scope: out, mandatory }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['admin'] }); onClose() } })
  const who = preview.data?.requesterName ?? item.requesterName
  const gone = preview.data?.unassignBots ?? []
  return (
    <Dialog labelId={id} title={<Title verb="Duyệt" name={item.name} />} sub={`${item.requesterName} đề xuất ${dm(item.createdAt)}. ${item.requesterName} được ghi là tác giả; từ khi duyệt, chỉ quản trị sửa.`} busy={approve.isPending} onClose={onClose}
      end={<>
        <button type="button" className="adm-ghost" disabled={approve.isPending} onClick={onClose}>Huỷ</button>
        <button type="button" className="btn-primary" disabled={empty || approve.isPending} onClick={() => approve.mutate()}>Duyệt</button>
      </>}>
      <pre className="adm-pre">{body.data?.body ?? (body.isError ? 'Không đọc được nội dung.' : 'Đang tải…')}</pre>
      <ScopePicker value={scope} onChange={setScope} departments={departments} spaces={spaces} />
      {empty && <p className="form-error small" role="alert">Tích ít nhất một phòng ban hoặc space, hoặc chọn Toàn công ty.</p>}
      <div className="adm-row-box">
        <span className="adm-li-t"><b id={`${id}-m`}>Bắt buộc</b><span className="adm-faint">Mọi bot trong phạm vi luôn dùng skill này, chủ bot không gỡ được.</span></span>
        <input type="checkbox" className="switch" aria-labelledby={`${id}-m`} checked={mandatory} onChange={(e) => setMandatory(e.target.checked)} />
      </div>
      {!empty && (
        <div className="adm-after" aria-live="polite">
          <b>Sau khi duyệt</b>
          <span>{` ${who} không còn bản cá nhân; skill thành skill công ty, ${who} ghi là tác giả.`}</span>
          {gone.length > 0 && <span>{` ${gone.map((b) => b.name).join(', ')} ngoài phạm vi, sẽ bị gỡ gán.`}</span>}
        </div>
      )}
      {approve.error && <p className="form-error" role="alert">{(approve.error as Error).message}</p>}
    </Dialog>
  )
}

/** Hộp lý do từ chối dùng chung (skill, plugin, nguồn API): lý do bắt buộc tối đa 500 ký tự; nút Từ chối là nút đỏ đặc. */
export function ReasonDialog({ title, sub, onClose, onReject, note, after }: { title: React.ReactNode; sub: string; onClose: () => void; onReject: (reason: string) => Promise<unknown>; note?: string; after?: string }) {
  const qc = useQueryClient()
  const id = useId()
  const [reason, setReason] = useState('')
  const reject = useMutation({ mutationFn: () => onReject(reason.trim()), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['admin'] }); onClose() } })
  return (
    <Dialog labelId={id} title={title} sub={sub} busy={reject.isPending} onClose={onClose}
      end={<>
        <button type="button" className="adm-ghost" disabled={reject.isPending} onClick={onClose}>Huỷ</button>
        <button type="button" className="btn-danger" disabled={!reason.trim() || reject.isPending} onClick={() => reject.mutate()}>Từ chối</button>
      </>}>
      <div className="adm-form">
        <label htmlFor={`${id}-r`}>Lý do<span className="adm-faint"> · bắt buộc</span></label>
        <textarea id={`${id}-r`} value={reason} maxLength={500} rows={4} autoFocus onChange={(e) => setReason(e.target.value)} />
        {note && <p className="adm-note">{note}</p>}
      </div>
      {after && <div className="adm-after">{after}</div>}
      {reject.error && <p className="form-error" role="alert">{(reject.error as Error).message}</p>}
    </Dialog>
  )
}

/** Hộp Từ chối skill (admin-tu-choi-*, dt-tu-choi-*). */
export function RejectDialog({ item, onClose }: { item: PendingSkill; onClose: () => void }) {
  const rpc = useRpc()
  const who = item.requesterName
  const bots = item.bots.map((b) => b.name).join(', ')
  return (
    <ReasonDialog title={<Title verb="Từ chối" name={item.name} />} sub={`${who} đề xuất ${dm(item.createdAt)}`} onClose={onClose}
      onReject={(reason) => rpc.admin.skills.reject({ requestId: item.requestId, reason })}
      note={`${who} thấy lý do này ở Skills và Kết nối → Skills của tôi, sửa skill rồi đề xuất lại được.`}
      after={bots ? `Skill vẫn là skill cá nhân của ${who}, ${bots} vẫn dùng như trước.` : `Skill vẫn là skill cá nhân của ${who}.`} />
  )
}

/** Trình sửa skill công ty (skill mới hoặc sửa): tên, mô tả, thân, phạm vi, Bắt buộc; Lưu trữ, Huỷ, Lưu. */
export function OrgSkillEditor({ skill, departments, spaces, onClose }: { skill: OrgSkill | null; departments: Dept[]; spaces: SpaceItem[]; onClose: () => void }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const id = useId()
  const [name, setName] = useState(skill?.name ?? '')
  const [description, setDescription] = useState(skill?.description ?? '')
  const [text, setText] = useState<string | null>(skill ? null : '')
  const [scope, setScope] = useState<OrgScope>(skill?.scope ?? ALL)
  const [mandatory, setMandatory] = useState(skill?.mandatory ?? false)
  const [touched, setTouched] = useState(false)
  const loaded = useQuery({ queryKey: ['admin', 'skill-read', skill?.id], queryFn: () => rpc.admin.skills.read({ id: skill!.id }), enabled: !!skill })
  const body = text ?? loaded.data?.body ?? ''
  const err = !NAME.test(name.trim()) || name.trim().length > 64 ? 'Tên chỉ gồm chữ thường, số và dấu gạch ngang, tối đa 64 ký tự.'
    : !description.trim() ? 'Viết một dòng mô tả để bot biết khi nào dùng skill.'
      : !body.trim() ? 'Nội dung skill chưa có gì.'
        : scopeEmpty(scope) ? 'Tích ít nhất một phòng ban hoặc space, hoặc chọn Toàn công ty.' : null
  const done = () => { void qc.invalidateQueries({ queryKey: ['admin'] }); onClose() }
  const save = useMutation({ mutationFn: () => rpc.admin.skills.save({ id: skill?.id, name: name.trim(), description: description.trim(), body, scope: scopeOut(scope), mandatory }), onSuccess: done })
  const archive = useMutation({ mutationFn: () => rpc.admin.skills.archive({ id: skill!.id }), onSuccess: done })
  const busy = save.isPending || archive.isPending
  return (
    <Dialog labelId={id} title={skill ? <Title verb="Sửa" name={skill.name} /> : 'Skill công ty mới'} sub={skill ? `Tác giả ${skill.authorName ?? 'không rõ'}; chỉ quản trị sửa.` : undefined} busy={busy} onClose={onClose}
      end={<>
        {skill && <button type="button" className="adm-ghost danger" disabled={busy} onClick={() => archive.mutate()}>Lưu trữ</button>}
        <span className="adm-spacer" />
        <button type="button" className="adm-ghost" disabled={busy} onClick={onClose}>Huỷ</button>
        <button type="button" className="btn-primary" disabled={busy} onClick={() => { setTouched(true); if (!err) save.mutate() }}>Lưu</button>
      </>}>
      <div className="adm-form">
        <label htmlFor={`${id}-n`}>Tên</label>
        <input id={`${id}-n`} className="mono" value={name} maxLength={64} spellCheck={false} autoComplete="off" onChange={(e) => setName(e.target.value)} />
        <label htmlFor={`${id}-d`}>Mô tả</label>
        <input id={`${id}-d`} value={description} maxLength={300} onChange={(e) => setDescription(e.target.value)} />
        <label htmlFor={`${id}-b`}>Nội dung</label>
        <textarea id={`${id}-b`} className="mono" rows={9} value={body} maxLength={20_000} spellCheck={false} onChange={(e) => setText(e.target.value)} />
      </div>
      <ScopePicker value={scope} onChange={setScope} departments={departments} spaces={spaces} />
      <div className="adm-row-box">
        <span className="adm-li-t"><b id={`${id}-m`}>Bắt buộc</b><span className="adm-faint">Mọi bot trong phạm vi luôn dùng skill này, chủ bot không gỡ được.</span></span>
        <input type="checkbox" className="switch" aria-labelledby={`${id}-m`} checked={mandatory} onChange={(e) => setMandatory(e.target.checked)} />
      </div>
      {touched && err && <p className="form-error" role="alert">{err}</p>}
      {(save.error || archive.error) && <p className="form-error" role="alert">{((save.error ?? archive.error) as Error).message}</p>}
    </Dialog>
  )
}

export const botsLine = (item: PendingSkill) => item.bots.map((b) => <span key={b.id} className="adm-bot"><Mascot id={b.mascot} size={18} />{b.name}</span>)
