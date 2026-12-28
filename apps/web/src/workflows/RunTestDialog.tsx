// Hộp Chạy thử (spec 7.2): đầu vào theo `fields` của kích hoạt (thủ công, biểu mẫu) hoặc ô JSON (kích hoạt khác, mặc định lấy từ ghim);
// đồ có bước làm thật thì xác nhận. Lỗi hiện trong hộp và hộp giữ lại để thử lại.
// Với `real` (nút Chạy): cùng hộp nhưng chạy thật bản đã xuất bản, `trigger` là bước kích hoạt của PHIÊN BẢN đó.
import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import { normChoices, WORKFLOW_LIMITS, type GraphIssue, type Step } from '@aris/contracts/workflows'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { IssuesList } from './PublishDialog.tsx'

interface InField { key: string; label: string; type: 'text' | 'long' | 'email' | 'number' | 'choice' | 'bool'; choices: string[]; required: boolean }

// Giống trang biểu mẫu công khai (apps/api/src/workflows/public.ts) để chạy thử cho kết quả như người điền thật.
const NUMBER = /^-?\d{1,15}([.,]\d{1,10})?$/
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const TEXT_MAX = 500
const LONG_MAX = 5000

const asRecord = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/** Các trường để gõ tay; rỗng nếu kích hoạt không có trường. */
function fieldsOf(step: Step | undefined): InField[] {
  if (!step) return []
  const raw = asRecord(step.config).fields
  if (!Array.isArray(raw)) return []
  if (step.kind === 'trigger.manual') {
    return raw.map((f) => asRecord(f)).filter((f) => typeof f.key === 'string').map((f) => ({
      key: f.key as string, label: String(f.name ?? f.key), type: (['text', 'number', 'choice', 'bool'].includes(String(f.type)) ? f.type : 'text') as InField['type'],
      choices: Array.isArray(f.choices) ? normChoices(f.choices.map(String)) : [], required: f.required !== false,
    }))
  }
  if (step.kind === 'trigger.form') {
    return raw.map((f) => asRecord(f)).filter((f) => typeof f.key === 'string').map((f) => ({
      key: f.key as string, label: String(f.label ?? f.key), type: (['long', 'email', 'number', 'choice'].includes(String(f.type)) ? f.type : 'text') as InField['type'],
      choices: Array.isArray(f.choices) ? normChoices(f.choices.map(String)) : [], required: f.required === true,
    }))
  }
  return []
}

/** fields: hỏi theo trường; json: ô JSON; none: không cần đầu vào (chạy luôn nếu không có bước làm thật). */
export function triggerInputMode(step: Step | undefined): 'fields' | 'json' | 'none' {
  if (!step) return 'none'
  if (step.kind === 'trigger.manual' || step.kind === 'trigger.form') return fieldsOf(step).length > 0 ? 'fields' : 'none'
  return 'json'
}

const jsonBytes = (s: string) => new TextEncoder().encode(s).length

interface Props {
  trigger: Step | undefined
  /** Dữ liệu ghim của bước kích hoạt (mặc định cho ô JSON, gợi ý cho trường). */
  pin: unknown
  needConfirm: boolean
  effects: string[]
  busy: boolean
  error: string | null
  issues: GraphIssue[]
  /** Nơi giữ chữ đã gõ khi đóng hộp (nhầm) để mở lại không mất; chủ gọi xoá sau khi chạy xong. */
  draft?: MutableRefObject<{ sig: string; vals: Record<string, string | boolean>; json: string } | null>
  /** Chạy thật bản đã xuất bản số này (spec 5, trigger.manual): đổi lời, không dùng ghim. Chính hộp này là bước xác nhận; Enter trong ô nhập gửi luôn (không có hộp thứ hai), còn hộp không có ô nhập thì focus ở Huỷ. */
  real?: { version: number }
  /** NC25: đồ có Lặp hay Gọi workflow: nói rõ con chạy bản đã xuất bản và Lặp chỉ thử 3 phần tử đầu. */
  callsChildren?: boolean
  onRun(input: Record<string, unknown>): void
  onPick(stepId: string): void
  onClose(): void
}

export function RunTestDialog({ trigger, pin, needConfirm, effects, busy, error, issues, draft, real, callsChildren, onRun, onPick, onClose }: Props) {
  const boxRef = useRef<HTMLFormElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy })
  const mode = triggerInputMode(trigger)
  const fields = useMemo(() => fieldsOf(trigger), [trigger])
  const pinned = asRecord(pin)
  const sig = `${trigger?.id}|${fields.map((f) => `${f.key}:${f.type}`).join(',')}`
  const kept = draft?.current?.sig === sig ? draft.current : null
  const [vals, setVals] = useState<Record<string, string | boolean>>(() => kept?.vals ?? Object.fromEntries(fields.map((f) => {
    const p = pinned[f.key]
    return [f.key, f.type === 'bool' ? p === true : p == null ? '' : String(p)]
  })))
  // Bản mới đổi các trường (sau STALE): giữ chữ đã gõ cho trường còn cùng khoá và kiểu, trường mới để trống.
  const lastSig = useRef(sig)
  useEffect(() => {
    if (lastSig.current === sig) return
    lastSig.current = sig
    // Chỉ giữ khi kiểu giá trị còn khớp: trường chữ giữ chuỗi, trường bật/tắt giữ boolean; còn lại để trống.
    setVals((prev) => Object.fromEntries(fields.map((f) => {
      const old = prev[f.key]
      if (f.type === 'bool') return [f.key, old === true]
      return [f.key, typeof old === 'string' ? old : '']
    })))
  }, [sig, fields])
  const [json, setJson] = useState(() => kept?.json ?? JSON.stringify(pin !== undefined && pin !== null && typeof pin === 'object' && !Array.isArray(pin) ? pin : {}, null, 2))
  const [problem, setProblem] = useState<string | null>(null)
  // Chỉ giữ nháp khi người dùng thực sự sửa; chưa sửa thì lần mở sau lấy lại ghim mới nhất.
  const touched = useRef(false)
  const editVals = (next: Record<string, string | boolean>) => { touched.current = true; setVals(next) }
  const editJson = (t: string) => { touched.current = true; setJson(t) }
  useEffect(() => { if (draft && touched.current) draft.current = { sig, vals, json } }, [draft, sig, vals, json])
  const noRef = useRef<HTMLButtonElement>(null)
  // Đặt focus SAU useDialogTrap để đóng hộp trả focus về nút đã mở nó.
  // Không có ô nhập: focus ở Huỷ/Đóng để Enter lỡ tay không chạy thật. Có ô nhập thì focus ô đầu tiên.
  useEffect(() => {
    if (mode === 'none') noRef.current?.focus()
    else boxRef.current?.querySelector<HTMLElement>('input, select, textarea')?.focus()
  }, [mode])

  const submit = () => {
    if (busy) return
    setProblem(null)
    if (mode === 'json') {
      let v: unknown
      try { v = JSON.parse(json) } catch { setProblem('JSON không hợp lệ. Kiểm tra dấu ngoặc, dấu phẩy và dấu nháy.'); return }
      if (!v || typeof v !== 'object' || Array.isArray(v)) { setProblem('Đầu vào phải là một đối tượng JSON, ví dụ {"khoá": "giá trị"}.'); return }
      if (jsonBytes(JSON.stringify(v)) > WORKFLOW_LIMITS.stepDataBytes) { setProblem('Đầu vào quá 64 KB, hãy rút gọn.'); return }
      onRun(v as Record<string, unknown>)
      return
    }
    const input: Record<string, unknown> = {}
    for (const f of fields) {
      const raw = vals[f.key]
      if (f.type === 'bool') { input[f.key] = raw === true; continue }
      const s = f.type === 'long' ? String(raw ?? '').trim() : String(raw ?? '').replace(/\n/g, ' ').trim()
      // Trường tuỳ chọn để trống gửi chuỗi rỗng, giống người điền biểu mẫu thật.
      if (!s) { if (f.required) { setProblem(`Hãy ${f.type === 'choice' ? 'chọn' : 'nhập'} "${f.label}".`); return } input[f.key] = ''; continue }
      if (f.type === 'number') {
        if (!NUMBER.test(s)) { setProblem(`"${f.label}" phải là một con số.`); return }
        input[f.key] = Number(s.replace(',', '.'))
        continue
      }
      if (f.type === 'email' && (s.length > 254 || !EMAIL.test(s))) { setProblem(`"${f.label}" chưa đúng định dạng email.`); return }
      if (f.type === 'choice' && !f.choices.includes(s)) { setProblem(`"${f.label}": lựa chọn này không có trong danh sách, hãy chọn lại.`); return }
      if (s.length > (f.type === 'long' ? LONG_MAX : TEXT_MAX)) { setProblem(`"${f.label}" tối đa ${f.type === 'long' ? LONG_MAX : TEXT_MAX} ký tự.`); return }
      input[f.key] = s
    }
    if (jsonBytes(JSON.stringify(input)) > WORKFLOW_LIMITS.stepDataBytes) { setProblem('Đầu vào quá 64 KB, hãy rút gọn.'); return }
    onRun(input)
  }

  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <form ref={boxRef} className="ng sp-dialog wf-dlg" role="dialog" aria-modal="true" aria-labelledby="wf-test-title" onSubmit={(e) => { e.preventDefault(); if (!needConfirm) submit() }}>
        <h2 id="wf-test-title">{real ? `Chạy thật bản đã xuất bản ${real.version}` : 'Chạy thử workflow'}</h2>
        {real && <p className="sp-body">Lần chạy này làm thật theo bản đã xuất bản {real.version}, không phải bản nháp: gửi tin, ghi bảng, giao việc cho bot, chờ duyệt… sẽ thực sự diễn ra. Bạn là người chạy.</p>}
        {needConfirm && (
          <>
            <p className="sp-body"><strong>Bước này làm thật:</strong> gửi tin, ghi bảng, giao việc cho bot, chờ duyệt… Lần chạy thử sẽ thực sự thực hiện các bước sau.</p>
            <ul className="wf-effects">{effects.map((n) => <li key={n}>{n}</li>)}</ul>
            {callsChildren && <p className="wf-hint">Workflow con chạy bản đã xuất bản hiện hành của nó. Bước Lặp khi chạy thử chỉ chạy 3 phần tử đầu, và lịch sử ghi rõ "Đã thử 3 trên …".</p>}
          </>
        )}
        {mode === 'fields' && fields.map((f, n) => {
          const id = `wf-run-${n}`
          const label = `${f.label}${f.required ? '' : ' (không bắt buộc)'}`
          return f.type === 'bool'
            ? <label key={f.key} className="wf-check"><input type="checkbox" checked={vals[f.key] === true} onChange={(e) => editVals({ ...vals, [f.key]: e.target.checked })} />{f.label}</label>
            : (
              <div key={f.key} className="field">
                <label htmlFor={id}>{label}</label>
                {f.type === 'choice'
                  ? (
                    <select id={id} value={String(vals[f.key] ?? '')} onChange={(e) => editVals({ ...vals, [f.key]: e.target.value })}>
                      <option value="">Chọn…</option>
                      {f.choices.map((c) => <option key={c} value={c}>{c}</option>)}
                      {String(vals[f.key] ?? '') && !f.choices.includes(String(vals[f.key])) && <option value={String(vals[f.key])}>{`${String(vals[f.key])} (không còn trong danh sách)`}</option>}
                    </select>
                  )
                  : f.type === 'long'
                    ? <textarea id={id} rows={3} value={String(vals[f.key] ?? '')} onChange={(e) => editVals({ ...vals, [f.key]: e.target.value })} />
                    : <input id={id} value={String(vals[f.key] ?? '')} inputMode={f.type === 'number' ? 'decimal' : f.type === 'email' ? 'email' : undefined} autoComplete="off" onChange={(e) => editVals({ ...vals, [f.key]: e.target.value })} />}
              </div>
            )
        })}
        {mode === 'json' && (
          <div className="field">
            <label htmlFor="wf-run-json">Đầu vào của kích hoạt (JSON)</label>
            <textarea id="wf-run-json" className="wf-mono" rows={8} value={json} spellCheck={false} onChange={(e) => editJson(e.target.value)} />
            <span className="wf-hint">{pin != null && typeof pin === 'object' && !Array.isArray(pin) ? 'Mặc định lấy từ dữ liệu ghim của bước kích hoạt.' : pin != null ? 'Dữ liệu ghim của kích hoạt không phải đối tượng nên không dùng làm mặc định, bạn có thể gõ tay.' : 'Chưa ghim dữ liệu cho kích hoạt, bạn có thể gõ tay.'}</span>
          </div>
        )}
        {(problem ?? error) && <p className="form-error" role="alert">{problem ?? error}</p>}
        <IssuesList issues={issues} onPick={onPick} purpose="chạy thử" />
        <div className="ng-foot">
          <button ref={noRef} type="button" className="btn-text" disabled={busy} onClick={onClose}>{needConfirm || mode !== 'none' ? 'Huỷ' : 'Đóng'}</button>
          <button type={needConfirm ? 'button' : 'submit'} className="btn-primary" disabled={busy} onClick={needConfirm ? submit : undefined}>{busy ? 'Đang chạy…' : real ? 'Chạy' : 'Chạy thử'}</button>
        </div>
      </form>
    </div>
  )
}
