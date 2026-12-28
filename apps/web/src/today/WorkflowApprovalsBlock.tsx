// NC19: khối "Workflow chờ bạn duyệt" ở trang Hôm nay (artboard 9): thẻ duyệt của bước wait.approval.
import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { WorkflowApprovalView, WorkflowWriteView } from '@aris/contracts/workflows'
import { navigate, workflowPath } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { isNetworkErr } from '../workflows/errors.ts'
import { errCode, runErrMsg } from '../workflows/format.ts'
import { allowOf, BatchApproval, pickedOf, rowName, SELS } from './BatchApproval.tsx'

const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false })
const ENGLISH_CONFLICT = 'conflict'
const TICK_MS = 30_000
const CLOSED_MSG = 'Thẻ này đã đóng (hết hạn, bị huỷ hoặc người khác đã quyết định). Chữ bạn soạn được giữ lại bên dưới để sao chép.'
const CLOSED_BATCH_MSG = 'Thẻ này đã đóng (hết hạn, bị huỷ hoặc người khác đã quyết định).'

/**
 * Đề xuất đang sửa theo `người:thẻ`: sống qua việc rời trang (đi Xem lần chạy rồi về) và qua lúc thẻ rời danh sách; khoá có mã người nên không lọt sang người khác
 * dùng chung trình duyệt. Lưu cả thẻ để thẻ đóng khi người dùng ở trang khác vẫn dựng được dòng báo. Xoá khi gửi thành công và khi đăng xuất.
 */
const DRAFTS = new Map<string, { a: WorkflowApprovalView; text: string }>()
const dk = (uid: string, id: string) => `${uid}:${id}`
export const clearApprovalDrafts = () => { DRAFTS.clear(); SELS.clear() }

/** "Còn 2 ngày 3 giờ", "Còn 5 giờ", "Còn 12 phút"; null khi đã quá hạn. */
export function timeLeft(expiresAt: string, now = Date.now()): string | null {
  const ms = new Date(expiresAt).getTime() - now
  if (ms <= 0) return null
  if (ms >= 86_400_000) {
    // Không làm tròn xuống: 71 giờ 59 phút là "2 ngày 23 giờ", không phải "2 ngày".
    let d = Math.floor(ms / 86_400_000)
    let h = Math.ceil((ms - d * 86_400_000) / 3_600_000)
    if (h >= 24) { d += 1; h = 0 }
    return h ? `Còn ${d} ngày ${h} giờ` : `Còn ${d} ngày`
  }
  if (ms >= 3_600_000) return `Còn ${Math.ceil(ms / 3_600_000)} giờ`
  return `Còn ${Math.max(1, Math.ceil(ms / 60_000))} phút`
}

/** "lúc 09:05" cùng ngày, "hôm qua lúc 09:05", xa hơn "ngày 28/11 lúc 09:05". */
function whenText(iso: string, now: number): string {
  const d = new Date(iso)
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((day(new Date(now)) - day(d)) / 86_400_000)
  if (diff <= 0) return `lúc ${hhmm(iso)}`
  if (diff === 1) return `hôm qua lúc ${hhmm(iso)}`
  return `ngày ${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')} lúc ${hhmm(iso)}`
}

/** Thẻ đã rời danh sách (hoặc quyết không được) nhưng còn lời báo, có thể kèm chữ người dùng đã soạn. */
type Ghost = { a: WorkflowApprovalView; msg: string; text?: string; /** Thẻ duyệt lô: các dòng người dùng đã bỏ mà chưa gửi. */ off?: number[]; /** Nhãn chip: thẻ đã đóng, đã gửi chưa xác nhận, hay không quyết được. */ chip?: string; /** Do thao tác vừa bấm của chính người dùng (được lấy tiêu điểm). */ own?: boolean }

const goRun = (href: string) => (e: { preventDefault(): void; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; button?: number }) => {
  if (e.metaKey || e.ctrlKey || e.shiftKey || (e.button ?? 0) !== 0) return
  e.preventDefault()
  navigate(href)
}

function RunLink({ a }: { a: WorkflowApprovalView }) {
  const href = workflowPath(a.workflowId, 'runs', a.runId)
  return <a className="text-act wfa-link" href={href} onClick={goRun(href)}>Xem lần chạy</a>
}

const TYPE_LABEL: Record<string, string> = { string: 'chữ', number: 'số', boolean: 'đúng/sai', null: 'rỗng', array: 'danh sách', object: 'đối tượng' }
const SHORT = 500
/** Ký tự điều khiển, bidi và độ rộng bằng 0 hiện thành ⟨U+202E⟩ để người duyệt thấy đúng thứ sẽ gửi (không bị đảo chiều hay giấu chữ). Xuống dòng và tab giữ nguyên. */
const HIDDEN = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u180E\u200B-\u200F\u2028-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\u{E0000}-\u{E007F}]/gu
export const visible = (v: string): string => v.replace(HIDDEN, (c) => `⟨U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}⟩`)

/** Giá trị đủ của một tham số; dài hơn 500 ký tự thì thu gọn kèm "xem đủ". Luôn là chữ thuần (React không dựng HTML từ nó). */
function ArgValue({ value }: { value: string }) {
  const [full, setFull] = useState(false)
  // Cắt theo ký tự Unicode (không xé emoji hay cặp thay thế ở mốc 500).
  const chars = Array.from(visible(value))
  const long = chars.length > SHORT
  return (
    <>
      <span className="wfa-val">{long && !full ? `${chars.slice(0, SHORT).join('')}…` : chars.join('')}</span>
      {long && <button type="button" className="btn-text wfa-more" onClick={() => setFull((f) => !f)}>{full ? 'thu gọn' : 'xem đủ'}</button>}
    </>
  )
}

/** Việc ghi sẽ chạy sau thẻ: tên kết nối (không phải mã), thao tác, kết nối riêng hay chung, từng tham số với kiểu, và lý do bị chặn nếu có. */
function Writes({ workflowId, writes, heading = 'Sau khi duyệt, workflow sẽ làm thật:' }: { workflowId: string; writes: WorkflowWriteView[]; heading?: string | null }) {
  const rpc = useRpc()
  const has = writes.length > 0
  const wf = useQuery({ queryKey: ['workflow', workflowId], queryFn: () => rpc.workflows.get({ id: workflowId }), enabled: has, staleTime: 60_000 })
  const spaceId = wf.data?.spaceId
  const opts = useQuery({ queryKey: ['wf-connector-options', spaceId], queryFn: () => rpc.workflows.connectorOptions({ spaceId: spaceId! }), enabled: has && !!spaceId, staleTime: 60_000 })
  if (!has) return null
  const nameOf = (w: WorkflowWriteView) => visible(opts.data?.find((o) => o.connectorId === w.source)?.label ?? 'Dịch vụ đã kết nối')
  return (
    <div className="wfa-writes">
      {heading && <p className="wfa-writes-h">{heading}</p>}
      {writes.map((w, i) => (
        <div key={i} className="wfa-write">
          <p className="wfa-write-t"><span>{`${nameOf(w)} · Ghi ${visible(w.op)}`}</span><span className="wfa-step">{`Bước ${visible(w.step)}`}</span><span className="wfa-via">{w.via === 'shared' ? 'kết nối dùng chung' : 'kết nối của người chạy'}</span></p>
          {w.args.length > 0 ? (
            <table className="wfa-args" aria-label={`Tham số của bước ${visible(w.step)}`}>
              <thead><tr><th scope="col">Tham số</th><th scope="col">Giá trị</th><th scope="col">Kiểu</th></tr></thead>
              <tbody>
                {w.args.map((x) => (
                  <tr key={x.name}>
                    <th scope="row"><span className="wfa-val">{visible(x.name)}</span></th>
                    <td>{x.value === null ? <em className="wfa-none">chưa có lúc duyệt</em> : <ArgValue value={x.value} />}</td>
                    <td className="wfa-type">{x.type ? TYPE_LABEL[x.type] ?? x.type : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="wfa-hint">{`Bước ${visible(w.step)} không có tham số.`}</p>}
          {w.blocked && <p className="wfa-blocked">{w.blocked}</p>}
        </div>
      ))}
    </div>
  )
}

/** Lựa chọn dở của thẻ lô chưa gửi được: số dòng và các dòng đã bỏ, để người dùng biết mình đã định duyệt gì. */
function SelNote({ a, off }: { a: WorkflowApprovalView; off: number[] }) {
  const b = a.batch
  if (!b) return null
  const total = b.rows.length
  return (
    <div className="wf-batch-sel">
      <p className="wfa-hint">{`Lựa chọn của bạn chưa được gửi: ${total - off.length}/${total} dòng.`}</p>
      <ul className="wf-batch-off" aria-label="Dòng bạn đã bỏ">{off.map((i) => <li key={i}>{rowName(b, i, visible)}</li>)}</ul>
    </div>
  )
}

function Kept({ text }: { text: string }) {
  return <textarea className="wfa-text" aria-label="Chữ bạn đã soạn" rows={3} readOnly value={text} />
}

function Row({ a, uid, meId, now, onGhost }: { a: WorkflowApprovalView; uid: string; meId: string | undefined; now: number; onGhost(g: Ghost): void }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  // null: chưa sửa, theo đề xuất của máy chủ. Nháp nằm ngoài Row (DRAFTS) nên không mất khi rời trang hay khi danh sách tự tải lại.
  const [draft, setDraft] = useState<string | null>(() => DRAFTS.get(dk(uid, a.id))?.text ?? null)
  // Thẻ duyệt lô: các dòng đã bỏ chọn (giữ ngoài Row như nháp).
  const batch = a.batch
  const [off, setOff] = useState<number[]>(() => SELS.get(dk(uid, a.id))?.off ?? [])
  const total = batch?.rows.length ?? 0
  const allow = batch ? allowOf(a) : []
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [sent, setSent] = useState<string | null>(null)
  const busyRef = useRef(false)
  const acted = useRef(false)
  const doneRef = useRef<HTMLParagraphElement>(null)
  const noteRef = useRef<HTMLParagraphElement>(null)
  const text = draft ?? a.proposal
  const left = timeLeft(a.expiresAt, now)
  const decided = a.decision !== null
  const byMe = decided && !!meId && a.decidedBy?.id === meId
  const emptyEdit = draft !== null && draft.trim() === '' && a.proposal.trim() !== ''
  // Quyết xong, nút biến mất: đưa tiêu điểm sang dòng kết quả để người dùng bàn phím không rơi về đầu trang.
  // CONFLICT: người khác đã quyết, thẻ chuyển sang dạng đã quyết và nút vừa bấm biến mất, tiêu điểm rơi về <body>. Chỉ lấy lại khi tiêu điểm đang trống (không giật khỏi chỗ khác).
  const tried = useRef(false)
  useEffect(() => {
    if ((byMe || sent !== null) && acted.current) { doneRef.current?.focus(); return }
    const el = document.activeElement
    if (decided && tried.current && (!el || el === document.body)) doneRef.current?.focus()
  }, [byMe, sent, decided])
  useEffect(() => { if (note) noteRef.current?.focus() }, [note])
  // Người quyết là chính mình (tab khác hay lần gửi trước đó): nháp hết tác dụng.
  useEffect(() => { if (byMe) { DRAFTS.delete(dk(uid, a.id)); SELS.delete(dk(uid, a.id)) } }, [byMe, uid, a.id])
  const pick = (v: number[]) => { setOff(v); if (v.length) SELS.set(dk(uid, a.id), { a, off: v }); else SELS.delete(dk(uid, a.id)) }

  const edit = (v: string) => { setDraft(v); if (v === a.proposal) DRAFTS.delete(dk(uid, a.id)); else DRAFTS.set(dk(uid, a.id), { a, text: v }) }

  const decide = async (key: string, choiceName: string) => {
    if (busyRef.current || emptyEdit) return
    if (new Date(a.expiresAt).getTime() <= Date.now()) return
    const approve = !!batch && allow.includes(key)
    if (approve && off.length >= total) return
    busyRef.current = true
    tried.current = true
    acted.current = false // mỗi lần bấm là lượt mới; "chưa rõ" của lần trước không còn tính
    setBusy(true); setNote(null)
    let ok = false
    try {
      // Thẻ lô: không sửa đề xuất; duyệt gửi chỉ số các dòng còn chọn, từ chối không gửi dòng nào.
      await rpc.workflows.approvals.decide(batch
        ? { approvalId: a.id, choice: key, ...(approve ? { picked: pickedOf(total, off) } : {}) }
        : { approvalId: a.id, choice: key, ...(draft !== null && draft !== a.proposal ? { proposal: draft } : {}) })
      ok = true
      acted.current = true
      DRAFTS.delete(dk(uid, a.id))
      SELS.delete(dk(uid, a.id))
      setSent(choiceName)
    } catch (e) {
      const code = errCode(e)
      let msg: string
      if (isNetworkErr(e)) { acted.current = true; msg = 'Chưa rõ quyết định đã được ghi chưa vì kết nối bị đứt. Đang tải lại danh sách, hãy xem thẻ rồi bấm lại nếu cần.' }
      else {
        acted.current = false
        if (code === 'CONFLICT') msg = e instanceof Error && e.message.trim() && e.message.trim().toLowerCase() !== ENGLISH_CONFLICT ? e.message.trim() : 'Đã có người quyết định'
        else msg = runErrMsg(e, 'Không gửi được quyết định. Thử lại sau.')
        if (code === 'CONFLICT' || code === 'NOT_FOUND' || code === 'FORBIDDEN') onGhost({ a, msg, own: true, chip: code === 'FORBIDDEN' ? 'Workflow không quyết được' : undefined, ...(off.length ? { off } : {}) })
      }
      setNote(msg)
    }
    // Nút còn khoá tới khi danh sách mới về, để không bấm lại trên trạng thái cũ.
    try { await qc.refetchQueries({ queryKey: ['today'], exact: true }, { throwOnError: true }) } catch {
      if (ok) onGhost({ a, msg: `Đã gửi ${choiceName}, chưa tải lại được danh sách để xác nhận.`, own: true, chip: 'Workflow đã gửi' })
    } finally { busyRef.current = false; setBusy(false) }
  }

  const titleId = `wfa-t-${a.id}`
  const title = `${a.workflowName} · ${a.stepName}`
  if (decided) {
    const name = a.choices.find((c) => c.key === a.decision)?.name ?? a.decision
    const other = !!a.decidedBy && !!meId && a.decidedBy.id !== meId
    const who = other && a.decidedBy?.name ? ` · ${a.decidedBy.name}` : ''
    const mine = draft !== null && draft !== a.proposal && !byMe ? draft : null
    const rows = batch?.picked ? ` · ${batch.picked.length}/${total} dòng` : ''
    return (
      <article className="wfa-card done" aria-labelledby={titleId}>
        <div className="wfa-head"><span className="wfa-chip off">Workflow đã quyết</span><h3 id={titleId} className="wfa-title">{title}</h3></div>
        <p ref={doneRef} tabIndex={-1} className="wfa-done" role={acted.current && byMe ? 'status' : undefined}>{`Đã chọn ${name}${rows}${a.decidedAt ? ` ${whenText(a.decidedAt, now)}` : ''}${who}`}</p>
        {mine !== null && <Kept text={mine} />}
        {batch && off.length > 0 && !byMe && <SelNote a={a} off={off} />}
        <div className="wfa-foot"><RunLink a={a} /></div>
      </article>
    )
  }
  if (sent !== null) {
    return (
      <article className="wfa-card" aria-labelledby={titleId}>
        <div className="wfa-head"><span className="wfa-chip">Workflow chờ duyệt</span><h3 id={titleId} className="wfa-title">{title}</h3></div>
        <p ref={doneRef} tabIndex={-1} className="wfa-done" role="status">{`Đã gửi ${sent}, đang chờ máy chủ xác nhận.`}</p>
        <div className="wfa-foot"><RunLink a={a} /></div>
      </article>
    )
  }
  return (
    <article className="wfa-card" aria-labelledby={titleId}>
      <div className="wfa-head"><span className="wfa-chip">Workflow chờ duyệt</span><h3 id={titleId} className="wfa-title">{title}</h3></div>
      {batch ? (
        <>
          {a.proposal.trim() && <p className="wf-batch-desc">{visible(a.proposal)}</p>}
          <BatchApproval a={a} off={off} busy={busy} onChange={pick} show={visible} writes={(w) => <Writes workflowId={a.workflowId} writes={w} heading={null} />} />
        </>
      ) : (
        <>
          <textarea className="wfa-text" aria-label={`Đề xuất của ${title}`} rows={3} maxLength={4000} value={text} readOnly={busy} onChange={(e) => edit(e.target.value)} />
          <Writes workflowId={a.workflowId} writes={a.writes} />
        </>
      )}
      {emptyEdit && <p className="wfa-hint">Đề xuất đang trống. Nhập lại nội dung hoặc khôi phục bản gốc rồi mới chọn được.</p>}
      {draft !== null && draft !== a.proposal && !busy && <button type="button" className="btn-text wfa-reset" onClick={() => edit(a.proposal)}>Khôi phục bản gốc</button>}
      {note && <p ref={noteRef} tabIndex={-1} className="form-error" role="alert">{note}</p>}
      <div className="wfa-acts">
        {a.choices.map((c, i) => {
          // Thẻ lô: nút duyệt ghi rõ số dòng, khoá khi không chọn dòng nào.
          const ap = !!batch && allow.includes(c.key)
          return <button key={c.key} type="button" className={i === 0 ? 'btn-primary' : 'cmp-btn'} aria-disabled={busy || emptyEdit} disabled={!left || (ap && off.length >= total)} onClick={() => void decide(c.key, c.name)}>{ap ? `${c.name} ${total - off.length}/${total}` : c.name}</button>
        })}
        <span className="wfa-left">{left ?? 'Đã hết hạn'}</span>
        <RunLink a={a} />
      </div>
    </article>
  )
}

function GhostRow({ g, onDismiss }: { g: Ghost; onDismiss(): void }) {
  const ref = useRef<HTMLParagraphElement>(null)
  // Không giật tiêu điểm khỏi ô người dùng đang gõ: chỉ lấy khi là kết quả thao tác của chính họ hoặc chưa có gì đang được focus.
  useEffect(() => { const el = document.activeElement; if (g.own || !el || el === document.body) ref.current?.focus() }, [g.own])
  const title = `${g.a.workflowName} · ${g.a.stepName}`
  return (
    <article className="wfa-card done" aria-label={title}>
      <div className="wfa-head"><span className="wfa-chip off">{g.chip ?? 'Workflow đã đóng'}</span><h3 className="wfa-title">{title}</h3></div>
      <p ref={ref} tabIndex={-1} className="wfa-done" role="status">{g.msg}</p>
      {g.text !== undefined && <Kept text={g.text} />}
      {g.off && g.off.length > 0 && <SelNote a={g.a} off={g.off} />}
      <div className="wfa-foot"><RunLink a={g.a} /><button type="button" className="btn-text" onClick={onDismiss}>Ẩn</button></div>
    </article>
  )
}

/** Thẻ workflow đang chờ (nút theo choices) và thẻ vừa quyết 24 giờ qua. Luôn gắn ở TodayPage để dòng báo không mất khi thẻ rời danh sách; onLost cho trang biết còn bao nhiêu dòng báo. */
export function WorkflowApprovalsBlock({ items, onLost }: { items: WorkflowApprovalView[]; onLost?(n: number): void }) {
  const rpc = useRpc()
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get(), staleTime: 60_000 })
  const [ghosts, setGhosts] = useState<Record<string, Ghost>>({})
  const [now, setNow] = useState(() => Date.now())
  const hasOpen = items.some((x) => x.decision === null)
  // Nhịp đồng hồ: "Còn …" và khoá nút khi hết hạn chạy theo giờ, không chờ lượt tải lại 60 giây.
  useEffect(() => { setNow(Date.now()) }, [items])
  useEffect(() => {
    if (!hasOpen) return
    const t = setInterval(() => setNow(Date.now()), TICK_MS)
    return () => clearInterval(t)
  }, [hasOpen])
  const uid = me.data?.user.id ?? (me.isPending ? null : 'anon')
  // Thẻ có nháp của người này mà không còn trong danh sách mới (đóng khi họ ở trang khác, hết hạn, người khác quyết): dòng báo kèm chữ đã soạn.
  // Thẻ đã quyết hiện lại trong danh sách thì bỏ dòng báo cũ.
  useEffect(() => {
    if (!uid) return
    const cur = new Set(items.map((x) => x.id))
    const add: Ghost[] = []
    for (const [k, d] of DRAFTS) if (k.startsWith(`${uid}:`) && !cur.has(d.a.id)) add.push({ a: d.a, msg: CLOSED_MSG, text: d.text })
    for (const [k, d] of SELS) if (k.startsWith(`${uid}:`) && !cur.has(d.a.id)) add.push({ a: d.a, msg: CLOSED_BATCH_MSG, off: d.off })
    setGhosts((m) => {
      const next: Record<string, Ghost> = {}
      for (const [id, g] of Object.entries(m)) if (!cur.has(id)) next[id] = g
      for (const g of add) if (!next[g.a.id]) next[g.a.id] = g
      return Object.keys(next).length === Object.keys(m).length && Object.keys(next).every((k) => m[k] === next[k]) ? m : next
    })
  }, [items, uid])
  const ids = new Set(items.map((x) => x.id))
  const lost = Object.values(ghosts).filter((g) => !ids.has(g.a.id))
  useEffect(() => { onLost?.(lost.length) }, [onLost, lost.length])
  if (!uid || (!items.length && !lost.length)) return null
  const pending = items.filter((x) => x.decision === null).length
  const addGhost = (g: Ghost) => setGhosts((m) => ({ ...m, [g.a.id]: { ...g, text: g.text ?? DRAFTS.get(dk(uid, g.a.id))?.text, off: g.off ?? SELS.get(dk(uid, g.a.id))?.off } }))
  return (
    <section className="today-sec" aria-label="Workflow chờ bạn duyệt">
      <div className="today-h"><h2>Workflow chờ bạn duyệt</h2>{pending > 0 && <span className="today-n num">{pending}</span>}</div>
      <div className="today-cards">
        {items.map((a) => <Row key={a.id} a={a} uid={uid} meId={me.data?.user.id} now={now} onGhost={addGhost} />)}
        {lost.map((g) => <GhostRow key={g.a.id} g={g} onDismiss={() => { DRAFTS.delete(dk(uid, g.a.id)); SELS.delete(dk(uid, g.a.id)); setGhosts(({ [g.a.id]: _drop, ...rest }) => rest) }} />)}
      </div>
    </section>
  )
}
