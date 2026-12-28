import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { IMPROVE_LIMITS, type BotListItem, type ImproveView } from '@aris/contracts'
import type { z } from 'zod'
import { foldSame, lineDiff } from '../lib/line-diff.ts'
import { kbPath, navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { ApplyDialog, TestResultsTable } from './ApplyDialog.tsx'
import { DiffLines } from './BotCompare.tsx'
import { TestCaseEditor } from './BotTests.tsx'
import { draftKey, ratingsKey, testsKey, versionsKey } from './bot-version-keys.ts'

type View = z.infer<typeof ImproveView>
type Change = View['changes'][number]
type BotT = z.infer<typeof BotListItem>

const CAUSE: Record<string, string> = { instructions: 'Chỉ dẫn', skill: 'Skill', missing_docs: 'Thiếu tài liệu', not_a_problem: 'Không cần sửa' }
const VERDICT: Record<string, { label: string; sub: string }> = {
  better: { label: 'Tốt hơn', sub: 'Không câu nào từ đạt thành trượt.' },
  tradeoff: { label: 'Có đánh đổi', sub: 'Có câu đạt thêm nhưng cũng có câu từ đạt thành trượt.' },
  same: { label: 'Không đổi', sub: 'Số câu đạt bằng bản đang dùng.' },
  worse: { label: 'Kém hơn', sub: 'Số câu đạt ít hơn bản đang dùng.' },
}
const STEPS = ['Chẩn đoán và đề xuất', 'Chạy thử', 'Kết quả'] as const
const noTrap = { current: null }
const improveKey = (botId: string) => ['bot-improve', botId]
const historyKey = (botId: string) => ['bot-improve-history', botId]
const subCode = (e: unknown): string | undefined => (e as { data?: { code?: string }; code?: string } | null)?.data?.code
const usd = (micros: number) => `$${(micros / 1_000_000).toFixed(micros < 10_000 ? 4 : 2)}`

/**
 * NC20: hộp "Cải thiện bot" 3 bước (bản vẽ bảng 4, 5, 6): chẩn đoán và chọn thay đổi, chạy thử đề xuất trên nháp, xem kết quả rồi áp dụng.
 * Mỗi bot chỉ có một phiên mở; đóng hộp không mất kết quả.
 */
export function ImproveDialog({ bot, isAdmin = false, onClose, onOpenDraft }: { bot: Pick<BotT, 'id' | 'name'>; isAdmin?: boolean; onClose: () => void; onOpenDraft?: () => void }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const titleId = useId()
  const boxRef = useRef<HTMLDivElement>(null)
  const [applying, setApplying] = useState(false)
  const [nested, setNested] = useState(false)
  // Hộp con (Áp dụng, Thêm câu thử) tự giữ Tab và Esc.
  const { requestClose } = useDialogTrap(applying || nested ? noTrap : boxRef, { onClose })
  const go = (path: string) => { navigate(path); onClose() }

  const view = useQuery({
    queryKey: improveKey(bot.id), queryFn: () => rpc.bots.improve.get({ botId: bot.id }),
    refetchInterval: (q) => (q.state.data?.status === 'analyzing' || q.state.data?.status === 'testing' ? 3000 : false),
  })
  const v = view.data ?? null
  const refresh = () => Promise.all([improveKey(bot.id), historyKey(bot.id), ['bots'], draftKey(bot.id), versionsKey(bot.id)].map((queryKey) => qc.invalidateQueries({ queryKey })))
  const [noHelper, setNoHelper] = useState(false)
  const start = useMutation({
    mutationFn: () => rpc.bots.improve.start({ botId: bot.id }),
    onSuccess: () => { setNoHelper(false); void refresh() },
    onError: (e) => { if (subCode(e) === 'NO_HELPER') setNoHelper(true); else if (subCode(e) === 'OPEN_EXISTS') void refresh() },
  })
  const discard = useMutation({ mutationFn: (id: string) => rpc.bots.improve.discard({ botId: bot.id, id }), onSuccess: () => { void refresh() } })

  const startErr = start.isError && !noHelper && subCode(start.error) !== 'OPEN_EXISTS' ? (start.error as Error).message : null
  const helperCard = (
    <div className="im-card warn" role="alert">
      <h3>Chưa đặt Model phụ</h3>
      {isAdmin
        ? <p>Model phụ đọc đánh giá và đề xuất sửa. <button type="button" className="im-link" onClick={() => go('/admin')}>Đặt ở Tổng quan quản trị</button></p>
        : <p>Nhờ quản trị đặt Model phụ.</p>}
    </div>
  )
  const startBtn = (label: string) => <button type="button" className="btn-primary" disabled={start.isPending} onClick={() => start.mutate()}>{label}</button>
  const status = v?.status
  const fresh = view.isSuccess && (!v || v.status === 'discarded' || v.status === 'applied')
  const stepNo = status === 'testing' ? 2 : status === 'tested' || status === 'applied' ? 3 : 1

  return (
    <div className="settings-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} className="ap-dlg im-dlg" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="ap-head">
          <h2 id={titleId}>{`Cải thiện ${bot.name}`}</h2>
          {v && v.status !== 'applied' && v.status !== 'failed' && v.status !== 'stale' && <span className="muted">{`Lần ${v.attempt}/${IMPROVE_LIMITS.maxAttempts}`}</span>}
        </div>
        {v && (status === 'ready' || status === 'testing' || status === 'tested') && (
          <ol className="im-steps" aria-label="Các bước">
            {STEPS.map((s, i) => <li key={s} className={i + 1 === stepNo ? 'on' : i + 1 < stepNo ? 'done' : ''} aria-current={i + 1 === stepNo ? 'step' : undefined}><b>{i + 1}</b>{s}</li>)}
          </ol>
        )}
        {view.isError && <p className="form-error" role="alert">{(view.error as Error).message}</p>}
        {view.isPending && <p className="muted">Đang tải…</p>}

        {fresh && (
          <section className="ap-sec box" aria-label="Bắt đầu">
            {v?.status === 'applied' && <p className="muted small" role="status">{v.appliedVersion != null ? `Đã áp phiên bản ${v.appliedVersion}` : 'Đã áp'}</p>}
            {noHelper ? helperCard : (
              <p className="muted small">Model phụ đọc các câu bị chê và lượt lỗi gần đây, rồi đề xuất sửa chỉ dẫn hoặc skill. Anh chọn thay đổi nào thử, chưa đổi gì ở bot cho tới khi anh áp dụng.</p>
            )}
            {startErr && <p className="form-error" role="alert">{startErr}</p>}
            <div className="ap-end"><button type="button" className="ghost plain" onClick={onClose}>Đóng</button>{startBtn('Bắt đầu phân tích')}</div>
          </section>
        )}

        {v?.status === 'analyzing' && (
          <section className="ap-sec box" aria-label="Đang phân tích">
            <h3>{`Model phụ đang đọc ${v.inputs.down} câu bị chê…`}</h3>
            <p className="muted small">Có thể đóng ngăn, kết quả giữ lại.</p>
            <div className="ap-end"><button type="button" className="ghost plain" onClick={onClose}>Đóng</button></div>
          </section>
        )}

        {v?.status === 'ready' && <ReadyStep key={`${v.id}-${v.attempt}`} botId={bot.id} v={v} onOpenDraft={onOpenDraft} onClose={onClose} onChanged={refresh} onNested={setNested} go={go} />}
        {v?.status === 'testing' && <TestingStep botId={bot.id} v={v} onClose={onClose} onChanged={refresh} />}
        {v?.status === 'tested' && <TestedStep key={`${v.id}-${v.attempt}`} botId={bot.id} v={v} discarding={discard.isPending} onDiscard={() => discard.mutate(v.id)} onApply={() => setApplying(true)} onChanged={refresh} onClose={onClose} />}

        {v?.status === 'stale' && (
          <section className="ap-sec box" aria-label="Hết hạn">
            <div className="im-card warn"><h3>Bot đã đổi từ khi phân tích</h3><p className="muted small">Đề xuất này dựa trên bản cũ nên không áp được nữa.</p></div>
            {noHelper && helperCard}
            {startErr && <p className="form-error" role="alert">{startErr}</p>}
            <div className="ap-end"><button type="button" className="ghost plain" onClick={onClose}>Đóng</button>{startBtn('Phân tích lại')}</div>
          </section>
        )}
        {v?.status === 'failed' && (
          <section className="ap-sec box" aria-label="Lỗi">
            <div className="im-card bad" role="alert">
              <h3>Phân tích không xong</h3>
              <p>{v.error ?? 'Không rõ nguyên nhân.'}</p>
              {v.error?.includes('Vượt ngân sách') && (isAdmin
                ? <p><button type="button" className="im-link" onClick={() => go('/admin/budget')}>Xem ngân sách</button></p>
                : <p>Nhờ quản trị nâng ngân sách.</p>)}
            </div>
            {noHelper && helperCard}
            {startErr && <p className="form-error" role="alert">{startErr}</p>}
            <div className="ap-end"><button type="button" className="ghost plain" onClick={onClose}>Đóng</button>{startBtn('Thử lại')}</div>
          </section>
        )}
      </div>
      {applying && v && <ApplyDialog botId={bot.id} botName={bot.name} mode={{ kind: 'draft' }} runId={v.testRunId ?? undefined} onClose={() => setApplying(false)} onApplied={() => { void refresh() }} />}
    </div>
  )
}

/** Nhãn dẫn chứng: ưu tiên nhãn của bản đồ evidence, không có thì tiêu đề chẩn đoán. */
const labelOf = (v: View, id: string) => v.evidence[id]?.label ?? v.diagnosis.find((d) => d.id === id)?.title ?? id

function ReadyStep({ botId, v, onOpenDraft, onClose, onChanged, onNested, go }: { botId: string; v: View; onOpenDraft?: () => void; onClose: () => void; onChanged: () => Promise<unknown>; onNested: (open: boolean) => void; go: (path: string) => void }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const [picked, setPicked] = useState<Record<string, boolean>>(() => Object.fromEntries(v.changes.map((c) => [c.id, v.selection ? v.selection.some((s) => s.changeId === c.id) : true])))
  const [edits, setEdits] = useState<Record<string, string>>(() => Object.fromEntries((v.selection ?? []).map((s) => [s.changeId, s.after]).filter(([id, a]) => v.changes.find((c) => c.id === id)?.after !== a)))
  const [editing, setEditing] = useState<string | null>(null)
  const [draftConflict, setDraftConflict] = useState(false)
  const [confirmDrop, setConfirmDrop] = useState(false)
  const [caseEditor, setCaseEditor] = useState<null | { initial: { message: string; rubric: string }; ratingId: string; done: (ok: boolean) => void }>(null)

  useEffect(() => { onNested(!!caseEditor); return () => onNested(false) }, [caseEditor, onNested])

  const selection = v.changes.filter((c) => picked[c.id]).map((c) => ({ changeId: c.id, after: edits[c.id] ?? c.after }))
  const test = useMutation({
    mutationFn: () => rpc.bots.improve.test({ botId, id: v.id, selection }),
    onSuccess: () => { setDraftConflict(false); void onChanged() },
    onError: (e) => { if (subCode(e) === 'DRAFT_EXISTS') setDraftConflict(true) },
  })
  const dropDraft = useMutation({
    mutationFn: async () => { await rpc.bots.draft.discard({ botId }); await qc.invalidateQueries({ queryKey: draftKey(botId) }); return rpc.bots.improve.test({ botId, id: v.id, selection }) },
    onSuccess: () => { setDraftConflict(false); setConfirmDrop(false); void onChanged() },
  })

  // Thêm lần lượt từng câu bị chê (👎) chưa có câu thử; đóng một hộp là dừng cả chuỗi.
  const ratingIds = Object.entries(v.evidence).filter(([, e]) => e.kind === 'rating' && e.value === -1).map(([id]) => id)
  const addCases = useMutation({
    mutationFn: async () => {
      for (const ratingId of ratingIds) {
        const p = await rpc.bots.ratings.prefill({ botId, ratingId })
        if (p.testCaseId) continue
        const ok = await new Promise<boolean>((done) => setCaseEditor({ initial: { message: p.message, rubric: p.rubric }, ratingId, done }))
        setCaseEditor(null)
        if (!ok) break
      }
    },
    onSettled: () => Promise.all([testsKey(botId), ratingsKey(botId), improveKey(botId)].map((queryKey) => qc.invalidateQueries({ queryKey }))),
  })

  const few = v.caseCount < IMPROVE_LIMITS.minCases
  const nothing = v.changes.length === 0
  const total = v.inputs.down + v.inputs.failed + v.inputs.gaps

  return (
    <>
      <p className="muted small" data-testid="im-inputs">
        {`Đã đọc ${v.inputs.down} câu bị chê (${v.inputs.withComment} có nhận xét), ${v.inputs.failed} lượt lỗi, ${v.inputs.gaps} lỗ hổng tài liệu · Chi phí phân tích ${usd(v.costMicros)}`}
      </p>
      {v.note && <p className="muted small">{`Ghi chú của anh: ${v.note}`}</p>}
      {v.diagnosis.length > 0 && (
        <section className="ap-sec plain" aria-label="Chẩn đoán">
          <h3>Chẩn đoán</h3>
          <ul className="im-diag">
            {v.diagnosis.map((d) => (
              <li key={d.id} className="im-d">
                <span className="im-d-h"><span className={`im-cause c-${d.cause}`}>{CAUSE[d.cause]}</span><b>{d.title}</b></span>
                <span className="muted small">{d.explain}</span>
                {d.evidence.length > 0 && <span className="im-ev">{d.evidence.map((e) => <span key={e} className="ap-chip">{labelOf(v, e)}</span>)}</span>}
                {d.cause === 'missing_docs' && <button type="button" className="im-link" onClick={() => go(kbPath())}>Mở ở Kho</button>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {nothing ? (
        <section className="ap-sec box" aria-label="Không có thay đổi">
          <h3>{total === 0 ? 'Chưa có gì để cải thiện' : 'Không có thay đổi chỉ dẫn hay skill nào được đề xuất'}</h3>
          <div className="ap-end"><button type="button" className="ghost plain" onClick={onClose}>Đóng</button></div>
        </section>
      ) : (
        <>
          <section className="ap-sec plain" aria-label="Thay đổi đề xuất">
            <h3>Thay đổi đề xuất</h3>
            {v.changes.map((c) => (
              <ChangeCard key={c.id} v={v} c={c} on={!!picked[c.id]} edited={edits[c.id] !== undefined} after={edits[c.id] ?? c.after} editing={editing === c.id}
                onPick={(on) => setPicked({ ...picked, [c.id]: on })}
                onEdit={() => setEditing(editing === c.id ? null : c.id)}
                onText={(t) => setEdits(t === c.after ? Object.fromEntries(Object.entries(edits).filter(([k]) => k !== c.id)) : { ...edits, [c.id]: t })} />
            ))}
          </section>
          {few && (
            <section className="im-band" role="status" aria-label="Ít câu thử">
              <span>{`Bộ câu thử mới có ${v.caseCount} câu (cần ít nhất ${IMPROVE_LIMITS.minCases}), kết quả chạy thử sẽ kém chắc.`}</span>
              {ratingIds.length > 0 && <button type="button" className="ghost sm" disabled={addCases.isPending} onClick={() => addCases.mutate()}>Thêm câu bị chê vào bộ câu thử</button>}
              {addCases.isError && <span className="form-error small" role="alert">{(addCases.error as Error).message}</span>}
            </section>
          )}
          {draftConflict && (
            <section className="im-card warn" role="alert" aria-label="Nháp tay">
              <h3>Bot đang có nháp tay</h3>
              <p className="small">Bot đang có nháp tay. Mở nháp để áp hoặc bỏ trước khi chạy thử đề xuất.</p>
              {confirmDrop && <p className="small" role="status">Nháp tay sẽ bị bỏ và không lấy lại được.</p>}
              <div className="ap-end">
                {confirmDrop ? (
                  <>
                    <button type="button" className="ghost sm" disabled={dropDraft.isPending} onClick={() => setConfirmDrop(false)}>Giữ nháp</button>
                    <button type="button" className="ghost sm" disabled={dropDraft.isPending} onClick={() => dropDraft.mutate()}>Xác nhận bỏ nháp</button>
                  </>
                ) : (
                  <>
                    <button type="button" className="ghost sm" onClick={() => { onOpenDraft?.(); onClose() }}>Mở nháp</button>
                    <button type="button" className="ghost sm" onClick={() => setConfirmDrop(true)}>Bỏ nháp</button>
                  </>
                )}
              </div>
            </section>
          )}
          {selection.some((x) => !x.after.trim()) && <p className="form-error small" role="alert">Nội dung mới không được để trống.</p>}
          {test.isError && !draftConflict && <p className="form-error" role="alert">{(test.error as Error).message}</p>}
          {dropDraft.isError && <p className="form-error" role="alert">{(dropDraft.error as Error).message}</p>}
          <div className="ap-end">
            <button type="button" className="ghost plain" onClick={onClose}>Đóng</button>
            <button type="button" className="btn-primary" disabled={selection.length === 0 || selection.some((x) => !x.after.trim()) || test.isPending || dropDraft.isPending} onClick={() => test.mutate()}>Tạo nháp và chạy thử</button>
          </div>
        </>
      )}
      {caseEditor && <TestCaseEditor botId={botId} item={null} initial={caseEditor.initial} ratingId={caseEditor.ratingId} onDone={() => caseEditor.done(true)} onClose={() => caseEditor.done(false)} />}
    </>
  )
}

function ChangeCard({ v, c, on, edited, after, editing, onPick, onEdit, onText }: {
  v: View; c: Change; on: boolean; edited: boolean; after: string; editing: boolean
  onPick: (on: boolean) => void; onEdit: () => void; onText: (t: string) => void
}) {
  const id = useId()
  const lines = useMemo(() => foldSame(lineDiff(c.before, after)), [c.before, after])
  return (
    <article className="im-change">
      <label className="ap-check im-change-h" htmlFor={`${id}-c`}>
        <input id={`${id}-c`} type="checkbox" checked={on} onChange={(e) => onPick(e.target.checked)} />
        <span><b>{c.targetName}</b>{edited && <span className="ap-chip warn">Đã sửa tay</span>}</span>
      </label>
      <div className="vc-diff one" role="region" aria-label={`Thay đổi ${c.targetName}`}><DiffLines lines={lines} prefix /></div>
      <p className="muted small">{c.reason}</p>
      {c.fixes.length > 0 && <span className="im-ev">{'sửa cho: '}{c.fixes.map((f) => <span key={f} className="ap-chip">{labelOf(v, f)}</span>)}</span>}
      <button type="button" className="vc-link left" aria-expanded={editing} onClick={onEdit}>Sửa câu chữ</button>
      {editing && <textarea className="im-edit" rows={8} aria-label={`Nội dung mới của ${c.targetName}`} value={after} maxLength={20_000} onChange={(e) => onText(e.target.value)} />}
    </article>
  )
}

function TestingStep({ botId, v, onClose, onChanged }: { botId: string; v: View; onClose: () => void; onChanged: () => Promise<unknown> }) {
  const rpc = useRpc()
  const runId = v.testRunId
  const st = useQuery({
    queryKey: [...testsKey(botId), 'status', runId], enabled: !!runId,
    queryFn: () => rpc.bots.tests.status({ botId, runId: runId! }),
    refetchInterval: 3000,
  })
  const stop = useMutation({ mutationFn: () => rpc.bots.tests.stop({ botId, runId: runId! }), onSuccess: () => { void onChanged() } })
  const s = st.data
  return (
    <section className="ap-sec box" aria-label="Đang chạy thử">
      <h3>{s ? `Chạy bộ câu thử: ${s.done}/${s.total} câu` : 'Chạy bộ câu thử…'}</h3>
      {s && s.total > 0 && <div role="progressbar" className="ap-bar" aria-label="Tiến độ bộ thử" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((s.done / s.total) * 100)}><div style={{ width: `${(s.done / s.total) * 100}%` }} /></div>}
      {stop.isError && <p className="form-error small" role="alert">{(stop.error as Error).message}</p>}
      <div className="ap-end">
        <button type="button" className="ghost plain" onClick={onClose}>Đóng</button>
        <button type="button" className="ghost" disabled={!runId || stop.isPending} onClick={() => stop.mutate()}>Dừng</button>
      </div>
    </section>
  )
}

function TestedStep({ botId, v, discarding, onDiscard, onApply, onChanged, onClose }: {
  botId: string; v: View; discarding: boolean; onDiscard: () => void; onApply: () => void; onChanged: () => Promise<unknown>; onClose: () => void
}) {
  const rpc = useRpc()
  const noteId = useId()
  const [note, setNote] = useState('')
  const runId = v.testRunId
  const st = useQuery({ queryKey: [...testsKey(botId), 'status', runId], enabled: !!runId, queryFn: () => rpc.bots.tests.status({ botId, runId: runId! }) })
  const cases = useQuery({ queryKey: testsKey(botId), queryFn: () => rpc.bots.tests.list({ botId }) })
  const marks = useMemo(() => new Set((cases.data ?? []).filter((c) => c.source === 'feedback').map((c) => c.id)), [cases.data])
  const retry = useMutation({ mutationFn: () => rpc.bots.improve.retry({ botId, id: v.id, note: note.trim() }), onSuccess: () => { setNote(''); void onChanged() } })
  const s = st.data
  const n = s?.results.length ?? 0
  const verdict = v.verdict ? VERDICT[v.verdict] : null
  const broken = !!s && s.status !== 'done' && s.status !== 'running'
  const canRetry = v.attempt < IMPROVE_LIMITS.maxAttempts

  return (
    <>
      {broken ? (
        <section className="ap-sec box" role="alert" aria-label="Chạy thử không xong"><p className="small">{s!.status === 'stopped' ? 'Lượt chạy thử bị dừng' : 'Lượt chạy thử lỗi'}{s!.stopReason ? ` (${s!.stopReason})` : ''}</p></section>
      ) : !runId || (s && n === 0) ? (
        <section className="ap-sec box" aria-label="Chưa chạy thử"><p className="muted small">Chưa chạy thử (bot chưa có câu thử)</p></section>
      ) : (
        <>
          {verdict && v.verdict && (
            <section className={`im-verdict v-${v.verdict}`} aria-label="Kết luận">
              <b>{verdict.label}</b><span>{verdict.sub}</span>
            </section>
          )}
          {s && (
            <div className="im-pass">
              <div className="im-pass-c"><span>{`Bản ${s.baselineVersion} (đang dùng)`}</span><b>{`Đạt ${s.summary.baselinePass}/${n}`}</b></div>
              <div className="im-pass-c"><span>Nháp đề xuất</span><b>{`Đạt ${s.summary.candidatePass}/${n}`}</b></div>
            </div>
          )}
          <p className="faint small">Model và Model phụ chấm có thể cho kết quả hơi khác giữa các lần chạy. Kết luận chỉ để tham khảo, không chặn áp.</p>
          {s && <TestResultsTable st={s} candidateLabel="Nháp" marks={marks} />}
        </>
      )}
      {st.isError && <p className="form-error small" role="alert">{(st.error as Error).message}</p>}
      {canRetry && (
        <div className="ap-note">
          <label htmlFor={noteId}>Ghi chú cho lần thử lại (tuỳ chọn)</label>
          <input id={noteId} type="text" value={note} maxLength={IMPROVE_LIMITS.noteMax} onChange={(e) => setNote(e.target.value)} />
        </div>
      )}
      {retry.isError && <p className="form-error" role="alert">{(retry.error as Error).message}</p>}
      <div className="ap-end im-end">
        <button type="button" className="ghost plain" onClick={onClose}>Đóng</button>
        <button type="button" className="ghost" disabled={discarding} onClick={onDiscard}>Bỏ</button>
        {canRetry && <button type="button" className="ghost" disabled={retry.isPending} onClick={() => retry.mutate()}>Thử lại kèm ghi chú</button>}
        <button type="button" className="btn-primary" onClick={onApply}>Áp dụng…</button>
      </div>
    </>
  )
}
