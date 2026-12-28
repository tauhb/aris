// Tab "Dữ liệu thử" của bảng bên (spec 9.3, 7.2, 7.3): đầu vào và đầu ra lần thử gần nhất của bước (JSON hoặc Trường),
// Ghim/Bỏ ghim, sửa JSON ghim, và nút "Thử bước này". Dữ liệu có thể nhạy cảm: chỉ hiện dạng chữ, không ghi log.
import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { isTriggerKind, WORKFLOW_LIMITS, type Step, type StepKind } from '@aris/contracts/workflows'
import { useRpc, type Rpc } from '../lib/rpc.ts'
import { effectNames, hasInnerEffects } from './effects.ts'
import { errText, isMissing, isNetworkErr } from './errors.ts'
import { markTestDataStale, RUN_DONE } from './test-data-cache.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'

type RunDetail = Awaited<ReturnType<Rpc['workflows']['runs']['get']>>
type StepRun = RunDetail['steps'][number]

/** Số lần chạy thử gần nhất được dò để tìm lần có bước này. */
const SCAN_RUNS = 8
const POLL_MS = 1000
/** Bước chờ bot: bot trả lời lúc nào không biết nên thăm dò thưa hơn nhưng không dừng. */
const POLL_BOT_MS = 3000
/** Trùng với useLastOutputs (StepPanel) để dùng chung cache. */
const CACHE_MS = 15_000
/** Trần thời gian thăm dò một lần thử bước (bước bot có thể chạy lâu). */
const POLL_MAX_MS = 10 * 60_000
const POLL_MAX_FAILS = 10
/** Hiển thị có giới hạn để đầu ra lớn không làm treo trang. */
const SHOW_CHARS = 20_000
const FIELD_ROWS = 60
const FIELD_CHARS = 300

const bytesOf = (s: string) => new TextEncoder().encode(s).length
const DONE = RUN_DONE
const codeOf = (e: unknown) => (e as { code?: string; data?: { code?: string } } | null)
const isStaleErr = (e: unknown) => codeOf(e)?.data?.code === 'STALE'
const isConflict = (e: unknown) => codeOf(e)?.code === 'CONFLICT'

const REAL: Partial<Record<StepKind, string>> = {
  'send.message': 'gửi tin', 'table.write': 'ghi bảng', 'bot.task': 'giao việc cho bot', 'wait.approval': 'gửi thẻ chờ duyệt', 'wait.email': 'gửi email', 'connector.call': 'gọi kết nối',
  // NC25 (R5): bản thân bước không làm gì ra ngoài, nhưng con hay nhánh bên trong có thể gửi tin, ghi bảng… thật.
  'flow.each': 'chạy thật 3 phần tử đầu của danh sách qua workflow con (bản đã xuất bản; bên trong có thể gửi tin, ghi bảng…)',
  'flow.call': 'chạy workflow con (bản đã xuất bản; bên trong có thể gửi tin, ghi bảng…)',
  'flow.parallel': 'chạy các nhánh (bước trong nhánh có thể gửi tin, ghi bảng…)',
}

const STATUS: Record<string, string> = { running: 'Đang chạy', waiting: 'Đang chờ', succeeded: 'Xong', failed: 'Lỗi', skipped: 'Bỏ qua', cancelled: 'Đã huỷ' }

/** JSON để hiện: cắt ở SHOW_CHARS và báo đã rút gọn. */
function shown(v: unknown): { text: string; cut: boolean } {
  let t: string
  try { t = JSON.stringify(v, null, 2) ?? 'không có dữ liệu' } catch { t = 'Không hiển thị được dữ liệu này.' }
  return t.length > SHOW_CHARS ? { text: t.slice(0, SHOW_CHARS), cut: true } : { text: t, cut: false }
}

export function DataView({ title, value, mode }: { title: string; value: unknown; mode: 'json' | 'fields' }) {
  if (value === undefined || value === null) return <section className="wf-data"><h3>{title}</h3><p className="wf-hint">Không có dữ liệu.</p></section>
  if (mode === 'fields') {
    const isObj = typeof value === 'object' && !Array.isArray(value)
    const entries: Array<[string, unknown]> = isObj ? Object.entries(value as Record<string, unknown>) : [['giá trị', value]]
    return (
      <section className="wf-data">
        <h3>{title}</h3>
        <dl className="wf-fields">
          {entries.slice(0, FIELD_ROWS).map(([k, v]) => {
            const s = typeof v === 'string' ? v : (JSON.stringify(v) ?? '')
            return <div key={k}><dt>{k}</dt><dd>{s.length > FIELD_CHARS ? `${s.slice(0, FIELD_CHARS)}…` : s}</dd></div>
          })}
        </dl>
        {entries.length > FIELD_ROWS && <p className="wf-hint">{`Đã rút gọn: chỉ hiện ${FIELD_ROWS} trên ${entries.length} trường.`}</p>}
      </section>
    )
  }
  const { text, cut } = shown(value)
  return (
    <section className="wf-data">
      <h3>{title}</h3>
      <pre className="wf-json wf-mono" tabIndex={0}>{text}</pre>
      {cut && <p className="wf-hint">Đã rút gọn: dữ liệu dài nên chỉ hiện phần đầu.</p>}
    </section>
  )
}

/** Lần chạy gần nhất của bước. Bước bị bỏ qua (skipped) không có dữ liệu nên không được che kết quả thật của lần trước. */
const latestOf = (steps: StepRun[], stepId: string): StepRun | null => {
  const mine = steps.filter((s) => s.stepId === stepId && s.status !== 'skipped')
  return mine.length ? mine.reduce((a, b) => (b.seq > a.seq || (b.seq === a.seq && b.attempt > a.attempt) ? b : a)) : null
}

/** Hộp xác nhận bước làm thật (chỉ một hộp mở lúc này, nên có bẫy focus riêng). */
function RealDialog({ step, onYes, onNo }: { step: Step; onYes(): void; onNo(): void }) {
  const ref = useRef<HTMLDivElement>(null)
  const no = useRef<HTMLButtonElement>(null)
  useDialogTrap(ref, { onClose: onNo })
  // Câu của Lặp đã có chữ "thật" thì không thêm lần nữa.
  const what = REAL[step.kind] ?? 'tác động ra bên ngoài'
  // Hành động làm thật: focus ban đầu ở Huỷ để lỡ bấm Enter không gửi tin thật.
  useEffect(() => { no.current?.focus() }, [])
  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) onNo() }}>
      <div ref={ref} className="ng sp-dialog wf-dlg" role="dialog" aria-modal="true" aria-labelledby="wf-real-title">
        <h2 id="wf-real-title">Bước này làm thật</h2>
        <p className="sp-body">{`Thử bước này sẽ ${what}${what.includes('thật') ? '' : ' thật'}. Tiếp tục?`}</p>
        <div className="ng-foot">
          <button ref={no} type="button" className="btn-text" onClick={onNo}>Huỷ</button>
          <button type="button" className="btn-primary" onClick={onYes}>Tiếp tục</button>
        </div>
      </div>
    </div>
  )
}

interface Props {
  workflowId: string
  step: Step
  /** Ghim hiện có của workflow (theo mã bước). */
  pins: Record<string, unknown>
  onPins(next: Record<string, unknown>): void
  /** Lưu nháp xong rồi mới thử; false là chưa lưu được. */
  beforeRun(): Promise<boolean>
  /** Revision nháp đã lưu (sau beforeRun) để máy chủ chạy đúng bản nháp này. */
  revision?(): number
  /** Máy chủ báo nháp đã đổi (STALE): chủ hiện băng "Tải bản mới". */
  onStale?(): void
  /** Lần thử đang chạy của bước này (do Editor giữ) để nối lại thăm dò khi quay lại bước. */
  resumeRunId?: string | null
  onRunId?(runId: string | null): void
  /** false: canvas đang ẩn thì không thăm dò lần thử gần nhất. */
  active?: boolean
  /** JSON ghim đang sửa dở của bước (Editor giữ để đổi bước không mất). */
  pinDraft?: string
  onPinDraft?(text: string | null): void
}

export function TestDataTab({ workflowId, step, pins, onPins, beforeRun, revision, onStale, resumeRunId = null, onRunId, pinDraft, onPinDraft, active = true }: Props) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const pinned = Object.hasOwn(pins, step.id)
  const [mode, setMode] = useState<'json' | 'fields'>('json')
  // Hai chỗ báo lỗi tách nhau: lỗi ghim không được xoá hay làm ngừng trạng thái của lần thử đang chạy.
  const [runMsg, setRunMsg] = useState<string | null>(null)
  const [pinMsg, setPinMsg] = useState<string | null>(null)
  const [pinBusy, setPinBusy] = useState(false)
  const canon = (p: Record<string, unknown>) => (Object.hasOwn(p, step.id) ? (JSON.stringify(p[step.id], null, 2) ?? '') : '')
  const [pinText, setPinText] = useState(() => pinDraft ?? canon(pins))
  const [pinAsk, setPinAsk] = useState<null | 'output' | 'remove'>(null)
  const canonRef = useRef(canon(pins))
  const editPin = (t: string) => { setPinText(t); onPinDraft?.(t === canonRef.current ? null : t) }
  // Ghim đổi từ nơi khác: chỉ đổi ô khi người dùng không đang sửa dở.
  useEffect(() => {
    const c = canon(pins)
    if (c === canonRef.current) return
    const wasDirty = pinText !== canonRef.current
    canonRef.current = c
    if (!wasDirty) setPinText(c)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pins, step.id])

  // ---- lần thử gần nhất ----
  const lastKey = ['workflow-step-last', workflowId, step.id]
  const last = useQuery({
    queryKey: lastKey, retry: false, staleTime: 0,
    // Lần chạy thử cả workflow còn dở khi quay lại canvas: tự cập nhật tới khi bước xong (bước chờ không phải bot thì thôi, có thể rất lâu).
    refetchInterval: (q) => { const d = q.state.data; return active && d && (d.status === 'running' || (d.status === 'waiting' && d.waitReason === 'bot')) ? POLL_BOT_MS : false },
    queryFn: async (): Promise<StepRun | null> => {
      const list = await qc.fetchQuery({ queryKey: ['workflow-test-runs', workflowId], queryFn: () => rpc.workflows.runs.list({ id: workflowId, mode: 'test' }), staleTime: CACHE_MS })
      for (const it of list.items.slice(0, SCAN_RUNS)) {
        const run = await qc.fetchQuery({ queryKey: ['workflow-run-outputs', it.id], queryFn: () => rpc.workflows.runs.get({ runId: it.id }), staleTime: (q) => (DONE.has((q.state.data as RunDetail | undefined)?.status ?? '') ? CACHE_MS : 0) })
        const hit = latestOf(run.steps, step.id)
        if (hit) return hit
      }
      return null
    },
  })

  // ---- thử bước này ----
  const [confirm, setConfirm] = useState(false)
  const [starting, setStarting] = useState(false)
  const [runId, setRunId] = useState<string | null>(resumeRunId)
  const [pollKey, setPollKey] = useState(0)
  const [live, setLive] = useState<RunDetail | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [skipMsg, setSkipMsg] = useState<string | null>(null)
  /** Thăm dò đã dừng mà lần thử chưa kết thúc (chờ không phải bot, quá thời gian, mất kết nối): cho người dùng bấm Xem lại. */
  const [stopped, setStopped] = useState(false)
  const starting_ = useRef(false)
  const trigger = isTriggerKind(step.kind)

  const start = async () => {
    if (starting_.current) return
    starting_.current = true; setStarting(true); setRunMsg(null); setNote(null); setSkipMsg(null)
    try {
      if (!(await beforeRun())) { setRunMsg('Chưa lưu được bản nháp nên chưa thể thử bước. Kiểm tra trạng thái lưu ở thanh trên rồi thử lại.'); return }
      const call = () => rpc.workflows.runs.testStep({ id: workflowId, stepId: step.id, ...(revision ? { revision: revision() } : {}) })
      const sent = revision?.()
      let r: { runId: string }
      try { r = await call() } catch (e) {
        // STALE mà revision đã đổi do chính tự lưu của mình (sửa tiếp trong lúc gửi): lưu xong rồi thử lại một lần với revision mới.
        if (!isStaleErr(e) || !revision || revision() === sent || !(await beforeRun())) throw e
        r = await call()
      }
      void qc.invalidateQueries({ queryKey: ['workflow-runs', workflowId] })
      setLive(null); setRunId(r.runId); onRunId?.(r.runId); setPollKey((k) => k + 1)
    } catch (e) {
      if (isStaleErr(e)) { onStale?.(); setRunMsg('Có người vừa sửa workflow này nên chưa thử bước. Bấm "Tải bản mới" ở băng phía trên rồi thử lại.'); return }
      // Đứt mạng: chưa biết máy chủ đã nhận lệnh chưa, không kết luận là hỏng. Lần thử có thể đã được tạo: làm tươi lịch sử.
      if (isNetworkErr(e)) void qc.invalidateQueries({ queryKey: ['workflow-runs', workflowId] })
      setRunMsg(isNetworkErr(e) ? 'Mất kết nối khi gửi lệnh thử bước, chưa rõ bước đã được chạy hay chưa. Xem tab Lịch sử chạy trước khi thử lại.' : errText(e, 'Không thử được bước này.'))
    } finally { starting_.current = false; setStarting(false) }
  }
  const tryStep = () => { if (effectNames([step]).length > 0 || hasInnerEffects(step)) setConfirm(true); else void start() }

  useEffect(() => {
    if (!runId) return
    let dead = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let fails = 0
    const t0 = Date.now()
    setStopped(false)
    const tick = async () => {
      let every = POLL_MS
      try {
        const r = await rpc.workflows.runs.get({ runId })
        if (dead) return
        fails = 0; setNote(null); setLive(r)
        if (DONE.has(r.status)) {
          qc.setQueryData(['workflow-run-outputs', runId], r)
          markTestDataStale(qc, workflowId)
          return
        }
        if (r.status === 'waiting') {
          // Chờ bot: bot có thể trả lời bất cứ lúc nào nên vẫn thăm dò (thưa hơn). Chờ duyệt, hẹn giờ, link, email: dừng, có nút Xem lại.
          if (latestOf(r.steps, step.id)?.waitReason !== 'bot') { setStopped(true); return }
          every = POLL_BOT_MS
        }
      } catch (e) {
        if (dead) return
        fails++
        if (isMissing(e)) {
          // Lần thử không còn (đã xoá): quên nó, quay về lần thử gần nhất thay vì treo trạng thái chờ.
          setRunMsg('Không tìm thấy lần thử này.'); setNote(null); setLive(null); setRunId(null); onRunId?.(null); return
        }
        if (fails >= POLL_MAX_FAILS) { setRunMsg('Mất kết nối nên chưa biết bước đã chạy xong chưa. Xem tab Lịch sử chạy để biết kết quả.'); setNote(null); setStopped(true); return }
        setNote('Mất kết nối, đang thử lại…')
      }
      if (Date.now() - t0 > POLL_MAX_MS) { setRunMsg('Bước chạy quá lâu nên đã dừng chờ ở đây. Xem tab Lịch sử chạy để biết kết quả.'); setStopped(true); return }
      timer = setTimeout(() => { void tick() }, every)
    }
    void tick()
    return () => { dead = true; if (timer) clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId, pollKey])

  const [skipping, setSkipping] = useState(false)
  const skipBusy = useRef(false)
  const skip = async () => {
    if (!runId || skipBusy.current) return
    skipBusy.current = true; setSkipping(true); setSkipMsg(null)
    try {
      // Chỉ bỏ qua đúng bước chờ người dùng đang thấy: bước đã sang bước khác thì máy chủ báo lệch.
      const sid = liveStep && liveStep.status === 'waiting' ? liveStep.id : undefined
      await rpc.workflows.runs.skipWait({ runId, ...(sid ? { stepRunId: sid } : {}) }); setRunMsg(null); setPollKey((k) => k + 1)
    } catch (e) { setSkipMsg(errText(e, 'Không bỏ qua chờ được.')); if (isConflict(e)) setPollKey((k) => k + 1) } finally { skipBusy.current = false; setSkipping(false) }
  }

  // ---- ghim (đọc ghim mới nhất rồi chỉ sửa khoá của bước này, để không ghi đè ghim người khác vừa thêm) ----
  const writePin = async (value: unknown, remove: boolean) => {
    if (pinBusy) return
    setPinBusy(true); setPinMsg(null)
    try {
      if (!remove && bytesOf(JSON.stringify(value) ?? '') > WORKFLOW_LIMITS.stepDataBytes) { setPinMsg('Dữ liệu ghim quá 64 KB, hãy rút gọn.'); return }
      // Lưu nháp trước (ghim theo mã bước, máy chủ cần bước đã có trong nháp), rồi đọc ghim mới nhất.
      if (!(await beforeRun())) { setPinMsg('Chưa lưu được bản nháp nên chưa ghim được. Kiểm tra trạng thái lưu ở thanh trên rồi thử lại.'); return }
      let latest: Record<string, unknown>
      try { latest = (await rpc.workflows.get({ id: workflowId })).pins } catch { setPinMsg('Chưa đọc được các ghim hiện có nên chưa lưu, để khỏi ghi đè ghim của người khác. Thử lại sau.'); return }
      const next = { ...latest }
      if (remove) delete next[step.id]; else next[step.id] = value
      await rpc.workflows.savePins({ id: workflowId, pins: next })
      const c = Object.hasOwn(next, step.id) ? (JSON.stringify(next[step.id], null, 2) ?? '') : ''
      canonRef.current = c; setPinText(c); onPinDraft?.(null); setPinAsk(null)
      onPins(next)
    } catch (e) { setPinMsg(errText(e, 'Không lưu được ghim.')) } finally { setPinBusy(false) }
  }
  const savePinText = () => {
    let v: unknown
    try { v = JSON.parse(pinText) } catch { setPinMsg('JSON không hợp lệ. Kiểm tra dấu ngoặc, dấu phẩy và dấu nháy.'); return }
    // Engine bỏ qua ghim null (như chưa ghim), nên không cho ghim để khỏi tưởng là đã có dữ liệu.
    if (v === null) { setPinMsg('Không ghim được null: workflow bỏ qua ghim null. Hãy ghim một đối tượng, mảng, chuỗi hoặc số.'); return }
    void writePin(v, false)
  }
  const dirtyPin = pinText !== canonRef.current
  const pinOutput = (v: unknown) => { if (dirtyPin) setPinAsk('output'); else void writePin(v, false) }
  const unpin = () => { if (dirtyPin) setPinAsk('remove'); else void writePin(undefined, true) }

  const liveStep = live ? latestOf(live.steps, step.id) : null
  const liveOpen = !!live && !DONE.has(live.status)
  const lastRun = last.data ?? null
  // Kết quả vừa thử chỉ được ưu tiên khi còn dở hoặc mới hơn dữ liệu đã lấy (tránh đè bằng bản cũ sau khi tải lại).
  const useLive = !!runId && !!liveStep && (liveOpen || !lastRun || liveStep.startedAt >= lastRun.startedAt)
  const shownRun = useLive ? liveStep : lastRun
  const running = !!runId && !stopped && (!live || live.status === 'queued' || live.status === 'running')
  const waiting = live?.status === 'waiting'
  const canReview = !!runId && stopped && !(live && DONE.has(live.status))
  const failed = shownRun?.status === 'failed'
  return (
    <div className="wf-tdata">
      <div className="wf-tdata-bar">
        <div className="wf-seg" role="group" aria-label="Cách xem dữ liệu">
          <button type="button" aria-pressed={mode === 'json'} onClick={() => setMode('json')}>JSON</button>
          <button type="button" aria-pressed={mode === 'fields'} onClick={() => setMode('fields')}>Trường</button>
        </div>
        {!trigger && <button type="button" className="btn-primary" disabled={starting || running || waiting} onClick={tryStep}>{starting ? 'Đang lưu và thử…' : 'Thử bước này'}</button>}
      </div>
      {runMsg && <p className="form-error" role="alert">{runMsg}</p>}
      {note && <p className="wf-hint" role="status">{note}</p>}
      {running && <p className="wf-hint" role="status">{live?.status === 'queued' ? 'Lần thử đang xếp hàng…' : 'Bước đang chạy…'}</p>}
      {live && live.status === 'failed' && live.error && (!liveStep || liveStep.status !== 'failed') && <p className="form-error wf-step-err" role="status">{live.error}</p>}
      {waiting && (
        <p className="wf-hint" role="status">
          Bước đang chờ{liveStep?.waitReason ? ` (${({ bot: 'bot', approval: 'duyệt', timer: 'hẹn giờ', link: 'link', email: 'email', children: 'workflow con' } as Record<string, string>)[liveStep.waitReason] ?? liveStep.waitReason})` : ''}.{' '}
          <button type="button" className="btn-text" disabled={skipping} onClick={() => void skip()}>Bỏ qua chờ</button>
          {' '}Bước đang chờ nên chưa thử lại được.
        </p>
      )}
      {canReview && <p className="wf-hint" role="status">Đã dừng tự cập nhật. <button type="button" className="btn-text" onClick={() => { setRunMsg(null); setSkipMsg(null); setPollKey((k) => k + 1) }}>Xem lại</button></p>}
      {skipMsg && <p className="form-error" role="alert">{skipMsg}</p>}
      {pinMsg && <p className="form-error" role="alert">{pinMsg}</p>}
      {last.isPending && !runId && <p className="wf-hint" role="status">Đang tìm lần thử gần nhất…</p>}
      {last.error != null && !runId && <p className="wf-hint" role="status">Chưa tải được lần thử gần nhất.</p>}
      {shownRun ? (
        <>
          <p className="wf-hint">{`Lần thử gần nhất: ${STATUS[shownRun.status] ?? shownRun.status}`}</p>
          {failed && <p className="form-error wf-step-err" role="status">{[shownRun.errorCode, shownRun.error].filter(Boolean).join(': ') || 'Bước lỗi.'}</p>}
          <DataView title="Đầu vào" value={shownRun.input} mode={mode} />
          <DataView title="Đầu ra" value={shownRun.output} mode={mode} />
          <div className="wf-pin-act">
            <button type="button" className="btn-text" disabled={pinBusy || shownRun.output == null} onClick={() => pinOutput(shownRun.output)}>Ghim làm dữ liệu thử</button>
          </div>
          {pinAsk === 'output' && (
            <div className="wf-confirm" role="group" aria-label="Xác nhận thay JSON ghim">
              <p className="wf-hint">Ô JSON ghim đang có chỗ sửa chưa lưu. Ghim đầu ra sẽ thay thế phần đó.</p>
              <div className="wf-pin-act">
                <button type="button" className="btn-text" disabled={pinBusy} onClick={() => setPinAsk(null)}>Giữ bản sửa</button>
                <button type="button" className="btn-primary" disabled={pinBusy} onClick={() => void writePin(shownRun.output, false)}>Thay bằng đầu ra</button>
              </div>
            </div>
          )}
        </>
      ) : (!last.isPending && !runId && last.error == null && <p className="wf-hint">Chưa có lần thử nào có bước này. Thử bước này hoặc chạy thử cả workflow để có dữ liệu.</p>)}
      <section className="wf-data">
        <h3>Dữ liệu ghim</h3>
        <p className="wf-hint">{pinned && pins[step.id] === null ? 'Ghim này là null nên workflow bỏ qua nó. Hãy bỏ ghim hoặc ghim dữ liệu khác.' : pinned ? 'Bước này đang có dữ liệu ghim. Khi thử các bước sau, dữ liệu này được dùng thay cho kết quả lần thử.' : 'Chưa ghim. Ghim đầu ra ở trên hoặc gõ JSON tay.'}</p>
        <div className="wf-f">
          <label htmlFor="wf-pin-json">JSON ghim</label>
          <textarea id="wf-pin-json" className="wf-mono" rows={5} spellCheck={false} value={pinText} onChange={(e) => editPin(e.target.value)} />
        </div>
        <div className="wf-pin-act">
          <button type="button" className="btn-text" disabled={pinBusy} onClick={savePinText}>Lưu ghim</button>
          {pinned && <button type="button" className="btn-text" disabled={pinBusy} onClick={unpin}>Bỏ ghim</button>}
        </div>
        {pinAsk === 'remove' && (
          <div className="wf-confirm" role="group" aria-label="Xác nhận bỏ ghim">
            <p className="wf-hint">Ô JSON ghim đang có chỗ sửa chưa lưu. Bỏ ghim sẽ xoá luôn phần đó.</p>
            <div className="wf-pin-act">
              <button type="button" className="btn-text" disabled={pinBusy} onClick={() => setPinAsk(null)}>Giữ bản sửa</button>
              <button type="button" className="btn-primary" disabled={pinBusy} onClick={() => void writePin(undefined, true)}>Bỏ ghim luôn</button>
            </div>
          </div>
        )}
      </section>
      {confirm && <RealDialog step={step} onNo={() => setConfirm(false)} onYes={() => { setConfirm(false); void start() }} />}
    </div>
  )
}
