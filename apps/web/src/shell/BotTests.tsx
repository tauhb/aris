import { useId, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BOT_TEST_LIMITS, BotTestCaseInputZ, type TestCaseViewZ } from '@aris/contracts'
import type { z } from 'zod'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { TestResultsTable } from './ApplyDialog.tsx'
import { ratingsKey, testsKey } from './bot-version-keys.ts'

type Case = z.infer<typeof TestCaseViewZ>

const lines = (t: string) => t.split('\n').map((x) => x.trim()).filter(Boolean)
const quoted = (xs: string[]) => xs.map((x) => `"${x}"`).join(', ')

/** Dòng phụ của câu thử: loại tiêu chí đang có, như bản vẽ màn 5. */
export function criteriaOf(c: Pick<Case, 'mustInclude' | 'mustExclude' | 'rubric'>): string {
  return [
    c.rubric ? 'Tiêu chí chấm' : '',
    c.mustInclude.length ? `Phải có: ${quoted(c.mustInclude)}` : '',
    c.mustExclude.length ? `Không được có: ${quoted(c.mustExclude)}` : '',
  ].filter(Boolean).join(' · ')
}

/** Bộ câu thử của bot (bản vẽ màn 5): danh sách, thêm, sửa, đổi thứ tự, chạy với bản đang dùng. */
export function BotTests({ botId, canControl, live }: { botId: string; canControl: boolean; live: number }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const q = useQuery({ queryKey: testsKey(botId), queryFn: () => rpc.bots.tests.list({ botId }) })
  const cases = q.data ?? []
  const [editing, setEditing] = useState<null | { id: string | null }>(null)
  const refresh = () => qc.invalidateQueries({ queryKey: testsKey(botId) })
  const reorder = useMutation({ mutationFn: (ids: string[]) => rpc.bots.tests.reorder({ botId, ids }), onSettled: refresh })
  const move = (i: number, d: -1 | 1) => {
    const ids = cases.map((c) => c.id); const j = i + d
    if (j < 0 || j >= ids.length) return
    ;[ids[i], ids[j]] = [ids[j]!, ids[i]!]
    reorder.mutate(ids)
  }
  // Chạy với bản đang dùng: tiến độ hỏi mỗi 2 giây chỉ khi lần chạy còn running.
  const run = useMutation({ mutationFn: () => rpc.bots.tests.run({ botId, candidate: { version: live } }) })
  const runId = run.data?.runId ?? null
  const status = useQuery({
    queryKey: [...testsKey(botId), 'status', runId], enabled: !!runId, gcTime: 0,
    queryFn: () => rpc.bots.tests.status({ botId, runId: runId! }),
    refetchInterval: (s) => (s.state.data?.status === 'running' ? 2000 : false),
  })
  const st = status.data
  const result = (id: string) => st?.results.find((r) => r.caseId === id)?.candidate
  const full = cases.length >= BOT_TEST_LIMITS.cases

  return (
    <div className="vt">
      <p className="muted small">{`aris tự chạy bộ này mỗi khi anh áp nháp hoặc quay về, so bản mới với bản đang dùng. Tối đa ${BOT_TEST_LIMITS.cases} câu.`}</p>
      {canControl && (
        <div className="ver-acts">
          <button type="button" className="btn-primary ver-draft" disabled={full} onClick={() => setEditing({ id: null })}>Thêm câu thử</button>
          <button type="button" className="ghost ver-cmp" disabled={run.isPending || cases.length === 0 || st?.status === 'running'} onClick={() => run.mutate()}>Chạy với bản đang dùng</button>
        </div>
      )}
      {q.isError && <p className="form-error small" role="alert">{(q.error as Error).message}</p>}
      {run.isError && <p className="form-error small" role="alert">{(run.error as Error).message}</p>}
      {reorder.isError && <p className="form-error small" role="alert">{(reorder.error as Error).message}</p>}
      {st && (
        <section className="ap-sec box" aria-label="Kết quả lần chạy">
          <h3>{st.status === 'running' ? `Đang chạy ${st.done}/${st.total}` : `Bản ${live}: ${st.summary.candidatePass}/${st.results.length} đạt`}</h3>
          {st.stopReason && <p className="muted small">{`Đã dừng: ${st.stopReason}`}</p>}
          <TestResultsTable st={st} candidateLabel={`Bản ${live}`} />
        </section>
      )}
      <ul className="vt-list">
        {cases.map((c, i) => {
          const r = result(c.id)
          return (
            <li key={c.id} className="vt-row">
              <span className="vt-main">
                <span className="vt-t">{c.message.slice(0, 60)}</span>
                <span className="vt-sub">{criteriaOf(c)}</span>
                {r && <span className={`vt-res${r.passed === false ? ' bad' : r.passed ? ' ok' : ''}`}>{`Bản ${live}: ${r.passed === null ? 'chưa chấm' : r.passed ? 'đạt' : 'trượt'}`}</span>}
              </span>
              {canControl && (
                <span className="vt-end">
                  <button type="button" className="icon-btn sm" aria-label={`Lên: ${c.message.slice(0, 30)}`} disabled={i === 0 || reorder.isPending} onClick={() => move(i, -1)}><Icon name="up" /></button>
                  <button type="button" className="icon-btn sm vt-down" aria-label={`Xuống: ${c.message.slice(0, 30)}`} disabled={i === cases.length - 1 || reorder.isPending} onClick={() => move(i, 1)}><Icon name="up" /></button>
                  <button type="button" className="ghost sm" onClick={() => setEditing({ id: c.id })}>Sửa</button>
                </span>
              )}
            </li>
          )
        })}
      </ul>
      {q.isPending && <p className="faint small">Đang tải…</p>}
      {q.isSuccess && cases.length === 0 && <p className="faint small">Chưa có câu thử nào.</p>}
      {editing && <TestCaseEditor botId={botId} item={cases.find((c) => c.id === editing.id) ?? null} onDone={() => { setEditing(null); void refresh() }} onClose={() => setEditing(null)} />}
    </div>
  )
}

/** Hộp Sửa câu thử: tin của khách, phải có, không được có, tiêu chí chấm. Lỗi của BotTestCaseInputZ hiện dưới hộp. */
export function TestCaseEditor({ botId, item, initial, ratingId, onDone, onClose }: {
  botId: string; item: Case | null
  /** NC20: điền sẵn từ một đánh giá 👎 (câu hỏi của khách + tiêu chí gợi ý). */
  initial?: { message: string; rubric: string }
  /** Có thì lưu câu mới gắn với đánh giá đó và làm mới danh sách đánh giá. */
  ratingId?: string
  onDone: () => void; onClose: () => void
}) {
  const rpc = useRpc(); const qc = useQueryClient()
  const id = useId()
  const [message, setMessage] = useState(item?.message ?? initial?.message ?? '')
  const [include, setInclude] = useState((item?.mustInclude ?? []).join('\n'))
  const [exclude, setExclude] = useState((item?.mustExclude ?? []).join('\n'))
  const [rubric, setRubric] = useState(item?.rubric ?? initial?.rubric ?? '')
  const [error, setError] = useState<string | null>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose })
  const save = useMutation({
    mutationFn: (input: z.infer<typeof BotTestCaseInputZ>) => item ? rpc.bots.tests.update({ id: item.id, botId, input }) : rpc.bots.tests.create({ botId, input, ...(ratingId ? { ratingId } : {}) }),
    onSuccess: () => { if (ratingId) { void qc.invalidateQueries({ queryKey: testsKey(botId) }); void qc.invalidateQueries({ queryKey: ratingsKey(botId) }) } onDone() }, onError: (e) => setError((e as Error).message),
  })
  const remove = useMutation({ mutationFn: () => rpc.bots.tests.remove({ id: item!.id, botId }), onSuccess: onDone, onError: (e) => setError((e as Error).message) })
  const submit = () => {
    const parsed = BotTestCaseInputZ.safeParse({ message, mustInclude: lines(include), mustExclude: lines(exclude), rubric })
    if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? 'Câu thử chưa hợp lệ'); return }
    setError(null); save.mutate(parsed.data)
  }
  const busy = save.isPending || remove.isPending
  return (
    <div className="settings-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} className="ap-dlg vt-dlg" role="dialog" aria-modal="true" aria-labelledby={`${id}-h`}>
        <div className="ap-head"><h2 id={`${id}-h`}>{item ? 'Sửa câu thử' : 'Thêm câu thử'}</h2></div>
        <div className="vt-field">
          <label htmlFor={`${id}-m`}>Tin nhắn của khách</label>
          <textarea id={`${id}-m`} rows={3} value={message} maxLength={BOT_TEST_LIMITS.message} onChange={(e) => setMessage(e.target.value)} />
        </div>
        <div className="vt-field">
          <label htmlFor={`${id}-i`}>Câu trả lời phải có (mỗi dòng một cụm, không phân biệt hoa thường)</label>
          <textarea id={`${id}-i`} rows={3} value={include} onChange={(e) => setInclude(e.target.value)} />
        </div>
        <div className="vt-field">
          <label htmlFor={`${id}-x`}>Không được có</label>
          <textarea id={`${id}-x`} rows={2} value={exclude} onChange={(e) => setExclude(e.target.value)} />
        </div>
        <div className="vt-field">
          <label htmlFor={`${id}-r`}>Tiêu chí chấm (Model phụ của công ty chấm đạt/trượt)</label>
          <textarea id={`${id}-r`} rows={3} value={rubric} maxLength={BOT_TEST_LIMITS.rubric} onChange={(e) => setRubric(e.target.value)} />
        </div>
        <p className="muted small">Cần ít nhất một trong ba loại tiêu chí. Công ty chưa đặt Model phụ thì tiêu chí chấm hiện "Chưa chấm được".</p>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="ap-end vt-end-row">
          {item && <button type="button" className="ghost plain vt-del" disabled={busy} onClick={() => remove.mutate()}>Xoá câu</button>}
          <span className="grow" />
          <button type="button" className="ghost plain" disabled={busy} onClick={onClose}>Huỷ</button>
          <button type="button" className="btn-primary" disabled={busy} onClick={submit}>Lưu</button>
        </div>
      </div>
    </div>
  )
}
