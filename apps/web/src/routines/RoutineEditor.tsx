import { useEffect, useMemo, useState } from 'react'
import { RoutinePermits } from './RoutinePermits.tsx'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { OPS_BY_TYPE, type Filter, type FilterOp } from '@aris/contracts/tables'
import { copyText } from '../chat/text.ts'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { useRpc } from '../lib/rpc.ts'
import { DEFAULT_TZ, fmtLong, fromLocalInput, runsHead, toLocalInput, type RoutineDetail, type RoutineItem, type Trigger } from './format.ts'
import { Overlay } from './Overlay.tsx'
import { Field, SCHED_BLANK, ScheduleFields, TzField, schedFormOf, scheduleOf, type Every } from './ScheduleFields.tsx'

type Bot = { id: string; name: string; mascot: string }
type Kind = Trigger['kind']
type Source = 'file' | 'command' | 'url'
interface Form {
  kind: Kind; every: Every; at: string; minute: string; weekday: string; day: string; minutes: string; cron: string
  source: Source; target: string; selector: string; intervalMin: string; events: string[]; branches: string; onceAt: string; remind: boolean
  /** Dòng mới trong bảng: bảng, và một điều kiện lọc tuỳ chọn (cột '' là không lọc). */
  tableId: string; fColumn: string; fOp: string; fValue: string
  /** Điều kiện thứ 2 trở đi của routine đã lưu (tạo bằng bot hay API): giữ nguyên khi lưu, form chỉ sửa điều kiện đầu. */
  fExtra: Filter[]
}

const KINDS: Array<[Kind, string]> = [['schedule', 'Theo lịch'], ['watch', 'Khi có thay đổi'], ['webhook', 'Webhook'], ['github', 'GitHub'], ['table_row', 'Dòng mới trong bảng'], ['once', 'Một lần']]
const EVENTS = ['push', 'pull_request', 'issues', 'release', 'workflow_run']
/** Cột lọc được ở đây: chữ, số, ngày, lựa chọn. Cột người cần người xem nên không dùng cho routine (không có người xem). */
const FILTER_TYPES = ['text', 'number', 'date', 'select']
const OP_LABEL: Partial<Record<FilterOp, string>> = {
  contains: 'chứa', not_contains: 'không chứa', eq: 'bằng', neq: 'khác', starts_with: 'bắt đầu bằng', empty: 'để trống', not_empty: 'có giá trị',
  lt: 'nhỏ hơn', lte: 'nhỏ hơn hoặc bằng', gt: 'lớn hơn', gte: 'lớn hơn hoặc bằng', before: 'trước ngày', after: 'sau ngày', on_or_before: 'đến hết ngày', on_or_after: 'từ ngày',
  is: 'là', is_not: 'không phải',
}
const opsOf = (type: string): FilterOp[] => (OPS_BY_TYPE[type as keyof typeof OPS_BY_TYPE] ?? []).filter((o) => o in OP_LABEL && !(type === 'select' && o !== 'is' && o !== 'is_not' && o !== 'empty' && o !== 'not_empty'))
const TARGET_LABEL: Record<Source, string> = { file: 'Đường dẫn tệp', command: 'Lệnh', url: 'Địa chỉ trang' }

const blank = (tz: string): Form => ({
  kind: 'schedule', ...SCHED_BLANK, source: 'file', target: '', selector: '', intervalMin: '15',
  events: ['push'], branches: '', onceAt: toLocalInput(new Date(Date.now() + 3_600_000), tz), remind: false,
  tableId: '', fColumn: '', fOp: '', fValue: '', fExtra: [],
})

function formOf(t: Trigger, tz: string): Form {
  const f = blank(tz)
  switch (t.kind) {
    case 'schedule': return { ...f, kind: 'schedule', ...schedFormOf(t) }
    case 'watch': return { ...f, kind: 'watch', source: t.source, target: t.target, selector: t.selector ?? '', intervalMin: String(t.intervalMin) }
    case 'github': return { ...f, kind: 'github', events: t.events, branches: (t.branches ?? []).join(', ') }
    case 'table_row': { const x = t.filters?.[0]; return { ...f, kind: 'table_row', tableId: t.tableId, fColumn: x?.column ?? '', fOp: x?.op ?? '', fValue: x?.value === undefined || x.value === null ? '' : String(x.value), fExtra: t.filters?.slice(1) ?? [] } }
    case 'once': return { ...f, kind: 'once', onceAt: toLocalInput(new Date(t.at), tz), remind: !!t.remind }
    case 'webhook': return { ...f, kind: 'webhook' }
  }
}

/** Số để nguyên dạng người nhập gõ: giá trị sai đi tới server để báo lỗi tiếng Việt. */
function triggerOf(f: Form, tz: string, colType?: string): unknown {
  switch (f.kind) {
    case 'webhook': return { kind: 'webhook' }
    case 'table_row': {
      if (!f.fColumn || !f.fOp) return { kind: 'table_row', tableId: f.tableId, ...(f.fExtra.length ? { filters: f.fExtra } : {}) }
      const noValue = f.fOp === 'empty' || f.fOp === 'not_empty'
      const first = { column: f.fColumn, op: f.fOp, ...(noValue ? {} : { value: colType === 'number' && f.fValue.trim() !== '' && Number.isFinite(Number(f.fValue)) ? Number(f.fValue) : f.fValue }) }
      return { kind: 'table_row', tableId: f.tableId, filters: [first, ...f.fExtra] }
    }
    case 'github': { const branches = f.branches.split(',').map((b) => b.trim()).filter(Boolean); return { kind: 'github', events: f.events, ...(branches.length ? { branches } : {}) } }
    case 'once': return { kind: 'once', at: fromLocalInput(f.onceAt, tz), ...(f.remind ? { remind: true } : {}) }
    case 'watch': return { kind: 'watch', source: f.source, target: f.target, ...(f.source === 'url' && f.selector.trim() ? { selector: f.selector.trim() } : {}), intervalMin: Number(f.intervalMin) }
    case 'schedule': break
  }
  return scheduleOf(f)
}

/** "Như {bot} (DeepSeek · mock-a)": lịch việc chạy bằng model của bot (ô Model của editor, dòng Model ở trang Lịch việc). */
export function useRoutineModelLabel(bot: Bot): string {
  const rpc = useRpc()
  const models = useQuery({ queryKey: ['models'], queryFn: () => rpc.models.list() })
  const bots = useQuery({ queryKey: ['bots'], queryFn: () => rpc.bots.list({}) })
  const row = bots.data?.find((b) => b.id === bot.id)
  const cred = models.data?.find((c) => c.id === row?.modelProvider)
  return row?.modelId ? `Như ${bot.name} (${cred ? `${cred.label} · ` : ''}${row.modelId})` : `Như ${bot.name}`
}

/** Mở editor routine: tải routine (nếu sửa) rồi mới dựng form để giá trị đầu đúng. */
/** `draft` (NC23a, từ menu Thêm trên tin): tên và chỉ dẫn điền sẵn cho routine mới; kiểu chạy để trống cho người chọn. */
export function RoutineEditor({ routineId, bot, onClose, onHistory, draft }: { routineId: string | null; bot: Bot; onClose(): void; onHistory?(r: RoutineItem): void; draft?: { name: string; instruction: string } }) {
  const rpc = useRpc()
  const q = useQuery({ queryKey: ['routine', routineId], queryFn: () => rpc.routines.get({ id: routineId! }), enabled: !!routineId, gcTime: 0 })
  if (routineId && !q.data) {
    if (!q.error) return null
    return (
      <Overlay onClose={onClose}>
        <div className="rt-editor" role="dialog" aria-modal="true" aria-label="Sửa routine">
          <header className="rt-ehead"><Mascot id={bot.mascot} size={22} /><button type="button" className="icon-btn rt-x" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button></header>
          <p className="form-error rt-pad" role="alert">{(q.error as Error).message}</p>
        </div>
      </Overlay>
    )
  }
  return <EditorForm initial={q.data ?? null} bot={bot} onClose={onClose} onHistory={onHistory} draft={draft} />
}

function EditorForm({ initial, bot, onClose, onHistory, draft: seed }: { initial: RoutineDetail | null; bot: Bot; onClose(): void; onHistory?(r: RoutineItem): void; draft?: { name: string; instruction: string } }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const [saved, setSaved] = useState(initial)
  const [name, setName] = useState(initial?.name ?? seed?.name ?? '')
  const [instruction, setInstruction] = useState(initial?.instruction ?? seed?.instruction ?? '')
  // Có nháp từ tin: chưa chọn "Chạy khi" thì chưa lưu, chưa chạy thử được.
  const [picked, setPicked] = useState(!!initial || !seed)
  const [notify, setNotify] = useState<'always' | 'when_new'>(initial?.notify ?? 'always')
  const [chosenTz, setChosenTz] = useState<string | null>(initial?.timezone ?? null)
  const [form, setForm] = useState<Form>(() => (initial ? formOf(initial.trigger, initial.timezone) : blank(DEFAULT_TZ)))
  // Key chỉ nằm trong state này: đóng editor là mất, không vào cache.
  const [key, setKey] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const canEdit = saved ? saved.canEdit : true
  const patch = (p: Partial<Form>) => { setForm((f) => ({ ...f, ...p })); setNotice(null); if (p.kind) setPicked(true) }
  const shown = (k: Kind) => picked && form.kind === k

  const bots = useQuery({ queryKey: ['bots'], queryFn: () => rpc.bots.list({}) })
  const spaceId = saved?.spaceId ?? bots.data?.find((b) => b.id === bot.id)?.spaceId
  const isTable = form.kind === 'table_row'
  const tables = useQuery({ queryKey: ['tables', spaceId], queryFn: () => rpc.tables.list({ spaceId: spaceId! }), enabled: isTable && !!spaceId })
  const tableQ = useQuery({ queryKey: ['table', form.tableId], queryFn: () => rpc.tables.get({ tableId: form.tableId }), enabled: isTable && !!form.tableId })
  const filterCols = (tableQ.data?.columns ?? []).filter((c) => !c.archived && FILTER_TYPES.includes(c.type))
  const colType = filterCols.find((c) => c.id === form.fColumn)?.type

  const tz0 = chosenTz ?? DEFAULT_TZ
  const draft = useMemo(() => triggerOf(form, tz0, colType), [form, tz0, colType])
  const needsTarget = !picked || (form.kind === 'watch' && !form.target.trim()) || (isTable && !form.tableId)
  const preview = useQuery({
    queryKey: ['routine-preview', JSON.stringify(draft), chosenTz],
    queryFn: () => rpc.routines.preview({ trigger: draft, ...(chosenTz ? { timezone: chosenTz } : {}) }),
    enabled: !needsTarget, retry: false, placeholderData: keepPreviousData, gcTime: 0,
  })
  const tz = chosenTz ?? preview.data?.timezone ?? DEFAULT_TZ
  // biome-ignore lint/correctness/useExhaustiveDependencies: routine mới lấy múi giờ của người dùng ở lần xem trước đầu tiên, chỉ một lần
  useEffect(() => { if (!chosenTz && preview.data?.timezone) setChosenTz(preview.data.timezone) }, [preview.data?.timezone])

  const modelLabel = useRoutineModelLabel(bot)

  const refresh = () => qc.invalidateQueries({ queryKey: ['routines'] })
  const act = async <T,>(fn: () => Promise<T>): Promise<T | null> => {
    setBusy(true); setError(null); setNotice(null)
    try { return await fn() } catch (e) { setError((e as Error).message); return null } finally { setBusy(false) }
  }
  /** Lưu trước, trả routine đã lưu và key nếu vừa được cấp. */
  const persist = async () => {
    const trigger = triggerOf(form, tz, colType)
    const out = saved
      ? await rpc.routines.update({
        id: saved.id, name, instruction, notify,
        ...(tz !== saved.timezone ? { timezone: tz } : {}),
        ...(JSON.stringify(trigger) !== JSON.stringify(triggerOf(formOf(saved.trigger, saved.timezone), saved.timezone, colType)) ? { trigger } : {}),
      })
      : await rpc.routines.create({ botId: bot.id, name, instruction, trigger, notify, timezone: tz })
    setSaved(out.routine)
    if (out.key) setKey(out.key)
    await refresh()
    return out
  }
  const save = async () => { const out = await act(persist); if (out && !out.key) onClose() }
  const runNow = () => act(async () => {
    const out = await persist()
    await rpc.routines.runNow({ id: out.routine.id })
    await refresh()
    setNotice(`Đã gửi cho ${bot.name}. Kết quả sẽ hiện trong chat.`)
  })
  const rotate = () => act(async () => {
    const { key: k } = await rpc.routines.rotateKey({ id: saved!.id })
    setKey(k); setCopied(false)
  })
  const remove = async () => {
    const ok = await act(async () => { await rpc.routines.delete({ id: saved!.id }); await refresh(); return true })
    if (ok) onClose()
    else setConfirming(false)
  }

  const isHook = form.kind === 'webhook' || form.kind === 'github'
  const hookReady = !!saved && saved.trigger.kind === form.kind
  const hookUrl = saved ? `${location.origin}/hooks/${form.kind === 'github' ? 'github' : 'routines'}/${saved.id}` : ''
  const curl = `curl -X POST '${hookUrl}' -H 'X-Aris-Key: ${key ?? '<key>'}' -H 'content-type: application/json' -d '{"vi_du":"noi dung"}'`
  const title = name.trim() || saved?.name || 'Lịch việc mới'
  const off = !canEdit

  return (
    <Overlay onClose={confirming ? () => setConfirming(false) : onClose}>
      <div className="rt-editor" role="dialog" aria-modal="true" aria-labelledby="rt-e-h">
        <header className="rt-ehead">
          <Mascot id={bot.mascot} size={22} /><h2 id="rt-e-h">{title}</h2>
          <button type="button" className="icon-btn rt-x" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button>
          {canEdit && (
            <div className="rt-acts">
              <button type="button" className="cmp-btn" disabled={busy || !picked} onClick={() => void runNow()}><Icon name="play" />Chạy thử</button>
              {saved && <button type="button" className="cmp-btn danger" disabled={busy} onClick={() => setConfirming(true)}>Xoá</button>}
              <button type="button" className="btn-primary" disabled={busy || !picked} onClick={() => void save()}>Lưu</button>
            </div>
          )}
        </header>
        <div className="rt-body">
          {(error || notice) && <p className={error ? 'form-error' : 'rt-notice'} role={error ? 'alert' : 'status'}>{error ?? notice}</p>}
          <Field label="Tên">{(id) => <input id={id} value={name} maxLength={200} disabled={off} onChange={(e) => setName(e.target.value)} />}</Field>
          <Field label={`${bot.name} sẽ làm gì`}>{(id) => <textarea id={id} value={instruction} disabled={off} onChange={(e) => setInstruction(e.target.value)} />}</Field>
          {saved && <RoutinePermits routineId={saved.id} />}
          <div className="rt-f"><span className="rt-lbl">Chạy khi</span>
            <fieldset className="rt-kinds" aria-label="Kiểu trigger">
              {KINDS.map(([k, l]) => <button type="button" key={k} aria-pressed={picked && form.kind === k} disabled={off} onClick={() => patch({ kind: k })}>{l}</button>)}
            </fieldset>
            {!picked && <span className="rt-faint rt-small">Chọn khi nào chạy để lưu.</span>}
          </div>
          {shown('schedule') && <ScheduleFields value={form} onChange={patch} tz={tz} onTz={setChosenTz} off={off} />}
          {shown('once') && (
            <div className="rt-grid">
              <Field label="Lúc">{(id) => <input id={id} type="datetime-local" className="num" value={form.onceAt} disabled={off} onChange={(e) => patch({ onceAt: e.target.value })} />}</Field>
              <TzField tz={tz} off={off} onChange={setChosenTz} />
            </div>
          )}
          {shown('watch') && <>
            <div className="rt-grid">
              <Field label="Nguồn">{(id) => (
                <select id={id} value={form.source} disabled={off} onChange={(e) => patch({ source: e.target.value as Source })}>
                  <option value="file">Tệp trên máy</option><option value="command">Output lệnh</option><option value="url">Trang web</option>
                </select>)}</Field>
              <Field label="Kiểm mỗi (phút)">{(id) => <input id={id} className="num" inputMode="numeric" value={form.intervalMin} disabled={off} onChange={(e) => patch({ intervalMin: e.target.value })} />}</Field>
            </div>
            <Field label={TARGET_LABEL[form.source]}>{(id) => <input id={id} className={form.source === 'url' ? '' : 'rt-mono'} value={form.target} disabled={off} placeholder={form.source === 'url' ? 'https://' : ''} onChange={(e) => patch({ target: e.target.value })} />}</Field>
            {form.source === 'url'
              ? <Field label="Chỉ lấy đoạn chứa chữ">{(id) => <input id={id} value={form.selector} disabled={off} onChange={(e) => patch({ selector: e.target.value })} />}</Field>
              : <p className="rt-warn"><Icon name="warn" />{`Mỗi lần kiểm sẽ đánh thức máy của ${bot.name}. Dùng kiểu trang web nếu có thể.`}</p>}
          </>}
          {shown('github') && <>
            <div className="rt-f"><span className="rt-lbl">Sự kiện</span>
              <fieldset className="rt-kinds" aria-label="Sự kiện GitHub">
                {[...new Set([...EVENTS, ...form.events])].map((ev) => (
                  <button type="button" key={ev} aria-pressed={form.events.includes(ev)} disabled={off} onClick={() => patch({ events: form.events.includes(ev) ? form.events.filter((x) => x !== ev) : [...form.events, ev] })}>{ev}</button>
                ))}
              </fieldset>
            </div>
            <Field label="Nhánh">{(id) => <input id={id} value={form.branches} disabled={off} placeholder="Để trống là mọi nhánh; nhiều nhánh cách nhau bằng dấu phẩy" onChange={(e) => patch({ branches: e.target.value })} />}</Field>
          </>}
          {shown('table_row') && <>
            <Field label="Bảng">{(id) => (
              <select id={id} value={form.tableId} disabled={off} onChange={(e) => patch({ tableId: e.target.value, fColumn: '', fOp: '', fValue: '', fExtra: [] })}>
                <option value="">Chọn bảng</option>
                {form.tableId && !tables.data?.some((t) => t.id === form.tableId) && <option value={form.tableId}>{tableQ.data?.name ?? 'Bảng đã chọn'}</option>}
                {(tables.data ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>)}</Field>
            {!!form.tableId && (
              <div className="rt-grid">
                <Field label="Lọc theo cột">{(id) => (
                  <select id={id} value={form.fColumn} disabled={off} onChange={(e) => { const c = filterCols.find((x) => x.id === e.target.value); patch({ fColumn: e.target.value, fOp: c ? opsOf(c.type)[0] ?? '' : '', fValue: '' }) }}>
                    <option value="">Không lọc</option>
                    {filterCols.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>)}</Field>
                {!!form.fColumn && !!colType && <Field label="Điều kiện">{(id) => (
                  <select id={id} value={form.fOp} disabled={off} onChange={(e) => patch({ fOp: e.target.value })}>
                    {opsOf(colType).map((o) => <option key={o} value={o}>{OP_LABEL[o]}</option>)}
                  </select>)}</Field>}
                {!!form.fColumn && !!colType && form.fOp !== 'empty' && form.fOp !== 'not_empty' && <Field label="Giá trị">{(id) => colType === 'select'
                  ? <select id={id} value={form.fValue} disabled={off} onChange={(e) => patch({ fValue: e.target.value })}>
                    <option value="">Chọn nhãn</option>
                    {(filterCols.find((c) => c.id === form.fColumn)?.select?.options ?? []).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                  </select>
                  : <input id={id} className={colType === 'text' ? '' : 'num'} value={form.fValue} disabled={off} placeholder={colType === 'date' ? 'YYYY-MM-DD' : ''} onChange={(e) => patch({ fValue: e.target.value })} />}</Field>}
              </div>
            )}
            {form.fExtra.length > 0 && <p className="rt-faint rt-small">{`Còn ${form.fExtra.length} điều kiện lọc khác (đặt bằng bot hoặc API), được giữ nguyên khi lưu.`}</p>}
            <p className="rt-faint rt-small">Chạy mỗi khi có dòng mới khớp điều kiện. Dòng do chính routine này thêm không kích hoạt lại; tối đa 60 lần mỗi giờ.</p>
          </>}
          <div className="rt-f"><span className="rt-lbl">Báo kết quả</span>
            <div className="rt-radios">
              <label><input type="radio" name="rt-notify" checked={notify === 'always'} disabled={off} onChange={() => setNotify('always')} /><span>Luôn đăng vào chat<small>Mỗi lần chạy đều có một tin.</small></span></label>
              <label><input type="radio" name="rt-notify" checked={notify === 'when_new'} disabled={off} onChange={() => setNotify('when_new')} /><span>Chỉ khi có gì mới<small>{`Không có gì đáng báo thì ${bot.name} bỏ qua, lịch sử vẫn ghi lại.`}</small></span></label>
            </div>
          </div>
          <Field label="Model">{(id) => <select id={id} disabled value=""><option value="">{modelLabel}</option></select>}</Field>
        </div>
        <aside className="rt-side">
          <div><h4>Lịch</h4>
            {needsTarget ? <p className="rt-faint">{!picked ? 'Chọn khi nào chạy để xem lịch.' : isTable ? 'Chọn bảng để xem mô tả.' : 'Nhập đích theo dõi để xem lịch.'}</p>
              : preview.error ? <p className="form-error" role="alert">{(preview.error as Error).message}</p>
                : <p className="rt-desc">{preview.data?.describe ?? ' '}</p>}
          </div>
          {!preview.error && !needsTarget && !!preview.data?.runs.length && (
            <div><h4>{runsHead(form.kind)}</h4>
              <ol className="rt-next num">{preview.data.runs.map((d, i) => <li key={new Date(d).getTime()}><span>{i + 1}</span><span>{fmtLong(new Date(d), preview.data.timezone)}</span></li>)}</ol>
            </div>
          )}
          {picked && isHook && (
            <div><h4>{form.kind === 'github' ? 'Webhook GitHub' : 'Webhook'}</h4>
              <div className="rt-hook">
                {!hookReady ? <span className="rt-faint">Lưu để lấy địa chỉ và key.</span> : <>
                  <code>POST {hookUrl}</code>
                  {canEdit && <code>{form.kind === 'github' ? 'Secret: ' : 'X-Aris-Key: '}<span className="rt-key">{key ?? '••••••••'}</span></code>}
                  {key
                    ? <span className="rt-warn"><Icon name="warn" />Key chỉ hiện lần này. Lưu lại ngay.</span>
                    : canEdit && <span className="rt-faint">{saved.hasKey ? 'Key đã ẩn. Xoay key nếu cần key mới; key cũ sẽ hết hiệu lực.' : 'Chưa có key. Bấm Xoay key để tạo.'}</span>}
                  {form.kind === 'github' && <span className="rt-faint">Dán địa chỉ và secret vào Settings → Webhooks của repo, chọn application/json.</span>}
                  {canEdit && (
                    <span className="rt-hook-acts">
                      {form.kind === 'webhook'
                        ? <button type="button" className="cmp-btn sm" onClick={() => { void copyText(curl); setCopied(true) }}><Icon name={copied ? 'check' : 'copy'} />Chép lệnh curl</button>
                        : key && <button type="button" className="cmp-btn sm" onClick={() => { void copyText(key); setCopied(true) }}><Icon name={copied ? 'check' : 'copy'} />Chép secret</button>}
                      <button type="button" className="cmp-btn sm" disabled={busy} onClick={() => void rotate()}>Xoay key</button>
                    </span>
                  )}
                </>}
              </div>
            </div>
          )}
          {saved && onHistory && <button type="button" className="rt-link" onClick={() => onHistory(saved)}>Xem lịch sử chạy</button>}
          <p className="rt-faint rt-small">Nội dung đến từ webhook, GitHub, bảng dữ liệu hoặc trang web được coi là dữ liệu ngoài; mọi thao tác ghi sau đó cần bạn duyệt.</p>
        </aside>
      </div>
      {confirming && (
        <div className="settings-overlay">
          <div className="del-bot" role="alertdialog" aria-modal="true" aria-labelledby="rt-del-h">
            <h2 id="rt-del-h"><Mascot id={bot.mascot} size={28} />{`Xoá ${saved?.name}?`}</h2>
            <p className="muted">Lịch việc ngừng chạy ngay. Tin đã đăng trong chat vẫn còn.</p>
            <div className="del-end">
              <button type="button" className="cmp-btn" onClick={() => setConfirming(false)}>Huỷ</button>
              <button type="button" className="cmp-btn danger" disabled={busy} onClick={() => void remove()}>Xoá lịch việc</button>
            </div>
          </div>
        </div>
      )}
    </Overlay>
  )
}
