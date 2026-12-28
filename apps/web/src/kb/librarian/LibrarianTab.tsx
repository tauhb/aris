// apps/web/src/kb/librarian/LibrarianTab.tsx
// NC6b: tab "Thủ thư" (bản vẽ artboard 2, 9, DtThuThu): công tắc, người phụ trách, Chưng cất ngay, lần chạy gần nhất, đề xuất chờ,
// vấn đề lint (lọc, bỏ qua, mở nguồn/trang), review tuần, chủ đề đã xoá.
import { LINT_LABELS, LintKind, type LibrarianRun } from '@aris/contracts'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { adminKbPath, kbLibPath, kbPath, navigate } from '../../lib/route.ts'
import { useRpc } from '../../lib/rpc.ts'
import { fmtDayTime } from '../../lib/time.ts'
import { errText, type KbCollection } from '../types.ts'
import { libKey, STOPPED, weekLabel, type Issue } from './types.ts'

const n = (x: number) => x.toLocaleString('vi-VN')

function StewardPicker({ spaceId, current, onSave, busy }: { spaceId: string; current: string[]; onSave(ids: string[]): void; busy: boolean }) {
  const rpc = useRpc()
  const [open, setOpen] = useState(false)
  const [pick, setPick] = useState<string[]>(current)
  const members = useQuery({ queryKey: ['space-members', spaceId], queryFn: () => rpc.spaces.members({ spaceId }), enabled: open })
  if (!open) return <button type="button" className="cmp-btn sm" onClick={() => { setPick(current); setOpen(true) }}>Đổi người phụ trách</button>
  return (
    <fieldset className="lib-stewards">
      <legend>Người phụ trách nhận review tuần</legend>
      {(members.data ?? []).map((m) => <label key={m.userId} className="adm-check"><input type="checkbox" checked={pick.includes(m.userId)} onChange={(e) => setPick(e.target.checked ? [...pick, m.userId] : pick.filter((x) => x !== m.userId))} />{m.name}</label>)}
      <div className="lib-actions"><button type="button" className="btn-primary" disabled={busy} onClick={() => { onSave(pick); setOpen(false) }}>Lưu</button><button type="button" className="cmp-btn sm" onClick={() => setOpen(false)}>Huỷ</button></div>
    </fieldset>
  )
}

function RunLine({ run }: { run: LibrarianRun }) {
  return (
    <div className="lib-run">
      <div>{fmtDayTime(new Date(run.startedAt))} · {run.pagesCreated} trang mới · {run.pagesUpdated} cập nhật · {run.proposals} đề xuất</div>
      <div className="muted">{n(run.tokensIn)} token vào · {n(run.tokensOut)} token ra</div>
      {run.stopped && <p className="lib-warn" role="status">{STOPPED[run.stopped]}</p>}
      {run.skipped.length > 0 && <ul className="lib-skip">{run.skipped.map((s) => <li key={s.topic}>Bỏ qua "{s.topic}": {s.why}</li>)}</ul>}
    </div>
  )
}

export function LibrarianTab({ collection: c, admin = false }: { collection: KbCollection; admin?: boolean }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const id = useId()
  const refresh = () => qc.invalidateQueries({ queryKey: ['kb-lib', c.id] })
  const st = useQuery({ queryKey: libKey(c.id, 'state'), queryFn: () => rpc.kb.librarian.get({ collectionId: c.id }) })
  const props = useQuery({ queryKey: libKey(c.id, 'proposals'), queryFn: () => rpc.kb.librarian.proposals({ collectionId: c.id }) })
  const issues = useQuery({ queryKey: libKey(c.id, 'issues'), queryFn: () => rpc.kb.librarian.issues({ collectionId: c.id }) })
  const reviews = useQuery({ queryKey: libKey(c.id, 'reviews'), queryFn: () => rpc.kb.librarian.reviews({ collectionId: c.id }) })
  const status = useQuery({ queryKey: ['kb-status'], queryFn: () => rpc.kb.status({}) })
  const isAdmin = !!status.data?.isAdmin
  const [kind, setKind] = useState<LintKind | ''>('')
  const set = useMutation({ mutationFn: (v: { enabled?: boolean; stewards?: string[] }) => rpc.kb.librarian.set({ collectionId: c.id, ...v }), onSuccess: refresh })
  const run = useMutation({ mutationFn: () => rpc.kb.librarian.runNow({ collectionId: c.id }), onSuccess: refresh })
  const dismiss = useMutation({ mutationFn: (issueId: string) => rpc.kb.librarian.dismissIssue({ id: issueId }), onSuccess: refresh })
  const restore = useMutation({ mutationFn: (topicKey: string) => rpc.kb.librarian.restoreTopic({ collectionId: c.id, topicKey }), onSuccess: refresh })
  const s = st.data
  if (st.isError) return <div className="kb-load-err" role="alert"><span>{errText(st.error)}</span><button type="button" className="cmp-btn sm" onClick={() => void st.refetch()}>Thử lại</button></div>
  if (!s) return <p className="muted">Đang tải…</p>
  const openRef = (r: Issue['refs'][number]) => navigate(r.kind === 'page' ? kbLibPath(c.id, { page: r.id, view: 'read' }, admin) : admin ? adminKbPath({ collectionId: c.id, sourceId: r.id }) : kbPath({ collectionId: c.id, sourceId: r.id }))
  const shown = (issues.data ?? []).filter((i) => !kind || i.kind === kind)
  return (
    <div className="lib-tab">
      <section className="lib-card">
        <div className="lib-row">
          <div>
            <div id={`${id}-sw`} className="lib-h">Tự viết trang wiki mỗi đêm</div>
            <p id={`${id}-d`} className="muted">Mỗi đêm Thủ thư đọc nguồn mới hoặc đã đổi rồi viết lại trang, có chú thích về nguồn gốc. Dùng model phụ của công ty, tối đa 9 lần gọi mỗi đêm.</p>
            {!s.hasHelper && <p className="lib-warn">{isAdmin ? 'Chọn model phụ ở Cài đặt → Model để Thủ thư chạy' : 'Nhờ admin công ty chọn model phụ'}</p>}
          </div>
          <input type="checkbox" className="switch" role="switch" aria-labelledby={`${id}-sw`} aria-describedby={`${id}-d`} checked={s.enabled}
            disabled={!s.canManage || (!s.hasHelper && !s.enabled) || set.isPending} onChange={(e) => set.mutate({ enabled: e.target.checked })} />
        </div>
        {set.error && <p className="form-error" role="alert">{errText(set.error)}</p>}
        {s.scope === 'space' && <p className="muted">Người phụ trách: {s.stewards.length ? s.stewards.map((x) => x.name).join(', ') : 'người tạo bộ'}</p>}
        {s.canManage && s.scope === 'space' && c.spaceId && <StewardPicker spaceId={c.spaceId} current={s.stewards.map((x) => x.userId)} busy={set.isPending} onSave={(ids) => set.mutate({ stewards: ids })} />}
        {s.canWrite && s.enabled && (
          <div className="lib-actions">
            <button type="button" className="btn-primary" disabled={run.isPending || s.running} onClick={() => { run.reset(); run.mutate() }}>{s.running ? 'Đang chạy…' : 'Chưng cất ngay'}</button>
            {run.isSuccess && <span className="muted" role="status">Đã xếp lượt, Thủ thư chạy trong vài phút.</span>}
            {run.error && <span className="form-error" role="alert">{errText(run.error)}</span>}
          </div>
        )}
      </section>

      <section className="lib-card" aria-labelledby={`${id}-run`}>
        <h3 id={`${id}-run`} className="lib-h">Lần chạy gần nhất</h3>
        {s.lastRun ? <RunLine run={s.lastRun} /> : <p className="muted">Thủ thư chưa chạy.</p>}
      </section>

      <section className="lib-card" aria-labelledby={`${id}-pp`}>
        <h3 id={`${id}-pp`} className="lib-h">Đề xuất chờ duyệt <span className="sc-n">{props.data?.length ?? 0}</span></h3>
        {props.data?.length ? <ul className="lib-list">{props.data.map((p) => (
          <li key={p.id}><a href={kbLibPath(c.id, { page: p.pageId, view: 'proposal' }, admin)} onClick={(e) => { e.preventDefault(); navigate(kbLibPath(c.id, { page: p.pageId, view: 'proposal' }, admin)) }}>{p.pageTitle}</a>
            <span className="muted"> · {p.reason === 'conflict' ? 'trang bị sửa trong lúc Thủ thư viết' : 'nguồn đã đổi'}</span>
            <button type="button" className="cmp-btn sm" aria-label={`Xem và duyệt: ${p.pageTitle}`} onClick={() => navigate(kbLibPath(c.id, { page: p.pageId, view: 'proposal' }, admin))}>Xem và duyệt</button></li>
        ))}</ul> : <p className="muted">Không có đề xuất nào.</p>}
      </section>

      <section className="lib-card" aria-labelledby={`${id}-is`}>
        <div className="lib-row">
          <h3 id={`${id}-is`} className="lib-h">Vấn đề cần xem <span className="sc-n">{issues.data?.length ?? 0}</span></h3>
          <select aria-label="Lọc vấn đề" value={kind} onChange={(e) => setKind(e.target.value as LintKind | '')}>
            <option value="">Tất cả</option>
            {LintKind.options.map((k) => <option key={k} value={k}>{LINT_LABELS[k]}</option>)}
          </select>
        </div>
        {shown.length ? <ul className="lib-list">{shown.map((i) => (
          <li key={i.id} className="lib-issue">
            <div><span className={`lib-kind k-${i.kind}`}>{LINT_LABELS[i.kind]}</span>{i.detail && <> · {i.detail}</>}</div>
            <div className="lib-refs">{i.refs.map((r) => r.title
              ? <button key={r.id} type="button" className="lib-link" onClick={() => openRef(r)}>{r.title}</button>
              : <span key={r.id} className="muted">Nguồn đã xoá</span>)}</div>
            {s.canWrite && <button type="button" className="cmp-btn sm" aria-label={`Bỏ qua: ${LINT_LABELS[i.kind]}${i.detail ? ` ${i.detail}` : ''}`} disabled={dismiss.isPending} onClick={() => { dismiss.reset(); dismiss.mutate(i.id) }}>Bỏ qua</button>}
          </li>
        ))}</ul> : <p className="muted">{issues.data?.length ? 'Không có vấn đề loại này.' : 'Kho đang ổn, chưa có vấn đề nào.'}</p>}
        {dismiss.error && <p className="form-error" role="alert">{errText(dismiss.error)}</p>}
      </section>

      <section className="lib-card" aria-labelledby={`${id}-rv`}>
        <h3 id={`${id}-rv`} className="lib-h">Review tuần</h3>
        {reviews.data?.length ? <ul className="lib-list">{reviews.data.map((r) => (
          <li key={r.id}><a href={kbLibPath(c.id, { review: r.id }, admin)} onClick={(e) => { e.preventDefault(); navigate(kbLibPath(c.id, { review: r.id }, admin)) }}>{weekLabel(r.week)}</a></li>
        ))}</ul> : <p className="muted">Review đầu tiên gửi sáng thứ Hai.</p>}
      </section>

      {s.dismissedTopics.length > 0 && (
        <section className="lib-card" aria-labelledby={`${id}-dt`}>
          <h3 id={`${id}-dt`} className="lib-h">Chủ đề đã xoá</h3>
          <p className="muted">Thủ thư không viết lại các chủ đề này.</p>
          {restore.error && <p className="form-error" role="alert">{errText(restore.error)}</p>}
          <ul className="lib-list">{s.dismissedTopics.map((t) => (
            <li key={t}><span>{t}</span>{s.canWrite && <button type="button" className="cmp-btn sm" aria-label={`Khôi phục chủ đề ${t}`} disabled={restore.isPending} onClick={() => { restore.reset(); restore.mutate(t) }}>Khôi phục</button>}</li>
          ))}</ul>
        </section>
      )}
    </div>
  )
}
