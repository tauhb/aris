import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Avatar } from '../components/Avatar.tsx'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { SKILL_SOURCE_LABEL } from '../lib/skills.ts'
import { useRpc } from '../lib/rpc.ts'
import { ScopePicker, scopeEmpty, scopeOut } from './ScopePicker.tsx'
import { Dialog, ReadDialog } from './SkillReview.tsx'
import { TransferBot } from './TransferBot.tsx'
import { KIND_ICON, type OrgScope, type PeopleBot, type PeopleConn, type PeopleSkill } from './util.ts'

type Tab = 'skill' | 'conn' | 'bot'
const ALL: OrgScope = { all: true, spaceIds: [], departmentIds: [] }
const STATUS: Record<PeopleConn['status'], string> = { ok: 'Hoạt động', needs_reauth: 'Cần nối lại', revoked: 'Đã thu hồi' }

function Promote({ skill, onClose }: { skill: PeopleSkill; onClose: () => void }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const depts = useQuery({ queryKey: ['admin', 'departments'], queryFn: () => rpc.admin.departments.list({}) })
  const spaces = useQuery({ queryKey: ['admin', 'spaces'], queryFn: () => rpc.admin.spaces.list({}) })
  const [scope, setScope] = useState<OrgScope>(ALL)
  const [mandatory, setMandatory] = useState(false)
  const go = useMutation({ mutationFn: () => rpc.admin.skills.promote({ skillId: skill.id, scope: scopeOut(scope), mandatory }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['admin'] }); onClose() } })
  const empty = scopeEmpty(scope)
  const labelId = `promote-${skill.id}`
  return (
    <Dialog labelId={labelId} title={<>{'Nâng '}<span className="mono">{skill.name}</span>{' lên công ty'}</>} sub={`${skill.ownerName} không còn bản cá nhân; skill thành skill công ty, ${skill.ownerName} ghi là tác giả.`} busy={go.isPending} onClose={onClose}
      end={<>
        <button type="button" className="adm-ghost" disabled={go.isPending} onClick={onClose}>Huỷ</button>
        <button type="button" className="btn-primary" disabled={empty || go.isPending} onClick={() => go.mutate()}>Nâng lên công ty</button>
      </>}>
      <ScopePicker value={scope} onChange={setScope} departments={depts.data ?? []} spaces={spaces.data ?? []} />
      {empty && <p className="form-error small" role="alert">Tích ít nhất một phòng ban hoặc space, hoặc chọn Toàn công ty.</p>}
      <div className="adm-row-box">
        <span className="adm-li-t"><b id={`${labelId}-m`}>Bắt buộc</b><span className="adm-faint">Mọi bot trong phạm vi luôn dùng skill này, chủ bot không gỡ được.</span></span>
        <input type="checkbox" className="switch" aria-labelledby={`${labelId}-m`} checked={mandatory} onChange={(e) => setMandatory(e.target.checked)} />
      </div>
      {go.error && <p className="form-error" role="alert">{(go.error as Error).message}</p>}
    </Dialog>
  )
}

const botsOf = (bots: Array<{ id: string; name: string; mascot: string }>) => bots.length === 0 ? <span className="adm-faint">Chưa bot nào</span> : bots.map((b) => <span key={b.id} className="adm-bot"><Mascot id={b.mascot} size={18} />{b.name}</span>)

/** B5e Đồ của nhân sự: tab Skill, Kết nối, Bot. */
export function PeopleStuff() {
  const rpc = useRpc()
  const qc = useQueryClient()
  const [tab, setTab] = useState<Tab>('skill')
  const [userId, setUserId] = useState('')
  const [source, setSource] = useState('')
  const [appKey, setAppKey] = useState('')
  const [spaceId, setSpaceId] = useState('')
  const [q, setQ] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [dlg, setDlg] = useState<null | { kind: 'read'; s: PeopleSkill } | { kind: 'promote'; s: PeopleSkill } | { kind: 'revoke'; c: PeopleConn } | { kind: 'transfer'; b: PeopleBot }>(null)
  const members = useQuery({ queryKey: ['admin', 'members'], queryFn: () => rpc.admin.members.list({}) })
  const depts = useQuery({ queryKey: ['admin', 'departments'], queryFn: () => rpc.admin.departments.list({}) })
  const policies = useQuery({ queryKey: ['admin', 'policies'], queryFn: () => rpc.admin.policies.list({}) })
  const spaces = useQuery({ queryKey: ['admin', 'spaces'], queryFn: () => rpc.admin.spaces.list({}) })
  const u = userId || undefined
  const skills = useQuery({ queryKey: ['admin', 'people-skills', userId, q], queryFn: () => rpc.admin.people.skills({ userId: u, q: q.trim() || undefined }) })
  const conns = useQuery({ queryKey: ['admin', 'people-conns', userId, appKey], queryFn: () => rpc.admin.people.connections({ userId: u, appKey: appKey || undefined }) })
  const bots = useQuery({ queryKey: ['admin', 'people-bots', userId, spaceId], queryFn: () => rpc.admin.people.bots({ userId: u, spaceId: spaceId || undefined }) })
  const done = () => { setError(null); void qc.invalidateQueries({ queryKey: ['admin'] }) }
  const fail = (e: unknown) => setError((e as Error).message)
  const setSkillOff = useMutation({ mutationFn: (i: { id: string; disabled: boolean }) => rpc.admin.skills.setDisabled(i), onSuccess: done, onError: fail })
  const setConnOff = useMutation({ mutationFn: (i: { id: string; disabled: boolean }) => rpc.admin.connections.setDisabled(i), onSuccess: done, onError: fail })
  const revoke = useMutation({ mutationFn: (id: string) => rpc.admin.connections.revoke({ id }), onSuccess: () => { done(); setDlg(null) }, onError: fail })
  const low = q.trim().toLowerCase()
  const skillRows = (skills.data ?? []).filter((s) => !source || s.source === source)
  const connRows = (conns.data ?? []).filter((c) => !low || `${c.account} ${c.label} ${c.ownerName}`.toLowerCase().includes(low))
  const botRows = (bots.data ?? []).filter((b) => !low || `${b.name} ${b.ownerName}`.toLowerCase().includes(low))
  const tabBtn = (k: Tab, text: string, n?: number) => (
    <button type="button" role="tab" aria-selected={tab === k} onClick={() => { setTab(k); setQ('') }}>{text}{n === undefined ? null : <span className="adm-faint"> {n}</span>}</button>
  )
  const person = (id: string, name: string) => <span className="adm-person"><Avatar id={id} name={name} />{name}</span>
  const sel = (label: string, value: string, set: (v: string) => void, options: Array<[string, string]>) => (
    <label className="adm-filter"><span>{label}</span>
      <select value={value} onChange={(e) => set(e.target.value)} aria-label={label}><option value="">Tất cả</option>{options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
    </label>
  )
  return (
    <>
      <div className="adm-head"><div><h1 className="adm-h">Đồ của nhân sự</h1><p className="adm-sub">Skill, kết nối và bot nhân sự tự tạo. Bạn đọc được nội dung skill, không thấy token.</p></div></div>
      <div className="adm-tabs" role="tablist" aria-label="Đồ của nhân sự">
        {tabBtn('skill', 'Skill', skills.data?.length)}{tabBtn('conn', 'Kết nối', conns.data?.length)}{tabBtn('bot', 'Bot', bots.data?.length)}
      </div>
      <div className="adm-filters">
        {sel('Người', userId, setUserId, (members.data ?? []).map((m) => [m.userId, m.name]))}
        {tab === 'skill' && sel('Nguồn', source, setSource, (['bot', 'taught', 'manual', 'github'] as const).map((k) => [k, SKILL_SOURCE_LABEL[k]]))}
        {tab === 'conn' && sel('App', appKey, setAppKey, (policies.data ?? []).map((p) => [p.appKey, p.label]))}
        {tab === 'bot' && sel('Space', spaceId, setSpaceId, (spaces.data ?? []).map((s) => [s.id, s.name]))}
        <label className="adm-search"><Icon name="search" /><input value={q} placeholder={tab === 'skill' ? 'Tìm skill' : tab === 'conn' ? 'Tìm tài khoản' : 'Tìm bot'} aria-label={tab === 'skill' ? 'Tìm skill' : tab === 'conn' ? 'Tìm tài khoản' : 'Tìm bot'} onChange={(e) => setQ(e.target.value)} /></label>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <section className="adm-card">
        {tab === 'skill' && (skills.isPending ? <p className="adm-empty">Đang tải…</p> : skillRows.length === 0 ? <p className="adm-empty">Không có skill nào khớp.</p> : (
          <table className="adm-table adm-stuff">
            <thead><tr><th>Skill</th><th>Chủ</th><th>Nguồn · phạm vi</th><th>Bot dùng</th><th /></tr></thead>
            <tbody>
              {skillRows.map((s) => (
                <tr key={s.id} className={s.disabled ? 'is-off' : undefined}>
                  <td><span className="adm-li-t"><span className="mono">{s.name}</span>{s.pending && <span className="adm-faint adm-warn">Chờ duyệt công ty</span>}{s.disabled && <span className="adm-faint">Đã tắt</span>}</span></td>
                  <td>{person(s.ownerId, s.ownerName)}</td>
                  <td>{`${SKILL_SOURCE_LABEL[s.source]} · ${s.scopeText}`}</td>
                  <td><span className="adm-botsline">{botsOf(s.bots)}</span></td>
                  <td className="r"><span className="adm-acts">
                    <button type="button" className="adm-ghost sm" aria-label={`Đọc ${s.name}`} onClick={() => setDlg({ kind: 'read', s })}>Đọc</button>
                    {!s.disabled && s.ownerKind === 'user' && <button type="button" className="adm-ghost sm" aria-label={`Nâng ${s.name} lên công ty`} onClick={() => setDlg({ kind: 'promote', s })}>Nâng lên công ty</button>}
                    {s.disabled
                      ? <button type="button" className="adm-ghost sm" aria-label={`Bật lại ${s.name}`} disabled={setSkillOff.isPending} onClick={() => setSkillOff.mutate({ id: s.id, disabled: false })}>Bật lại</button>
                      : <button type="button" className="adm-ghost sm danger" aria-label={`Tắt ${s.name}`} disabled={setSkillOff.isPending} onClick={() => setSkillOff.mutate({ id: s.id, disabled: true })}>Tắt</button>}
                  </span></td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}
        {tab === 'conn' && (conns.isPending ? <p className="adm-empty">Đang tải…</p> : connRows.length === 0 ? <p className="adm-empty">Không có kết nối nào khớp.</p> : (
          <table className="adm-table adm-stuff adm-stack-m">
            <thead><tr><th>Kết nối</th><th>Chủ</th><th>Trạng thái</th><th /></tr></thead>
            <tbody>
              {connRows.map((c) => {
                const state = c.disabled ? 'Đã tắt' : STATUS[c.status]
                return (
                  <tr key={c.id} className={c.disabled ? 'is-off' : undefined}>
                    <td><span className="adm-person"><span className="adm-ic"><Icon name={KIND_ICON[c.kind]} /></span><span className="adm-li-t"><b>{c.label}</b><span className="adm-faint">{c.account}{c.shared ? ' · dùng chung' : ''}</span></span></span></td>
                    <td>{person(c.ownerId, c.ownerName)}</td>
                    <td><span className="adm-li-t"><span className={c.status === 'needs_reauth' && !c.disabled ? 'adm-warn' : undefined}>{state}</span>{c.note && <span className="adm-faint">{c.note}</span>}</span></td>
                    <td className="r"><span className="adm-acts">
                      {c.status !== 'revoked' && (c.disabled
                        ? <button type="button" className="adm-ghost sm" aria-label={`Bật lại ${c.label} của ${c.ownerName}`} disabled={setConnOff.isPending} onClick={() => setConnOff.mutate({ id: c.id, disabled: false })}>Bật lại</button>
                        : <button type="button" className="adm-ghost sm" aria-label={`Tắt ${c.label} của ${c.ownerName}`} disabled={setConnOff.isPending} onClick={() => setConnOff.mutate({ id: c.id, disabled: true })}>Tắt</button>)}
                      {c.status !== 'revoked' && <button type="button" className="adm-ghost sm danger" aria-label={`Thu hồi ${c.label} của ${c.ownerName}`} onClick={() => setDlg({ kind: 'revoke', c })}>Thu hồi</button>}
                    </span></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        ))}
        {tab === 'bot' && (bots.isPending ? <p className="adm-empty">Đang tải…</p> : botRows.length === 0 ? <p className="adm-empty">Không có bot nào khớp.</p> : (
          <table className="adm-table adm-stuff">
            <thead><tr><th>Bot</th><th>Space</th><th>Chủ</th><th className="r">Skill</th><th className="r">Kết nối</th><th /></tr></thead>
            <tbody>
              {botRows.map((b) => (
                <tr key={b.id}>
                  <td><span className="adm-person"><Mascot id={b.mascot} size={28} /><b>{b.name}</b></span></td>
                  <td>{b.spaceName}</td>
                  <td>{person(b.ownerId, b.ownerName)}</td>
                  <td className="r">{b.skills}</td>
                  <td className="r">{b.connections}</td>
                  <td className="r"><button type="button" className="adm-ghost sm" aria-label={`Chuyển chủ ${b.name}`} onClick={() => setDlg({ kind: 'transfer', b })}>Chuyển chủ</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}
      </section>
      <p className="adm-note">
        {tab === 'skill' && 'Tắt: mọi bot thôi dùng skill, chủ vẫn thấy và sửa được. Nâng lên công ty mở hộp chọn phạm vi như khi duyệt đề xuất.'}
        {tab === 'conn' && 'Tắt: bot thôi dùng kết nối, chủ vẫn thấy. Thu hồi huỷ token ở nhà cung cấp; bot được gán chuyển sang kết nối chung nếu có.'}
        {tab === 'bot' && 'Chuyển chủ gỡ kết nối và skill cá nhân của chủ cũ khỏi bot; skill công ty, kết nối chung và lịch việc giữ nguyên.'}
      </p>
      {dlg?.kind === 'read' && <ReadDialog skillId={dlg.s.id} name={dlg.s.name} onClose={() => setDlg(null)} />}
      {dlg?.kind === 'promote' && <Promote skill={dlg.s} onClose={() => setDlg(null)} />}
      {dlg?.kind === 'transfer' && <TransferBot bot={dlg.b} members={members.data ?? []} departments={depts.data ?? []} onClose={() => setDlg(null)} />}
      {dlg?.kind === 'revoke' && (
        <Dialog labelId="revoke-conn" title="Thu hồi kết nối" busy={revoke.isPending} onClose={() => setDlg(null)}
          end={<>
            <button type="button" className="adm-ghost" disabled={revoke.isPending} onClick={() => setDlg(null)}>Huỷ</button>
            <button type="button" className="btn-danger" disabled={revoke.isPending} onClick={() => revoke.mutate(dlg.c.id)}>Thu hồi</button>
          </>}>
          <p>{`Thu hồi ${dlg.c.label} của ${dlg.c.ownerName}? Kết nối bị huỷ phía nhà cung cấp, ${dlg.c.ownerName} phải nối lại nếu được phép.`}</p>
        </Dialog>
      )}
    </>
  )
}
