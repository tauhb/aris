import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Avatar } from '../components/Avatar.tsx'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { ApproveDialog, OrgSkillEditor, ReadDialog, RejectDialog, botsLine } from './SkillReview.tsx'
import { LIVE_MS, type OrgSkill, type PendingSkill, dm } from './util.ts'

type Tab = 'using' | 'pending' | 'rejected'
type Dlg = { kind: 'approve' | 'reject' | 'read'; item: PendingSkill } | { kind: 'edit'; skill: OrgSkill | null } | null

/** B5c Skill công ty: tab Đang dùng / Chờ duyệt / Đã từ chối. */
export function OrgSkills({ org }: { org: string }) {
  const rpc = useRpc()
  const skills = useQuery({ queryKey: ['admin', 'skills'], queryFn: () => rpc.admin.skills.list({}), refetchInterval: LIVE_MS })
  const depts = useQuery({ queryKey: ['admin', 'departments'], queryFn: () => rpc.admin.departments.list({}) })
  const spaces = useQuery({ queryKey: ['admin', 'spaces'], queryFn: () => rpc.admin.spaces.list({}) })
  const [tab, setTab] = useState<Tab>('using')
  const [dlg, setDlg] = useState<Dlg>(null)
  const org$ = skills.data?.org ?? []
  const pending = skills.data?.pending ?? []
  const tabBtn = (k: Tab, text: string, n?: number) => (
    <button type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{text}{n === undefined ? null : <span className="adm-faint"> {n}</span>}</button>
  )
  return (
    <>
      <div className="adm-head">
        <div><h1 className="adm-h">Skill công ty</h1><p className="adm-sub">{`Skill dùng chung cho bot của ${org}, giới hạn theo phòng ban và space`}</p></div>
        <button type="button" className={tab === 'using' ? 'btn-primary' : 'adm-line'} onClick={() => setDlg({ kind: 'edit', skill: null })}><Icon name="plus" />Skill công ty mới</button>
      </div>
      <div className="adm-tabs" role="tablist" aria-label="Skill công ty">
        {tabBtn('using', 'Đang dùng', org$.length)}{tabBtn('pending', 'Chờ duyệt', pending.length)}{tabBtn('rejected', 'Đã từ chối')}
      </div>
      {skills.isError && <p className="form-error" role="alert">{(skills.error as Error).message}</p>}
      {tab === 'using' && (
        <section className="adm-card">
          {skills.isPending ? <p className="adm-empty">Đang tải…</p> : org$.length === 0 ? <p className="adm-empty">Công ty chưa có skill nào. Duyệt đề xuất của nhân sự hoặc tạo skill công ty mới.</p> : (
            <table className="adm-table adm-skills">
              <thead><tr><th>Tên</th><th>Nguồn</th><th>Phạm vi</th><th>Tác giả</th><th className="r">Bot</th><th>Cập nhật</th></tr></thead>
              <tbody>
                {org$.map((k) => (
                  <tr key={k.id} className={k.disabled ? 'is-off' : undefined}>
                    <td><button type="button" className="adm-rowbtn" onClick={() => setDlg({ kind: 'edit', skill: k })}><span className="mono">{k.name}</span><span className="adm-faint">{k.disabled ? 'Đã tắt · ' : ''}{k.description}</span></button></td>
                    <td>{k.mandatory ? <b className="adm-src">Bắt buộc <Icon name="lock" /></b> : <b className="adm-src">Công ty</b>}</td>
                    <td>{k.scopeText}</td>
                    <td>{k.authorName ?? '—'}</td>
                    <td className="r">{k.bots}</td>
                    <td>{dm(k.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
      {tab === 'pending' && (
        <>
          {skills.isPending ? <section className="adm-card"><p className="adm-empty">Đang tải…</p></section> : pending.length === 0 ? <section className="adm-card"><p className="adm-empty">Không có đề xuất nào chờ duyệt.</p></section> : pending.map((p) => (
            <section key={p.requestId} className="adm-card adm-pending">
              <div className="adm-li-t">
                <span className="mono adm-pname">{p.name}</span>
                <span className="adm-pdesc">{p.description}</span>
                <span className="adm-faint adm-pmeta"><Avatar id={p.requesterId} name={p.requesterName} /><b>{`${p.requesterName} đề xuất`}</b>{` · ${dm(p.createdAt)}`}{p.bots.length > 0 && <> · đang dùng ở {botsLine(p)}</>}</span>
              </div>
              <div className="adm-acts">
                <button type="button" className="adm-ghost" onClick={() => setDlg({ kind: 'read', item: p })}>Đọc nội dung</button>
                <button type="button" className="adm-ghost danger" onClick={() => setDlg({ kind: 'reject', item: p })}>Từ chối</button>
                <button type="button" className="adm-line" onClick={() => setDlg({ kind: 'approve', item: p })}>Duyệt</button>
              </div>
            </section>
          ))}
          <p className="adm-note">Duyệt thì skill chuyển hẳn thành skill công ty, người đề xuất ghi là tác giả.</p>
        </>
      )}
      {tab === 'rejected' && <section className="adm-card"><p className="adm-empty">Đề xuất bị từ chối hiện ở trang Skills và Kết nối của người đề xuất, kèm lý do. Người đó sửa rồi đề xuất lại được.</p></section>}
      {dlg?.kind === 'approve' && <ApproveDialog item={dlg.item} departments={depts.data ?? []} spaces={spaces.data ?? []} onClose={() => setDlg(null)} />}
      {dlg?.kind === 'reject' && <RejectDialog item={dlg.item} onClose={() => setDlg(null)} />}
      {dlg?.kind === 'read' && <ReadDialog skillId={dlg.item.skillId} name={dlg.item.name} onClose={() => setDlg(null)} />}
      {dlg?.kind === 'edit' && <OrgSkillEditor skill={dlg.skill} departments={depts.data ?? []} spaces={spaces.data ?? []} onClose={() => setDlg(null)} />}
    </>
  )
}
