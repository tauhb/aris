// Phần dùng chung của các form cấu hình bước: ô có nhãn, ô số có kẹp, mã tự sinh, dữ liệu chọn (bot, bảng, người).
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Graph, Step } from '@aris/contracts/workflows'
import { copyText } from '../../chat/text.ts'
import { Icon } from '../../components/Icon.tsx'
import { useRpc } from '../../lib/rpc.ts'
import type { VarOption } from '../vars.ts'

/** Mọi form nhận cùng bộ đầu vào; `cfg` là config hiện tại (có thể dở dang), `set` gộp phần đổi vào config. */
export interface FormProps {
  step: Step
  cfg: any
  set(patch: Record<string, unknown>): void
  /** Thay cả config (đổi đích gửi tin, đổi chế độ). */
  replace(next: Record<string, unknown>): void
  spaceId: string
  workflowId: string
  /** Thông tin kích hoạt từ `workflows.get` (địa chỉ webhook, link biểu mẫu); null khi chưa có. */
  trigger: { webhookUrl: string | null; formUrl: string | null }
  /** Hiện hộp khoá một lần (khoá webhook mới). */
  onKey(secret: string): void
  options: VarOption[]
  /** Kích hoạt của đồ đang sửa (gửi tin "trả lời" chỉ dùng được với tin kênh). */
  triggerKind: string | null
  locked: ReadonlySet<string>
  /** Mã trường của bước này đang được bước khác dùng qua {{tên.mã}}: không được đổi mã. */
  usedKeys: ReadonlySet<string>
  /** Chọn bảng cho ô bảng đang trống: điền bảng, nối lại cột theo tên, giữ bộ lọc/sắp xếp/giá trị. Trả cảnh báo (rỗng nếu êm); null khi không dùng được (form tự đổi như thường). */
  pickTable?(tableId: string): Promise<string[] | null>
  /** Kích hoạt dòng bảng: có `count` biến `values.<tên>` đổi được sang `cols.<mã cột>`; `unresolved`: tên cột không đổi được (trùng tên hoặc đã xoá); `run` đổi cả đồ. Không có gì để đổi hay báo thì không hiện. */
  convert?: { count: number; unresolved: string[]; run(): void }
  /** Dữ liệu thử cho xem trước công thức (ghim, rồi lần thử gần nhất): `has` theo tên bước, `vars` đọc một biến. */
  sample?: { has(stepName: string): boolean; vars(ref: { stepId: string; path: string[] }): unknown }
  /** Đồ đang sửa (dạng tên): Song song tìm Gộp của nó, Gộp chọn Song song. */
  graph?: Graph
  /**
   * Thông tin của một ô danh sách (Lặp, duyệt cả lô): `cols` là cột của bảng nguồn khi danh sách là dòng của Tìm dòng (null nếu không);
   * `items` là gợi ý `{{Phần tử.…}}` theo cột và theo dữ liệu thử.
   */
  listInfo?(list: string): { cols: Array<{ id: string; name: string }> | null; items: VarOption[] }
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: (id: string) => ReactNode }) {
  const id = useId()
  return <div className="wf-f"><label htmlFor={id}>{label}</label>{children(id)}{hint && <small className="wf-hint">{hint}</small>}</div>
}

export function Check({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange(v: boolean): void; disabled?: boolean }) {
  return <label className="wf-chk"><input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /><span>{label}</span></label>
}

export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))

/**
 * Ô số nguyên có kẹp theo schema. Giữ chữ đang gõ riêng: ô trống không ghi gì (không thành NaN),
 * gõ quá trần thì ghi giá trị đã kẹp, rời ô thì ô hiện giá trị đã chốt.
 */
export function NumField({ label, value, min, max, onCommit, hint, step = 1 }: { label: string; value: number; min: number; max: number; onCommit(n: number): void; hint?: ReactNode; step?: number }) {
  const [text, setText] = useState(String(value))
  useEffect(() => { setText((t) => (Number(t) === value && t.trim() !== '' ? t : String(value))) }, [value])
  return (
    <Field label={label} hint={hint}>
      {(id) => (
        <input id={id} type="number" inputMode="numeric" min={min} max={max} step={step} value={text}
          onChange={(e) => {
            setText(e.target.value)
            const n = Number(e.target.value)
            if (e.target.value.trim() !== '' && Number.isFinite(n)) onCommit(clamp(Math.round(n), min, max))
          }}
          onBlur={() => setText(String(value))} />
      )}
    </Field>
  )
}

const stripMarks = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd')
/** Mã từ tên: bỏ dấu, chữ thường, ký tự lạ thành `_`, đúng KeyZ (bắt đầu bằng chữ, tối đa 40). Tên không ra chữ nào thì trả `fallback`. */
export function keyOfName(name: string, fallback = 'item'): string {
  let k = stripMarks(name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
  if (!k) return fallback
  if (!/^[a-z]/.test(k)) k = `${fallback}_${k}`
  return k.slice(0, 40).replace(/_+$/, '')
}
/** Mã đang gõ tay: chỉ ép về ký tự hợp lệ (giữ `_` cuối để gõ tiếp). */
export function sanitizeKey(raw: string): string {
  const k = stripMarks(raw).toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 40)
  return /^[a-z]/.test(k) || k === '' ? k : `n${k}`.slice(0, 40)
}
/** Mã chưa dùng: `base`, `base_2`, `base_3`… (không vượt 40 ký tự). */
export function uniqueKey(base: string, taken: Iterable<string>): string {
  const used = new Set(taken)
  if (!used.has(base)) return base
  for (let n = 2; ; n++) {
    const suffix = `_${n}`
    const k = `${base.slice(0, 40 - suffix.length)}${suffix}`
    if (!used.has(k)) return k
  }
}
/**
 * Mã mới khi đổi tên một dòng: dòng còn mã tự sinh (khớp tên cũ hoặc mã mẫu) thì sinh lại theo tên mới;
 * mã đã bị nối cổng (locked) hoặc đã sửa tay thì giữ nguyên để không đứt đường nối và biến.
 */
export function nextKey(row: { key: string; name: string }, newName: string, others: string[], opt: { locked: boolean; placeholder: RegExp; fallback: string; reserved?: string[] }): string {
  const taken = [...others, ...(opt.reserved ?? [])]
  const wasAuto = row.key === uniqueKey(keyOfName(row.name, opt.fallback), taken) || opt.placeholder.test(row.key)
  if (opt.locked || !wasAuto) return row.key
  return uniqueKey(keyOfName(newName, opt.fallback), taken)
}

// ---------- dữ liệu chọn ----------

export function useSpaceBots(spaceId: string) {
  const rpc = useRpc()
  // Cùng khoá với Editor; lọc thêm theo space phòng khi máy chủ trả lẫn bot space khác.
  return useQuery({ queryKey: ['bots', spaceId], queryFn: () => rpc.bots.list({ spaceId }), select: (l) => l.filter((b) => !b.spaceId || b.spaceId === spaceId) })
}
export function useSpaceTables(spaceId: string) {
  const rpc = useRpc()
  return useQuery({ queryKey: ['tables', spaceId], queryFn: () => rpc.tables.list({ spaceId }) })
}
export function useTable(tableId: string) {
  const rpc = useRpc()
  return useQuery({ queryKey: ['table', tableId], queryFn: () => rpc.tables.get({ tableId }), enabled: !!tableId })
}
export function useSpaceMembers(spaceId: string) {
  const rpc = useRpc()
  return useQuery({ queryKey: ['space-members', spaceId], queryFn: () => rpc.spaces.members({ spaceId }) })
}

/** Focus ban đầu của hộp thoại: vào chính hộp (tabIndex -1) trừ khi một phần tử bên trong đã tự lấy focus (autoFocus). */
export function useInitialFocus(ref: { current: HTMLElement | null }, selector?: string) {
  // Gọi sau useDialogTrap (nó nhớ chỗ đã focus lúc mở để trả lại khi đóng), nên không dùng autoFocus trong hộp: autoFocus chạy trước và làm hộp "nhớ" nhầm nút bên trong.
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const target = selector ? el.querySelector<HTMLElement>(selector) : null
    if (target) target.focus()
    else if (!el.contains(document.activeElement)) el.focus()
  }, [ref, selector])
}

const MEMBERS_MAX = 20
/** Chọn nhiều người của space bằng hộp chọn; người đã rời vẫn hiện (để bỏ chọn được). `max`: trần số người (mặc định 20). */
export function MemberPicker({ spaceId, label, value, max = MEMBERS_MAX, onChange }: { spaceId: string; label: string; value: string[]; max?: number; onChange(v: string[]): void }) {
  const members = useSpaceMembers(spaceId)
  const list = members.data ?? []
  // Chưa tải được danh sách (đang tải hoặc lỗi) thì chưa kết luận ai đã rời space.
  const gone = members.data ? value.filter((id) => !list.some((m) => m.userId === id)) : []
  const toggle = (id: string, on: boolean) => onChange(on ? [...value, id] : value.filter((x) => x !== id))
  const full = value.length >= max
  return (
    <fieldset className="wf-f wf-set" aria-busy={members.isPending || undefined}>
      <legend>{label}</legend>
      {members.isPending && <small className="wf-hint" role="status">Đang tải danh sách người…</small>}
      {members.error != null && <small className="form-error" role="alert">Không tải được danh sách người trong space.</small>}
      {list.map((m) => <label key={m.userId} className="wf-chk"><input type="checkbox" checked={value.includes(m.userId)} disabled={full && !value.includes(m.userId)} onChange={(e) => toggle(m.userId, e.target.checked)} /><span>{m.name}</span></label>)}
      {gone.map((id) => <label key={id} className="wf-chk"><input type="checkbox" checked onChange={() => toggle(id, false)} /><span>Người đã rời space</span></label>)}
      <small className="wf-hint">{full ? `Đã chọn đủ ${max} người, bỏ bớt một người để chọn thêm.` : `Tối đa ${max} người.`}</small>
    </fieldset>
  )
}

/** Kênh của space (theo spaceId của kênh, người gọi thấy: kênh mình nối + kênh được giao trực). */
export function useSpaceChannels(spaceId: string) {
  const rpc = useRpc()
  const chans = useQuery({ queryKey: ['channels'], queryFn: () => rpc.channels.list() })
  const seen = new Set<string>()
  const all = [...(chans.data?.mine ?? []), ...(chans.data?.staffed ?? [])].filter((c) => !seen.has(c.id) && !!seen.add(c.id))
  return { channels: all.filter((c) => c.spaceId === spaceId), pending: chans.isPending, error: chans.error }
}

/** Phòng và cuộc trò chuyện của một kênh (tối đa 200, mới nhất trước); kênh không thấy được: NOT_FOUND. */
export function useChannelTargets(workflowId: string, channelId: string, q = '') {
  const rpc = useRpc()
  return useQuery({
    queryKey: ['workflow-channel-targets', workflowId, channelId, q],
    // Giữ danh sách cũ khi đổi từ khoá tìm; đổi kênh hoặc workflow thì không (tránh chọn nhầm cuộc trò chuyện của kênh khác).
    placeholderData: (prev, prevQuery) => (prevQuery && prevQuery.queryKey[1] === workflowId && prevQuery.queryKey[2] === channelId ? prev : undefined),
    enabled: !!channelId,
    retry: false,
    queryFn: () => rpc.workflows.channelTargets({ id: workflowId, channelId, ...(q ? { q } : {}) }),
  })
}

/** Nút việc không hoàn lại được: bấm lần đầu hỏi lại ngay tại chỗ, xác nhận mới chạy. */
export function ConfirmAction({ label, icon, iconOnly, question, confirmLabel, disabled, className = 'btn-text', onConfirm }: { label: string; icon?: 'key' | 'trash'; /** Nút chỉ có icon (nhãn ở aria-label), cho hàng chật. */ iconOnly?: boolean; question: string; confirmLabel: string; disabled?: boolean; className?: string; onConfirm(): void }) {
  const [ask, setAsk] = useState(false)
  if (!ask) return <button type="button" className={className} disabled={disabled} aria-label={iconOnly ? label : undefined} onClick={() => setAsk(true)}>{icon && <Icon name={icon} />}{iconOnly ? null : label}</button>
  return (
    <div className="wf-confirm" role="group" aria-label={label}>
      <p className="wf-note warn" role="alert">{question}</p>
      <div className="wf-acts">
        <button type="button" className="btn-text" disabled={disabled} onClick={() => { setAsk(false); onConfirm() }}>{confirmLabel}</button>
        <button type="button" className="btn-text" onClick={() => setAsk(false)}>Huỷ</button>
      </div>
    </div>
  )
}

export function CopyLine({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<'yes' | 'no' | null>(null)
  const copy = async () => { try { await copyText(text); setState('yes') } catch { setState('no') } }
  return (
    <>
      <div className="wf-copy">
        <code className="wf-url">{text}</code>
        <button type="button" className="btn-text" aria-label={`Chép ${label}`} onClick={() => void copy()}><Icon name={state === 'yes' ? 'check' : 'copy'} />{state === 'yes' ? 'Đã chép' : 'Chép'}</button>
      </div>
      {state === 'no' && <small className="form-error" role="alert">Không sao chép được. Hãy bôi đen rồi chép tay.</small>}
    </>
  )
}

/** Cảnh báo sau khi chọn bảng cho ô trống (cột không nối được...). */
export function PickWarnings({ list }: { list: string[] }) {
  if (list.length === 0) return null
  return <div className="wf-note warn" role="status"><ul className="wf-pick-warn">{list.map((w) => <li key={w}>{w}</li>)}</ul></div>
}

/**
 * Chọn bảng cho ô đang trống: một lần chọn tại một thời điểm (kết quả của lần chọn cũ bị bỏ), ô khoá khi đang tải,
 * tải cột lỗi thì KHÔNG đổi gì ở config mà báo lỗi để chọn lại. `fallback` chỉ chạy khi nối cột không dùng được (form tự điền bảng, giữ nguyên phần còn lại).
 */
export function useTablePick(pickTable: FormProps['pickTable']) {
  const [warn, setWarn] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const seq = useRef(0)
  const clear = () => { seq.current++; setWarn([]); setError(null); setBusy(false) }
  const run = (tableId: string, fallback: () => void) => {
    setWarn([]); setError(null)
    if (!pickTable) { fallback(); return }
    const n = ++seq.current
    setBusy(true)
    void pickTable(tableId).then(
      (w) => { if (n !== seq.current) return; setBusy(false); if (w) setWarn(w); else fallback() },
      (e) => { if (n !== seq.current) return; setBusy(false); setError(e instanceof Error && e.message ? e.message : 'lỗi không rõ') },
    )
  }
  return { warn, busy, error, run, clear }
}

export function PickStatus({ pick }: { pick: { warn: string[]; busy: boolean; error: string | null } }) {
  return (
    <>
      {pick.busy && <small className="wf-hint" role="status">Đang tải cột của bảng…</small>}
      {pick.error != null && <p className="form-error" role="alert">{`Không tải được cột của bảng (${pick.error}). Chưa đổi gì, hãy chọn lại bảng.`}</p>}
      <PickWarnings list={pick.warn} />
    </>
  )
}
