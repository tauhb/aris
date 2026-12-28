// NC25b: khung Aris nhận lời gọi workflow từ trang App (spec mục 13, bản vẽ màn 7). Trang là nội dung không tin cậy chạy trong iframe gốc 'null':
// chỉ nhận tin từ đúng cửa sổ của iframe này, đúng dạng (zod strict, tối đa 16 KB), khi đang xem bản mới nhất hay bản ghim, với mã đã gắn.
// Mỗi lần gọi hiện hộp xác nhận của Aris ngoài iframe (R5: không dựa vào thao tác người trong trang): một hộp một lúc, tối đa một hộp mỗi 2 giây,
// từ chối 3 lần liền thì tắt tới khi tải lại. Trả lời bằng postMessage(…, '*') (gốc của trang là 'null') và chỉ gửi vào cửa sổ đã kiểm.
import { useEffect, useRef, useState, type RefObject } from 'react'
import { useQuery } from '@tanstack/react-query'
import { APP_CALL, AppRunMsgZ, type AppAckMsg, type AppCallCode, type AppPage, type AppResultMsg, type AppRunMsg, type AppWorkflowLink } from '@aris/contracts/apps'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'

/**
 * Ký tự điều khiển (Cc), định dạng (Cf: đảo chiều, vô hình như U+200B–200D, U+FEFF, U+00AD, U+2060), xuống dòng Unicode (Zl, Zp):
 * tên hiển thị bỏ hẳn để không giả được chữ khác hay chèn dòng.
 */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu
export const shownName = (s: string) => s.replace(HIDDEN, '').trim()
/** Như HIDDEN nhưng giữ xuống dòng và tab (giá trị nhiều dòng). */
const SHOWN_AS_CODE = /(?![\n\t])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu
/** Giá trị trang gửi: chữ thuần; ký tự điều khiển (trừ xuống dòng, tab) và đảo chiều hiện thành mã nhìn thấy được, không bị ẩn hay làm đảo chữ. */
export function shownValue(v: string | number | boolean | undefined): string {
  if (v === undefined) return '(trống)'
  if (typeof v === 'boolean') return v ? 'Có' : 'Không'
  return String(v).replace(SHOWN_AS_CODE, (c) => `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`)
}
/** Nút Chạy chỉ bấm được sau khoảng này kể từ lúc hộp hiện: trang không canh được để cú bấm vào trang rơi đúng vào nút. */
const ARM_MS = 500
const CODE_TEXT: Partial<Record<AppCallCode, string>> = {
  KHONG_THAY: 'Không tìm thấy trang.', KHONG_GAN: 'Trang chưa gắn quy trình này.', BAN_CU: 'Bản đang xem không còn chạy được quy trình.',
  DANG_TAT: 'Quy trình đang tắt hoặc không còn nhận lời gọi.', NGUOI_BAT_ROI: 'Người bật quy trình không còn trong space.',
  QUA_TRAN: 'Gọi quy trình từ trang quá nhiều lần, thử lại sau.', DAU_VAO_SAI: 'Dữ liệu trang gửi không khớp các trường của quy trình.',
}

/**
 * Trạng thái tắt theo trang, sống tới khi tải lại trang (R5): đổi tab hay đổi bản làm cầu nối dựng lại nhưng không mở lại.
 * `last`: lúc mở hộp gần nhất (2 giây giữa hai hộp cũng không reset khi dựng lại).
 */
const pageState = new Map<string, { declines: number; off: boolean; last: number }>()
const stateOf = (pageId: string) => { let s = pageState.get(pageId); if (!s) { s = { declines: 0, off: false, last: Number.NEGATIVE_INFINITY }; pageState.set(pageId, s) } return s }
const OFF_TEXT = 'Đã tắt lời gọi quy trình của trang này sau 3 lần không chạy. Tải lại trang để dùng lại.'

type Ask = { msg: AppRunMsg; link: AppWorkflowLink; source: Window; requestId: string; versionId: string }
type Note = { ok: boolean; text: string }

const sizeOf = (v: unknown): number | null => { try { return new TextEncoder().encode(JSON.stringify(v)).length } catch { return null } }
const idOf = (v: unknown): string | null => {
  const d = v as { aris?: unknown; id?: unknown } | null
  return d && typeof d === 'object' && d.aris === 'workflow.run' && typeof d.id === 'string' && d.id.length > 0 && d.id.length <= 40 ? d.id : null
}

/**
 * Cầu nối của khung xem trang. `usable`: bản đang xem là bản mới nhất hay bản ghim (bản cũ không gọi được).
 * Ảnh nhỏ không có cầu nối nên tin từ đó không bao giờ được nghe.
 */
export function AppBridge({ frame, page, versionId, usable }: { frame: RefObject<HTMLIFrameElement | null>; page: AppPage; versionId: string; usable: boolean }) {
  const rpc = useRpc()
  const links = useQuery({ queryKey: ['app-workflows', page.id], queryFn: () => rpc.apps.workflows.list({ pageId: page.id }), staleTime: 30_000 })
  const [ask, setAsk] = useState<Ask | null>(null)
  const [note, setNote] = useState<Note | null>(() => (stateOf(page.id).off ? { ok: false, text: OFF_TEXT } : null))
  // Trạng thái đọc trong bộ nghe tin (đồng bộ: 100 tin dồn một lúc vẫn chỉ mở một hộp). Tắt và lần mở hộp gần nhất: theo trang (pageState).
  const st = useRef({ open: false })
  const live = useRef({ usable, versionId, items: links.data?.items, failed: links.isError, pageId: page.id })
  live.current = { usable, versionId, items: links.data?.items, failed: links.isError, pageId: page.id }

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const win = frame.current?.contentWindow
      if (!win || e.source !== win || e.origin !== 'null') return
      const src = e.source as Window
      const id = idOf(e.data)
      const reply = (r: Omit<AppResultMsg, 'aris' | 'v' | 'id'>) => { if (id) src.postMessage({ aris: 'workflow.result', v: 1, id, ...r } satisfies AppResultMsg, '*') }
      const no = (code: AppCallCode) => reply({ ok: false, code })
      if (!id) return
      const size = sizeOf(e.data)
      if (size === null || size > APP_CALL.msgMaxBytes) return no('DAU_VAO_SAI')
      const p = AppRunMsgZ.safeParse(e.data)
      if (!p.success) return no('DAU_VAO_SAI')
      const s = st.current
      const ps = stateOf(live.current.pageId)
      if (ps.off) return no('DA_TAT')
      if (!live.current.usable) return no('BAN_CU')
      const now = performance.now()
      if (s.open || now - ps.last < APP_CALL.dialogGapMs) return no('DANG_BAN')
      const items = live.current.items
      // Không tải được danh sách gắn: báo lỗi rõ (trang thử lại sau), không DANG_BAN mãi.
      if (!items) return no(live.current.failed ? 'LOI' : 'DANG_BAN')
      const link = items.find((l) => l.key === p.data.key)
      if (!link) return no('KHONG_GAN')
      if (!link.callable) return no('DANG_TAT')
      if (Object.keys(p.data.inputs).some((k) => !link.fields.some((f) => f.key === k))) return no('DAU_VAO_SAI')
      s.open = true; ps.last = now
      setNote(null)
      setAsk({ msg: p.data, link, source: src, requestId: crypto.randomUUID(), versionId: live.current.versionId })
      // Báo trang: đã nhận, đang hỏi người (thư viện bỏ hạn chờ trong lúc người cân nhắc).
      src.postMessage({ aris: 'workflow.ack', v: 1, id: p.data.id, phase: 'ask' } satisfies AppAckMsg, '*')
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [frame])

  /** Trả lời đúng cửa sổ đã hỏi, và chỉ khi iframe vẫn là cửa sổ đó (đổi bản đang xem thì thôi). */
  const answer = (a: Ask, r: Omit<AppResultMsg, 'aris' | 'v' | 'id'>) => {
    if (frame.current?.contentWindow !== a.source) return
    a.source.postMessage({ aris: 'workflow.result', v: 1, id: a.msg.id, ...r } satisfies AppResultMsg, '*')
  }
  const close = () => { st.current.open = false; setAsk(null) }
  const decline = (a: Ask) => {
    const s = stateOf(page.id)
    s.declines++
    if (s.declines >= APP_CALL.declineMax) { s.off = true; setNote({ ok: false, text: OFF_TEXT }) }
    answer(a, { ok: false, code: 'TU_CHOI' })
    close()
  }
  const run = async (a: Ask) => {
    stateOf(page.id).declines = 0
    // Báo trang: người đã bấm Chạy (thư viện đợi kết quả tối đa APP_CALL.runReplyMs).
    if (frame.current?.contentWindow === a.source) a.source.postMessage({ aris: 'workflow.ack', v: 1, id: a.msg.id, phase: 'run' } satisfies AppAckMsg, '*')
    try {
      const r = await rpc.apps.runWorkflow({ pageId: page.id, versionId: a.versionId, key: a.msg.key, inputs: a.msg.inputs, requestId: a.requestId })
      answer(a, { ok: true, runId: r.runId, status: r.status, ...(r.output !== undefined ? { output: r.output } : {}) })
      setNote({ ok: true, text: `Đã gửi chạy "${shownName(a.link.name)}".` })
    } catch (e) {
      const code = ((e as { data?: { code?: string } }).data?.code ?? 'LOI') as AppCallCode
      answer(a, { ok: false, code })
      setNote({ ok: false, text: CODE_TEXT[code] ?? 'Chưa chạy được, thử lại sau.' })
    } finally { close() }
  }

  return (
    <>
      {note && <p className={`app-run-note${note.ok ? '' : ' bad'}`} role="status">{note.text}</p>}
      {ask && <RunDialog key={ask.requestId} ask={ask} pageTitle={page.title} onRun={() => run(ask)} onDecline={() => decline(ask)} />}
    </>
  )
}

/** Hộp xác nhận (màn 7): tên workflow, các giá trị trang gửi (chữ thuần, dài thì cuộn trong hộp), chạy dưới tên ai. Focus đầu ở "Không chạy". */
function RunDialog({ ask, pageTitle, onRun, onDecline }: { ask: Ask; pageTitle: string; onRun(): Promise<void>; onDecline(): void }) {
  const box = useRef<HTMLDivElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState(false)
  const [armed, setArmed] = useState(false)
  const { requestClose } = useDialogTrap(box, { onClose: onDecline, busy })
  useEffect(() => { cancel.current?.focus(); const t = setTimeout(() => setArmed(true), ARM_MS); return () => clearTimeout(t) }, [])
  const { link, msg } = ask
  const name = shownName(link.name)
  const extra = Object.keys(msg.inputs).length === 0 && link.fields.length === 0
  return (
    <div className="cmp-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={box} className="cmp-dialog app-run" role="alertdialog" aria-modal="true" aria-labelledby="app-run-h" aria-describedby="app-run-b">
        <h2 id="app-run-h">Chạy "{name}"?</h2>
        <p id="app-run-b" className="muted">Trang "{shownName(pageTitle)}" muốn chạy workflow này.</p>
        <dl className="app-run-kv">
          {link.fields.map((f) => (
            <div key={f.key}><dt>{shownName(f.name)}</dt><dd>{shownValue(msg.inputs[f.key])}</dd></div>
          ))}
          {extra && <div><dt>Dữ liệu gửi</dt><dd>(không có)</dd></div>}
        </dl>
        {/* Ngoài vùng cuộn: giá trị dài đến đâu vẫn thấy chạy dưới tên ai. */}
        <dl className="app-run-as"><div><dt>Chạy dưới tên</dt><dd>{shownName(link.runAsName ?? '')} (người bật)</dd></div></dl>
        {busy && <p className="app-run-busy" role="status">{link.output ? 'Đang chạy quy trình, đợi kết quả (tối đa 30 giây)…' : 'Đang chạy quy trình…'}</p>}
        <div className="cmp-dacts">
          <button ref={cancel} type="button" className="cmp-btn" disabled={busy} onClick={onDecline}>Không chạy</button>
          <button type="button" className="btn-primary" disabled={busy || !armed} onClick={() => { setBusy(true); void onRun() }}>{busy ? 'Đang chạy…' : 'Chạy'}</button>
        </div>
      </div>
    </div>
  )
}
