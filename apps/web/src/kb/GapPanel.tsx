import { useEffect, useId, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { draftBlanks } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'
import { menuArrowKeys } from '../lib/menuKeys.ts'
import { adminPath, kbPath, navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { fmtDay, fmtHm } from '../lib/time.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { Confirm } from './Confirm.tsx'
import { errText, gapAgo, type KbCollection } from './types.ts'

const code = (e: unknown) => (e as { code?: string } | null)?.code
const personalOf = (e: unknown): string[] => {
  const d = (e as { data?: { personal?: unknown } } | null)?.data?.personal
  return Array.isArray(d) ? d.map(String) : []
}
const personalLabel = (p: string) => (p.includes('@') ? `Email: ${p}` : `Số: ${p}`)
const fmtSim = (n: number) => n.toFixed(2).replace('.', ',')

/** Hộp xác nhận G: nháp có số hay email, phải tick mới thêm vào bộ. */
function PersonalConfirm({ items, target, busy, error, onOk, onClose }: { items: string[]; target: string; busy: boolean; error: string | null; onOk(): void; onClose(): void }) {
  const box = useRef<HTMLDivElement>(null)
  const [ok, setOk] = useState(false)
  const { requestClose } = useDialogTrap(box, { onClose, busy })
  return (
    <div className="cmp-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={box} className="cmp-dialog" role="dialog" aria-modal="true" aria-labelledby="gap-pc-h">
        <h2 id="gap-pc-h">Nội dung có thể chứa thông tin cá nhân</h2>
        <p className="muted">{`Mục này sẽ vào bộ «${target}» và mọi bot dùng bộ đều đọc được. Em thấy:`}</p>
        <ul className="gap-personal">{items.map((p) => <li key={p}>{personalLabel(p)}</li>)}</ul>
        <label className="gap-pc-ck"><input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} /><span>Tôi đã kiểm, nội dung được phép đưa vào tài liệu</span></label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="cmp-dacts">
          <button type="button" className="cmp-btn" onClick={onClose}>Quay lại sửa</button>
          <button type="button" className="btn-primary" disabled={!ok || busy} onClick={onOk}>Thêm vào bộ</button>
        </div>
      </div>
    </div>
  )
}

/** Menu ⋯ của chủ đề: Bỏ qua (khi đang mở), Mở lại (khi đã bỏ qua hoặc đã phủ). */
function TopicMenu({ status, onSet }: { status: 'open' | 'dismissed' | 'covered'; onSet(s: 'open' | 'dismissed'): void }) {
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  useEffect(() => { if (open) menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus() }, [open])
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setOpen(false); btn.current?.focus() } }
    document.addEventListener('mousedown', down); document.addEventListener('keydown', key)
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key) }
  }, [open])
  const pick = (s: 'open' | 'dismissed') => () => { setOpen(false); onSet(s) }
  return (
    <div className="gap-more" ref={wrap}>
      <button ref={btn} type="button" className="icon-btn" aria-label="Thêm thao tác: Bỏ qua, Mở lại" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}><Icon name="more" /></button>
      {open && (
        <div ref={menu} className="menu gap-menu" role="menu" aria-label="Thao tác với chủ đề" onKeyDown={(e) => { if (e.key === 'Tab') { setOpen(false); return } menuArrowKeys(e, menu.current) }}>
          {status === 'open' ? <button type="button" role="menuitem" onClick={pick('dismissed')}><span>Bỏ qua</span></button> : <button type="button" role="menuitem" onClick={pick('open')}><span>Mở lại</span></button>}
        </div>
      )}
    </div>
  )
}

/**
 * Panel một chủ đề lỗ hổng (bản vẽ bảng 2 A–H, 7a/7b): tên sửa được, câu hỏi gần đây, khối Nháp FAQ theo draftState
 * (A chưa có, B đang viết, C lỗi, D bộ đã có tài liệu trả lời, E đã phủ, F chưa khai Model phụ), ô soạn, danh sách chỗ cần điền,
 * chọn bộ đích, Lưu nháp, Thêm vào bộ (G: hộp xác nhận khi có dữ liệu cá nhân). Điện thoại: màn toàn trang.
 */
export function GapPanel({ topicId, collections, collectionId, helperReady = true, admin = false, phone = false, botName, onClose }: {
  topicId: string; collections: KbCollection[]; collectionId?: string; helperReady?: boolean; admin?: boolean; phone?: boolean
  botName?: (botId: string) => string | undefined; onClose?: () => void
}) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const uid = useId()
  const detail = useQuery({
    queryKey: ['kb-gap', admin, topicId],
    queryFn: () => (admin ? rpc.admin.kb.gap({ id: topicId }) : rpc.kb.gaps.get({ id: topicId })),
    refetchInterval: (q: { state: { data?: { topic: { draftState: string } } } }) => {
      const s = q.state.data?.topic.draftState
      return s === 'queued' || s === 'drafting' ? 3000 : false
    },
  })
  const d = detail.data
  const state = d?.topic.draftState
  const [name, setName] = useState('')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [target, setTarget] = useState('')
  const [part, setPart] = useState<'q' | 'd'>('d')
  const [note, setNote] = useState<{ text: string; err: boolean } | null>(null)
  const [personal, setPersonal] = useState<string[] | null>(null)
  const draftAt = d?.draft?.at ?? null
  // Đổ chữ từ máy chủ vào ô soạn khi mở chủ đề và mỗi khi có nháp mới (Viết lại xong); gõ dở thì không bị ghi đè giữa chừng.
  useEffect(() => { if (d) { setName(d.topic.title); setTitle(d.draft?.title ?? ''); setBody(d.draft?.body ?? '') } }, [d?.topic.id, draftAt, state === 'ready']) // eslint-disable-line react-hooks/exhaustive-deps
  // Bộ đích mặc định (spec 5.2): bộ xuất hiện nhiều nhất trong các câu của chủ đề mà người dùng sửa được; không có thì bộ đang xem.
  const first = (() => {
    const n = new Map<string, number>()
    for (const q of d?.questions ?? []) for (const id of q.collectionIds) if (collections.some((c) => c.id === id)) n.set(id, (n.get(id) ?? 0) + 1)
    const top = [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
    return top ?? (collectionId && collections.some((c) => c.id === collectionId) ? collectionId : collections[0]?.id ?? '')
  })()
  const targetId = collections.some((c) => c.id === target) ? target : first
  const targetName = collections.find((c) => c.id === targetId)?.name ?? ''
  const srcCol = d?.topic.status === 'covered' ? collectionId ?? d.topic.collectionIds[0] : undefined
  const sources = useQuery({ queryKey: ['kb-sources', srcCol], queryFn: () => rpc.kb.sources({ collectionId: srcCol! }), enabled: !!srcCol })
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['kb-gaps'] }), qc.invalidateQueries({ queryKey: ['kb-gap'] })])
  const blanks = draftBlanks(body)

  const rename = useMutation({ mutationFn: (t: string) => rpc.kb.gaps.rename({ id: topicId, title: t }), onSuccess: () => void refresh(), onError: (e) => setNote({ text: errText(e), err: true }) })
  const setStatus = useMutation({ mutationFn: (s: 'open' | 'dismissed') => rpc.kb.gaps.setStatus({ id: topicId, status: s }), onSuccess: () => void refresh(), onError: (e) => setNote({ text: errText(e), err: true }) })
  const write = useMutation({
    mutationFn: () => rpc.kb.gaps.draft({ id: topicId }),
    onMutate: () => setNote(null),
    onSuccess: () => void refresh(),
    onError: (e) => setNote({ text: errText(e), err: true }),
  })
  const save = useMutation({
    mutationFn: () => rpc.kb.gaps.saveDraft({ id: topicId, title: title.trim(), body }),
    onMutate: () => setNote(null),
    onSuccess: () => { setNote({ text: 'Đã lưu nháp.', err: false }); void refresh() },
    onError: (e) => setNote({ text: errText(e), err: true }),
  })
  const add = useMutation({
    mutationFn: (confirmPersonal: boolean) => rpc.kb.gaps.addToCollection({ id: topicId, collectionId: targetId, title: title.trim(), body, ...(confirmPersonal ? { confirmPersonal: true } : {}) }),
    onMutate: () => setNote(null),
    onSuccess: async () => {
      setPersonal(null)
      setNote({ text: `Đã thêm vào bộ «${targetName}». Chủ đề được đánh dấu Đã phủ.`, err: false })
      await Promise.all([refresh(), qc.invalidateQueries({ queryKey: ['kb-sources'] }), qc.invalidateQueries({ queryKey: ['kb-list'] })])
    },
    onError: (e) => { const p = code(e) === 'CONFLICT' ? personalOf(e) : []; if (p.length) setPersonal(p); else setNote({ text: errText(e), err: true }) },
  })
  // Điện thoại: panel là màn toàn trang, đưa focus vào trong khi mở.
  const back = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (phone) back.current?.focus() }, [phone])
  const wasWriting = useRef(false)
  useEffect(() => {
    const w = state === 'queued' || state === 'drafting'
    if (wasWriting.current && !w) void refresh()
    wasWriting.current = w
  }, [state]) // eslint-disable-line react-hooks/exhaustive-deps

  const topic = d?.topic
  // Quản trị ngoài space của chủ đề: chỉ đọc (ghi đi qua RLS thành viên).
  const ro = !!d && !d.canEdit
  const dirty = !!d?.draft && (title !== d.draft.title || body !== d.draft.body)
  const [ask, setAsk] = useState(false)
  // Nháp đã sửa hoặc còn chữ chưa lưu: ghi đè phải xác nhận (spec 5.2).
  const rewrite = () => { if (d?.draft?.edited || dirty) setAsk(true); else write.mutate() }
  const status = topic?.status ?? 'open'
  const covered = status === 'covered'
  const writing = state === 'queued' || state === 'drafting'
  const showEditor = !covered && (state === 'ready' || (!helperReady && !writing && !ro) || (state === 'error' && !!d?.draft))
  const canWrite = helperReady && !write.isPending
  const menu = topic && !ro && <TopicMenu status={status} onSet={(s) => setStatus.mutate(s)} />
  const src = covered && topic?.coveredSourceId ? sources.data?.find((s) => s.id === topic.coveredSourceId) : undefined
  const errLine = d?.draftError ?? d?.draft?.error ?? 'Model phụ chưa trả lời được. Thử lại sau ít phút.'

  const questions = (
    <details open className="gap-qs">
      <summary>Câu hỏi gần đây <span className="kb-faint">{`· ${topic?.questionCount ?? 0} lần, mới nhất trước`}</span></summary>
      <ul>
        {(d?.questions ?? []).map((q) => {
          const bn = botName?.(q.botId)
          const meta = [bn, gapAgo(q.createdAt), `${q.hits} đoạn`, q.topSimilarity !== null ? `gần nhất ${fmtSim(q.topSimilarity)}` : q.hits > 0 ? 'theo từ khoá' : null, q.answerCited === null ? 'Lượt dừng giữa chừng' : q.answerCited ? null : 'Không trích nguồn'].filter(Boolean).join(' · ')
          return <li key={q.logId}><span>{q.query}</span><span className="gap-q-m">{meta}</span></li>
        })}
      </ul>
    </details>
  )

  const draftBlock = !topic ? null : covered ? (
    <div className="gap-draft">
      <div className="gap-covered" role="note">
        <span>{src ? <>Phủ bởi <a href={kbPath({ collectionId: src.collectionId, sourceId: src.id })} onClick={(e) => { e.preventDefault(); navigate(kbPath({ collectionId: src.collectionId, sourceId: src.id })) }}>{src.title}</a>{` · ${src.addedByName} thêm ngày ${fmtDay(src.createdAt)}`}</> : 'Phủ bởi một mục trong bộ.'}</span>
        {topic.newSinceCovered > 0 && <span className="gap-warn">{`Có ${topic.newSinceCovered} câu mới sau khi phủ. Xem lại xem mục đã đủ chưa.`}</span>}
      </div>
      {!ro && <div><button type="button" className="cmp-btn" disabled={setStatus.isPending} onClick={() => setStatus.mutate('open')}>Mở lại</button></div>}
      <span className="kb-note">Nguồn phủ bị xoá hoặc lỗi thì chủ đề tự mở lại.</span>
    </div>
  ) : (
    <div className="gap-draft">
      <div className="gap-draft-h">
        <h2 id={`${uid}-h`}>Nháp FAQ</h2>
        {state === 'ready' && d?.draft && <span className="kb-faint">{`${d.draft.edited ? 'Đã sửa lúc' : 'Model phụ viết lúc'} ${draftAt ? fmtHm(draftAt) : ''}${d.draft.edited ? '' : ' ·'}`}</span>}
        {state === 'ready' && !ro && <button type="button" className="cmp-btn sm gap-rewrite" disabled={!canWrite} onClick={rewrite}>Viết lại</button>}
      </div>
      {ro && <p className="gap-box" role="note">{`Chỉ thành viên space ${d?.spaceName ?? 'này'} sửa được nháp của chủ đề này.`}</p>}
      {state === 'none' && helperReady && !ro && (
        <div className="gap-box">
          <span>{`Model phụ viết một mục FAQ từ ${topic.questionCount} câu hỏi của chủ đề. Chỗ nào cần dữ kiện của công ty sẽ để trống cho anh điền.`}</span>
          <button type="button" className="cmp-btn" disabled={!canWrite} onClick={() => write.mutate()}>Viết nháp FAQ</button>
        </div>
      )}
      {writing && (
        <div className="gap-box gap-writing" role="status">
          <div className="gap-spin-row"><span className="gap-spin" aria-hidden="true" /><span>Đang viết nháp…</span></div>
          <div className="gap-sk" /><div className="gap-sk" /><div className="gap-sk short" />
          <span className="kb-note">Thường mất 10–30 giây. Anh có thể rời trang; nháp vẫn được viết.</span>
        </div>
      )}
      {state === 'error' && (
        <div className="gap-box gap-err" role="alert">
          <strong>Chưa viết được nháp</strong>
          <span>{errLine}</span>
          {!ro && <button type="button" className="cmp-btn" disabled={!canWrite} onClick={rewrite}>Thử lại</button>}
        </div>
      )}
      {!helperReady && !writing && !ro && (
        <div className="gap-box">
          <button type="button" className="cmp-btn" disabled>Viết nháp FAQ</button>
          <span>Cần chọn Model phụ cho công ty để viết nháp. <a href={adminPath('overview')} onClick={(e) => { e.preventDefault(); navigate(adminPath('overview')) }}>Cài đặt → Model</a></span>
          <span className="kb-note">Anh vẫn tự soạn được: gõ vào ô bên dưới rồi Thêm vào bộ.</span>
        </div>
      )}
      {state === 'ready' && d?.draft?.note && (
        <div className="gap-box gap-note" role="note">
          <span>{d.draft.note}</span>
          <div className="gap-acts">
            {!ro && <button type="button" className="cmp-btn sm" disabled={setStatus.isPending} onClick={() => setStatus.mutate('dismissed')}>Bỏ qua chủ đề</button>}
          </div>
          <span className="kb-note">Nháp ngắn vẫn được viết bên dưới, nếu anh muốn thêm một mục rõ hơn.</span>
        </div>
      )}
      {showEditor && (
        <div className="gap-edit">
          <div className="field"><label htmlFor={`${uid}-t`}>Tiêu đề</label><input id={`${uid}-t`} value={title} maxLength={200} readOnly={ro} onChange={(e) => setTitle(e.target.value)} /></div>
          <div className="field"><label htmlFor={`${uid}-b`}>Nội dung (Markdown)</label><textarea id={`${uid}-b`} className="kb-md" rows={9} value={body} maxLength={20000} readOnly={ro} onChange={(e) => setBody(e.target.value)} /></div>
          {blanks.length > 0 && (
            <div className="gap-blanks" role="status" id={`${uid}-bl`}>
              <strong>{`Còn ${blanks.length} chỗ cần điền trước khi thêm vào bộ`}</strong>
              {blanks.map((b) => <span key={b}>{`· ${b}`}</span>)}
            </div>
          )}
          {!ro && <div className="gap-add">
            <div className="field"><label htmlFor={`${uid}-c`}>Thêm vào bộ</label>
              <select id={`${uid}-c`} value={targetId} onChange={(e) => setTarget(e.target.value)}>
                {collections.map((c) => <option key={c.id} value={c.id}>{c.scope === 'org' ? `${c.name} (công ty)` : c.name}</option>)}
              </select>
            </div>
            <button type="button" className="cmp-btn" disabled={save.isPending || !title.trim() || !body.trim()} onClick={() => save.mutate()}>Lưu nháp</button>
            <button type="button" className="btn-primary" disabled={blanks.length > 0 || !title.trim() || !body.trim() || !targetId || add.isPending} aria-describedby={blanks.length > 0 ? `${uid}-bl` : undefined} onClick={() => add.mutate(false)}>Thêm vào bộ</button>
          </div>}
          {!ro && <p className="kb-note">Thêm vào bộ tạo một mục soạn tay trong bộ đã chọn và đánh dấu chủ đề là Đã phủ. Câu hỏi đã được ẩn email, số điện thoại và mã số trước khi gửi Model phụ.</p>}
        </div>
      )}
    </div>
  )

  return (
    <aside className="gap-panel" data-phone={phone ? 'true' : undefined} aria-label="Chủ đề lỗ hổng">
      {phone && (
        <header className="gap-ph">
          <button ref={back} type="button" className="icon-btn" aria-label="Quay lại Lỗ hổng" onClick={onClose}><Icon name="back" /></button>
          <h2>Chủ đề lỗ hổng</h2>
          {menu}
        </header>
      )}
      <div className="gap-body">
        {detail.isPending && <p className="cite-wait" role="status">Đang mở chủ đề…</p>}
        {detail.isError && <div className="kb-load-err" role="alert"><span>{errText(detail.error)}</span><button type="button" className="cmp-btn sm" onClick={() => void detail.refetch()}>Thử lại</button></div>}
        {topic && (<>
          <div className="kbg-name">
            <div className="field"><label htmlFor={`${uid}-n`}>Chủ đề</label>
              <input id={`${uid}-n`} value={name} maxLength={200} readOnly={ro} onChange={(e) => setName(e.target.value)}
                onBlur={() => { if (ro) return; const t = name.trim(); if (!t) setName(topic.title); else if (t !== topic.title) rename.mutate(t) }} />
            </div>
            {!phone && menu}
          </div>
          {phone && (
            <div className="gap-tabs sc-tabs" role="tablist" aria-label="Phần của chủ đề">
              <button type="button" role="tab" aria-selected={part === 'q'} onClick={() => setPart('q')}>{`Câu hỏi ${topic.questionCount}`}</button>
              <button type="button" role="tab" aria-selected={part === 'd'} onClick={() => setPart('d')}>Nháp FAQ</button>
            </div>
          )}
          {(!phone || part === 'q') && questions}
          {(!phone || part === 'd') && draftBlock}
          {note && <p className={note.err ? 'form-error' : 'kb-msg'} role={note.err ? 'alert' : 'status'}>{note.text}</p>}
        </>)}
      </div>
      {ask && <Confirm title="Viết lại nháp?" body="Nháp hiện tại đã được sửa hoặc còn chữ chưa lưu. Viết lại sẽ ghi đè lên đó." ok="Viết lại" onOk={() => { setAsk(false); write.mutate() }} onClose={() => setAsk(false)} />}
      {personal && <PersonalConfirm items={personal} target={targetName} busy={add.isPending} error={add.isError && code(add.error) !== 'CONFLICT' ? errText(add.error) : null} onOk={() => add.mutate(true)} onClose={() => setPersonal(null)} />}
    </aside>
  )
}
