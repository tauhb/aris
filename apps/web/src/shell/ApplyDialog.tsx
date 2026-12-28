import { useEffect, useId, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { BotCompare } from './BotCompare.tsx'
import { draftKey, testsKey, versionsKey } from './bot-version-keys.ts'
import { revisionsKey } from './InstructionsHistory.tsx'

export type ApplyMode = { kind: 'restore'; version: number } | { kind: 'draft' }

const MAX_NOTE = 200
const noTrap = { current: null }
const code = (e: unknown): string | undefined => (e as { code?: string } | null)?.code
const wideCode = (e: unknown): boolean => (e as { data?: { code?: string } } | null)?.data?.code === 'WIDEN_NOT_ACCEPTED'

/**
 * Hộp Áp dụng nháp / Quay về bản N (bản vẽ màn 4): xem trước thay đổi, cảnh báo nới quyền, skill dùng chung,
 * và bộ câu thử tự chạy khi mở. Kết quả bộ thử chỉ để tham khảo, không chặn áp dụng.
 */
export function ApplyDialog({ botId, botName, mode, onClose, onApplied, runId: givenRun }: { botId: string; botName: string; mode: ApplyMode; onClose: () => void; onApplied?: (version: number) => void; /** Đã có lần chạy thử (ví dụ từ hộp Cải thiện bot): xem kết quả đó, không chạy lại bộ câu thử. */ runId?: string }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const target = mode.kind === 'draft' ? 'draft' as const : mode.version
  const titleId = useId()
  const [note, setNote] = useState('')
  const [accept, setAccept] = useState(false)
  const [restoreSkills, setRestoreSkills] = useState<string[]>([])
  const [comparing, setComparing] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [done, setDone] = useState<null | { version: number; skipped: Array<{ label: string; reason: string }> }>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  // Đang mở hộp So sánh chồng lên thì hộp này nhường Tab và Esc.
  const { requestClose } = useDialogTrap(comparing ? noTrap : boxRef, { onClose })

  const preview = useQuery({ queryKey: ['bot-apply-preview', botId, target], queryFn: () => rpc.bots.versions.preview({ botId, target }), staleTime: 0, gcTime: 0, refetchOnWindowFocus: false })
  const pv = preview.data

  // Chạy bộ câu thử một lần khi mở hộp.
  const run = useMutation({ mutationFn: () => rpc.bots.tests.run({ botId, candidate: mode.kind === 'draft' ? 'draft' : { version: mode.version } }) })
  const started = useRef(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: chỉ chạy một lần khi mở; mutate ổn định
  useEffect(() => { if (started.current || givenRun) return; started.current = true; run.mutate() }, [])
  const runId = givenRun ?? run.data?.runId ?? null
  // Hỏi mỗi 2 giây chỉ khi hộp còn mở (hook huỷ khi đóng) và lần chạy còn running.
  const status = useQuery({
    queryKey: [...testsKey(botId), 'status', runId], enabled: !!runId, gcTime: 0,
    queryFn: () => rpc.bots.tests.status({ botId, runId: runId! }),
    refetchInterval: (q) => (q.state.data?.status === 'running' ? 2000 : false),
  })
  const st = status.data

  const apply = useMutation({
    mutationFn: () => mode.kind === 'draft'
      ? rpc.bots.draft.apply({ botId, expectLive: pv!.live, restoreSkills: [], acceptWiden: accept, note: note.trim() || undefined })
      : rpc.bots.versions.restore({ botId, version: mode.version, expectLive: pv!.live, restoreSkills, acceptWiden: accept, note: note.trim() || undefined }),
    onSuccess: async (r) => {
      await Promise.all([['bots'], versionsKey(botId), draftKey(botId), revisionsKey(botId)].map((queryKey) => qc.invalidateQueries({ queryKey })))
      onApplied?.(r.version)
      if (r.skipped.length) setDone(r); else onClose()
    },
    onError: (e) => { if (code(e) === 'CONFLICT') { setConflict(true); void preview.refetch() } },
  })

  const widens = pv?.widens ?? []
  const needAccept = widens.length > 0
  const busy = apply.isPending
  const diffSkills = pv?.sharedSkills.filter((s) => s.differs) ?? []
  const overridden = pv?.sharedSkills.filter((s) => s.overridden) ?? []
  const title = mode.kind === 'draft' ? `Áp dụng nháp cho ${botName}` : `Quay về bản ${mode.version}`
  const err = apply.error && !conflict ? (wideCode(apply.error) ? 'Cần tích ô xác nhận bot sẽ có quyền rộng hơn.' : (apply.error as Error).message) : null

  if (comparing) {
    return <BotCompare botId={botId} botName={botName} initial={{ a: 'live', b: target }} onClose={() => setComparing(false)} />
  }
  return (
    <div className="settings-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} className="ap-dlg" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="ap-head">
          <h2 id={titleId}>{title}</h2>
          {pv && <span className="muted">{`Sẽ thành bản ${pv.live + 1}. Bot đổi ngay ở lượt tới; lịch sử giữ nguyên, quay về được.`}</span>}
        </div>
        {preview.isError && <p className="form-error" role="alert">{(preview.error as Error).message}</p>}
        {!pv && !preview.isError && <p className="muted">Đang xem trước…</p>}
        {done ? (
          <section className="ap-sec" aria-label="Mục bỏ qua">
            <h3>{`Đã thành bản ${done.version}`}</h3>
            <p className="muted small">{`Bỏ qua: ${done.skipped.map((s) => `${s.label} (${s.reason})`).join(' · ')}`}</p>
            <div className="ap-end"><button type="button" className="btn-primary" onClick={onClose}>Đóng</button></div>
          </section>
        ) : pv && <>
          <section className="ap-sec plain" aria-label="Thay đổi">
            <h3>{`Thay đổi so với bản ${pv.live}`}</h3>
            {pv.changes.length ? <ul>{pv.changes.map((c) => <li key={c}>{c}</li>)}</ul> : <p className="muted small">Không có thay đổi cấu hình.</p>}
            <button type="button" className="vc-link left" onClick={() => setComparing(true)}>Xem so sánh đầy đủ</button>
          </section>

          {mode.kind === 'draft' && overridden.length > 0 && (
            <section className="ap-sec box" aria-label="Skill dùng chung">
              <h3>Skill dùng chung</h3>
              {overridden.map((s) => (
                <p key={s.skillId} className="muted small">
                  {'Nội dung sửa trong nháp sẽ ghi vào skill '}<b>{s.name}</b>{'. '}
                  {s.otherBots.length > 0 && <>{s.otherBots.map((n, i) => <span key={n}>{i > 0 && ', '}<b>{n}</b></span>)}{' cũng dùng skill này nên cũng đổi theo. '}</>}
                  {'Hoàn tác được ở lịch sử skill.'}
                </p>
              ))}
            </section>
          )}
          {mode.kind === 'restore' && diffSkills.length > 0 && (
            <section className="ap-sec box" aria-label="Skill dùng chung">
              <h3>Skill dùng chung</h3>
              <p className="muted small">Nội dung các skill này khác với bản đã chọn. Mặc định giữ nguyên nội dung hiện tại.</p>
              {diffSkills.map((s) => (
                <label key={s.skillId} className="ap-check">
                  <input type="checkbox" checked={restoreSkills.includes(s.skillId)}
                    onChange={(e) => setRestoreSkills(e.target.checked ? [...restoreSkills, s.skillId] : restoreSkills.filter((x) => x !== s.skillId))} />
                  <span>{'Trả nội dung về: '}<b>{s.name}</b>{s.otherBots.length > 0 && <small>{` · ${s.otherBots.join(', ')} cũng dùng, sẽ đổi theo`}</small>}</span>
                </label>
              ))}
            </section>
          )}

          {needAccept && (
            <section className="ap-sec warn" aria-label="Cảnh báo quyền">
              <h3>{mode.kind === 'draft' ? 'Nháp này nới quyền' : `Bản ${mode.version} này nới quyền`}</h3>
              <ul>{widens.map((w) => <li key={w}>{w}</li>)}</ul>
              <label className="ap-check"><input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} /><span>Tôi hiểu bot sẽ có quyền rộng hơn</span></label>
            </section>
          )}

          {pv.skipped.length > 0 && (
            <section className="ap-sec plain" aria-label="Mục bỏ qua">
              <h3>Sẽ bỏ qua</h3>
              <span className="muted small">{pv.skipped.map((s) => `${s.label} (${s.reason})`).join(' · ')}</span>
            </section>
          )}
        </>}

        <section className="ap-sec box" aria-label="Bộ câu thử">
          <div className="ap-test-h">
            <h3>{!st ? 'Bộ câu thử' : st.status === 'running' ? `Bộ câu thử · đang chạy ${st.done}/${st.total}` : `Bộ câu thử · ${st.summary.candidatePass}/${st.results.length} đạt · bản ${st.baselineVersion} ${st.summary.baselinePass}/${st.results.length}`}</h3>
          </div>
          {run.isError && <p className="form-error small" role="alert">{`Không chạy được bộ câu thử: ${(run.error as Error).message}`}</p>}
          {run.data?.caseCount === 0 && <p className="muted small">Thêm câu thử để aris tự kiểm khi đổi cấu hình</p>}
          {st && st.total > 0 && <div role="progressbar" className="ap-bar" aria-label="Tiến độ bộ thử" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((st.done / st.total) * 100)}><div style={{ width: `${(st.done / st.total) * 100}%` }} /></div>}
          {st && st.stopReason && <p className="muted small">{`Đã dừng: ${st.stopReason}`}</p>}
          {st && <TestResultsTable st={st} candidateLabel={mode.kind === 'draft' ? 'Nháp' : `Bản ${st.candidateVersion ?? ''}`} />}
          {run.data?.caseCount !== 0 && <span className="faint small">{`Kết quả chỉ để tham khảo, không chặn áp dụng.${pv ? ` Lưu cùng bản ${pv.live + 1}.` : ''}`}</span>}
        </section>

        {!done && <>
          <div className="ap-note">
            <label htmlFor={`${titleId}-n`}>Ghi chú (tuỳ chọn)</label>
            <input id={`${titleId}-n`} type="text" value={note} maxLength={MAX_NOTE} onChange={(e) => setNote(e.target.value)} />
          </div>
          {conflict && <p className="form-error" role="alert">Bot vừa đổi, xem lại so sánh</p>}
          {err && <p className="form-error" role="alert">{err}</p>}
          <div className="ap-end">
            <button type="button" className="ghost plain" disabled={busy} onClick={onClose}>Huỷ</button>
            <button type="button" className="btn-primary" disabled={!pv || busy || (needAccept && !accept) || preview.isFetching}
              onClick={() => { setConflict(false); apply.mutate() }}>{mode.kind === 'draft' ? 'Áp dụng' : 'Quay về'}</button>
          </div>
        </>}
      </div>
    </div>
  )
}

type RunView = { baselineVersion: number; results: Array<Parameters<typeof TestRow>[0]['r'] & { caseId: string }> }

/** Bảng kết quả bộ câu thử (cột bản đang dùng và bản thử); dùng chung với khung Chạy thử của nháp. */
export function TestResultsTable({ st, candidateLabel, marks }: { st: RunView; candidateLabel: string; /** Mã câu thử cần gắn nhãn "từ câu bị chê". */ marks?: ReadonlySet<string> }) {
  if (st.results.length === 0) return null
  return (
    <div className="ap-tests">
      <span className="h">Câu</span><span className="h">{`Bản ${st.baselineVersion}`}</span><span className="h">{candidateLabel}</span>
      {st.results.map((r) => <TestRow key={r.caseId} r={r} fromFeedback={marks?.has(r.caseId)} />)}
    </div>
  )
}

function Cell({ r, regressed }: { r?: { passed: boolean | null } ; regressed?: boolean }) {
  if (!r) return <span className="pend">…</span>
  if (r.passed === null) return <span className="pend">Chưa chấm</span>
  return r.passed ? <span className="ok">Đạt</span> : <span className="no">{regressed ? 'Trượt · tụt' : 'Trượt'}</span>
}

function TestRow({ r, fromFeedback }: { fromFeedback?: boolean; r: { message: string; baseline?: { passed: boolean | null; reasons: string[] }; candidate?: { passed: boolean | null; reasons: string[] }; regressed: boolean } }) {
  return (
    <>
      <span className="q">{r.message}{fromFeedback && <span className="ap-chip">từ câu bị chê</span>}</span><Cell r={r.baseline} /><Cell r={r.candidate} regressed={r.regressed} />
      {r.regressed && r.candidate && r.candidate.reasons.length > 0 && <span className="why">{`Lý do (Model phụ chấm): ${r.candidate.reasons.join('; ')}`}</span>}
    </>
  )
}
