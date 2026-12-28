import { useEffect, useId, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type CitationItem, KB_FACTS_MAX, locLabel, parseFactLines } from '@aris/contracts'
import { useRpc, type Rpc } from '../lib/rpc.ts'
import { CitationPanel } from '../shell/Citations.tsx'
import { fmtDay, fmtDayLine, fmtHm } from '../lib/time.ts'
import { MQ, useMedia } from '../lib/useMedia.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { AddSource } from './AddSource.tsx'
import { Confirm } from './Confirm.tsx'
import { KbRowMenu } from './KbRowMenu.tsx'
import { errText, type KbCollection } from './types.ts'

export type KbFact = Awaited<ReturnType<Rpc['kb']['facts']['list']>>[number]
type Item = { question: string; expected: string; keywords: string[] }

const CHIP: Record<KbFact['status'], { text: string; cls: string }> = {
  covered: { text: 'Phủ', cls: 'pos' }, partial: { text: 'Phủ một phần', cls: 'warn' }, missing: { text: 'Chưa phủ', cls: 'neg' },
  queued: { text: 'Đang kiểm', cls: 'acc' }, checking: { text: 'Đang kiểm', cls: 'acc' }, unchecked: { text: 'Chưa kiểm', cls: 'quiet' }, error: { text: 'Lỗi kiểm', cls: 'neg' },
}
/** Thứ tự thẻ trên điện thoại: chưa phủ lên đầu, rồi phủ một phần, chưa kiểm hay lỗi, phủ ở cuối. */
const RANK: Record<KbFact['status'], number> = { missing: 0, partial: 1, error: 2, unchecked: 2, queued: 2, checking: 2, covered: 3 }
const NO_HELPER = 'Chấm theo từ khoá vì công ty chưa có Model phụ. Kết quả có thể sai.'
const waiting = (f: KbFact) => f.status === 'queued' || f.status === 'checking'
/** "hôm nay", "hôm qua" hoặc ngày/tháng của lần kiểm. */
const checkedDay = (iso: string) => { const d = new Date(iso); const l = fmtDayLine(d); return l === 'Hôm nay' || l === 'Hôm qua' ? l.toLowerCase() : fmtDay(d) }
const splitKeywords = (raw: string) => raw.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 10)

/**
 * Dữ kiện của bộ. Bộ công ty ở trang Quản trị (admin) đọc qua admin.kb.facts (đường kb.facts.* không nhận bộ công ty).
 * Còn dòng đang xếp hàng hay đang kiểm thì hỏi lại mỗi 3 giây. Dùng chung khoá với nhãn tab "Độ phủ x/y".
 */
export function useKbFacts(collectionId: string, admin: boolean) {
  const rpc = useRpc()
  return useQuery({
    queryKey: ['kb-facts', admin ? 'admin' : 'space', collectionId],
    queryFn: () => (admin ? rpc.admin.kb.facts({ collectionId }) : rpc.kb.facts.list({ collectionId })),
    refetchInterval: (q: { state: { data?: KbFact[] } }) => (q.state.data?.some(waiting) ? 3000 : false),
  })
}

/** Hộp sửa một dữ kiện: câu hỏi, đáp án mong đợi, từ khoá. Sửa thì dòng về "Chưa kiểm". */
function EditDialog({ fact, busy, error, onSave, onClose }: { fact: KbFact; busy: boolean; error: string | null; onSave(v: Item): void; onClose(): void }) {
  const id = useId()
  const box = useRef<HTMLFormElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [q, setQ] = useState(fact.question)
  const [e, setE] = useState(fact.expected)
  const [k, setK] = useState(fact.keywords.join(', '))
  const { requestClose } = useDialogTrap(box, { onClose, busy })
  useEffect(() => { input.current?.focus(); input.current?.select() }, [])
  const ready = !!q.trim() && !busy
  return (
    <div className="cmp-overlay" onPointerDown={(ev) => { if (ev.target === ev.currentTarget) requestClose() }}>
      <form ref={box} className="cmp-dialog" role="dialog" aria-modal="true" aria-labelledby={`${id}h`} onSubmit={(ev) => { ev.preventDefault(); if (ready) onSave({ question: q.trim(), expected: e.trim(), keywords: splitKeywords(k) }) }}>
        <h2 id={`${id}h`}>Sửa dữ kiện</h2>
        <div className="field"><label htmlFor={`${id}q`}>Câu hỏi</label><input id={`${id}q`} ref={input} value={q} maxLength={500} onChange={(ev) => setQ(ev.target.value)} /></div>
        <div className="field"><label htmlFor={`${id}e`}>Đáp án mong đợi (tuỳ chọn)</label><input id={`${id}e`} value={e} maxLength={1000} onChange={(ev) => setE(ev.target.value)} /></div>
        <div className="field"><label htmlFor={`${id}k`}>Từ khoá (tuỳ chọn, cách nhau bằng dấu phẩy)</label><input id={`${id}k`} value={k} onChange={(ev) => setK(ev.target.value)} /></div>
        <p className="kb-note">Sửa xong, dữ kiện về "Chưa kiểm" cho tới lần kiểm tiếp theo.</p>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="cmp-dacts">
          <button type="button" className="cmp-btn" onClick={onClose}>Huỷ</button>
          <button type="submit" className="btn-primary" disabled={!ready}>Lưu</button>
        </div>
      </form>
    </div>
  )
}

/**
 * Tab "Độ phủ" của một bộ (bản vẽ bảng 3, 7c): dải tóm tắt, form thêm một dữ kiện, "Dán nhiều dòng", bảng dữ kiện với chip trạng thái,
 * bằng chứng mở panel đoạn gốc (CitationPanel của 6a), "Thêm nguồn" ở dòng chưa phủ đủ, menu ⋯ Sửa / Kiểm lại / Xoá.
 * admin: bộ công ty ở trang Quản trị, đọc và ghi qua admin.kb.facts*. Bộ chỉ đọc (canEdit false) thì chỉ xem.
 */
export function FactsTab({ collectionId, spaceId, admin = false, collection }: { collectionId: string; spaceId?: string; admin?: boolean; collection?: KbCollection }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const useAdmin = admin || !spaceId
  const phone = useMedia(MQ.phone)
  const [formOpen, setFormOpen] = useState(false)
  const canEdit = collection?.canEdit ?? true
  const q = useKbFacts(collectionId, useAdmin)
  // Model phụ đã khai chưa: lấy từ danh sách lỗ hổng (cùng khoá với GapsTab nên không hỏi thêm).
  const gaps = useQuery({
    queryKey: ['kb-gaps', useAdmin ? 'admin' : spaceId, collectionId],
    queryFn: async () => (useAdmin ? { ...(await rpc.admin.kb.gaps({ collectionId })), ungrouped: 0 } : rpc.kb.gaps.list({ spaceId: spaceId!, collectionId })),
  })
  const uid = useId()
  const [question, setQuestion] = useState('')
  const [expected, setExpected] = useState('')
  const [keywords, setKeywords] = useState('')
  const [pasting, setPasting] = useState(false)
  const [raw, setRaw] = useState('')
  const [msg, setMsg] = useState<{ text: string; err: boolean } | null>(null)
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<KbFact | null>(null)
  const [deleting, setDeleting] = useState<KbFact | null>(null)
  const [cite, setCite] = useState<{ n: number; items: CitationItem[] } | null>(null)
  const facts = q.data ?? []
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['kb-facts'] }), qc.invalidateQueries({ queryKey: ['kb-list'] })])
  const fail = (e: unknown) => setMsg({ text: errText(e), err: true })

  const add = useMutation({
    mutationFn: (items: Item[]) => (useAdmin ? rpc.admin.kb.factsAdd({ collectionId, items }) : rpc.kb.facts.add({ collectionId, items })),
    onMutate: () => setMsg(null),
    onError: fail,
  })
  const update = useMutation({
    mutationFn: (v: { id: string } & Item) => (useAdmin ? rpc.admin.kb.factsUpdate(v) : rpc.kb.facts.update(v)),
    onSuccess: async () => { setEditing(null); await refresh() },
  })
  const del = useMutation({
    mutationFn: (id: string) => (useAdmin ? rpc.admin.kb.factsDelete({ id }) : rpc.kb.facts.delete({ id })),
    onSuccess: async () => { setDeleting(null); await refresh() },
  })
  const check = useMutation({
    mutationFn: (ids?: string[]) => {
      const input = ids ? { collectionId, ids } : { collectionId }
      return useAdmin ? rpc.admin.kb.factsCheck(input) : rpc.kb.facts.check(input)
    },
    onMutate: () => setMsg(null),
    onSuccess: () => void refresh(),
    onError: fail,
  })

  const submitOne = () => {
    const item = { question: question.trim(), expected: expected.trim(), keywords: splitKeywords(keywords) }
    if (!item.question || full) return
    add.mutate([item], { onSuccess: async () => { setQuestion(''); setExpected(''); setKeywords(''); await refresh() } })
  }
  const parsed = parseFactLines(raw)
  const room = Math.max(0, KB_FACTS_MAX - facts.length)
  const full = room === 0
  const over = parsed.length > room
  const submitMany = () => {
    if (!parsed.length || over) return
    add.mutate(parsed, { onSuccess: async () => { setRaw(''); setPasting(false); await refresh() } })
  }

  const n = { covered: 0, partial: 0, missing: 0 }
  for (const f of facts) if (f.status === 'covered' || f.status === 'partial' || f.status === 'missing') n[f.status]++
  const checked = facts.map((f) => f.checkedAt).filter((x): x is string => !!x).sort()
  const last = checked[checked.length - 1]
  const keywordsGrade = facts.some((f) => f.verdictBy === 'keywords')
  const graded = facts.some((f) => f.verdictBy)
  const busy = facts.some(waiting)
  const noHelper = !!gaps.data && !gaps.data.helperReady
  const open = (f: KbFact, n: number) => setCite({ n, items: f.evidence.map((e, k) => ({ n: k + 1, chunkId: e.chunkId, sourceId: e.sourceId, collectionId, title: e.title, loc: e.loc })) })
  const act = (f: KbFact) => (
    <>
      {canEdit && (f.status === 'partial' || f.status === 'missing') && <button type="button" className="cmp-btn sm" onClick={() => setAdding(true)}>Thêm nguồn</button>}
      {canEdit && f.status === 'unchecked' && <button type="button" className="cmp-btn sm" disabled={check.isPending} onClick={() => check.mutate([f.id])}>Kiểm</button>}
      {canEdit && !waiting(f) && (
        <KbRowMenu label={`Thao tác với dữ kiện ${f.question.length > 40 ? `${f.question.slice(0, 40)}…` : f.question}`} items={[
          { label: 'Sửa', onSelect: () => { update.reset(); setEditing(f) } },
          { label: 'Kiểm lại', onSelect: () => check.mutate([f.id]) },
          { label: 'Xoá', onSelect: () => { del.reset(); setDeleting(f) }, danger: true },
        ]} />
      )}
    </>
  )

  return (
    <div className="fact-tab">
      {q.isError && <div className="kb-load-err" role="alert"><span>{errText(q.error)}</span><button type="button" className="cmp-btn sm" onClick={() => void q.refetch()}>Thử lại</button></div>}
      {msg && <p className={msg.err ? 'form-error' : 'kb-msg'} role={msg.err ? 'alert' : 'status'}>{msg.text}</p>}
      {facts.length > 0 && (
        <section className="fact-sum" aria-label="Tóm tắt độ phủ">
          <div className="fact-sum-main">
            <div className="fact-sum-line"><span className="fact-sum-n">{`${n.covered}/${facts.length}`}</span><span>{`dữ kiện đã có nguồn · ${n.partial} phủ một phần · ${n.missing} chưa phủ`}</span></div>
            <div className="fact-bar" role="img" aria-label={`${n.covered} phủ, ${n.partial} phủ một phần, ${n.missing} chưa phủ`}>
              <span className="pos" style={{ flexGrow: n.covered }} /><span className="warn" style={{ flexGrow: n.partial }} /><span className="neg" style={{ flexGrow: n.missing }} />
              <span className="rest" style={{ flexGrow: facts.length - n.covered - n.partial - n.missing }} />
            </div>
            <span className="kb-note">{[last ? `Kiểm lúc ${fmtHm(last)} ${checkedDay(last)}` : 'Chưa kiểm lần nào', graded ? (keywordsGrade ? 'chấm theo từ khoá' : 'chấm bằng Model phụ') : null].filter(Boolean).join(' · ')}</span>
          </div>
          {canEdit && !phone && (<>
            <button type="button" className="cmp-btn sm" onClick={() => setPasting((v) => !v)}>Dán nhiều dòng</button>
            <button type="button" className="cmp-btn sm" disabled={check.isPending || busy} onClick={() => check.mutate(undefined)}>{busy ? 'Đang kiểm…' : 'Kiểm độ phủ'}</button>
          </>)}
        </section>
      )}
      {canEdit && (!phone || formOpen || facts.length === 0) && (
        <form className="fact-add" aria-label="Thêm dữ kiện" onSubmit={(e) => { e.preventDefault(); submitOne() }}>
          <div className="field"><label htmlFor={`${uid}q`}>Câu hỏi bộ này phải trả lời được</label><input id={`${uid}q`} value={question} maxLength={500} placeholder="Ví dụ: Thời gian thử việc bao lâu?" onChange={(e) => setQuestion(e.target.value)} /></div>
          <div className="field"><label htmlFor={`${uid}e`}>Đáp án mong đợi (tuỳ chọn)</label><input id={`${uid}e`} value={expected} maxLength={1000} placeholder="Ví dụ: 2 tháng" onChange={(e) => setExpected(e.target.value)} /></div>
          <div className="field"><label htmlFor={`${uid}k`}>Từ khoá (tuỳ chọn)</label><input id={`${uid}k`} value={keywords} placeholder="thử việc, 2 tháng" onChange={(e) => setKeywords(e.target.value)} /></div>
          <button type="submit" className="btn-primary" disabled={!question.trim() || full || add.isPending}>Thêm</button>
          {(facts.length === 0 || phone) && <button type="button" className="cmp-btn" onClick={() => setPasting((v) => !v)}>Dán nhiều dòng</button>}
        </form>
      )}
      {canEdit && pasting && (
        <section className="fact-paste" aria-labelledby={`${uid}h`}>
          <h2 id={`${uid}h`}>Dán nhiều dòng</h2>
          <div className="field">
            <label htmlFor={`${uid}ta`}>Mỗi dòng: câu hỏi | đáp án | từ khoá1, từ khoá2. Phần sau dấu | có thể bỏ.</label>
            <textarea id={`${uid}ta`} rows={4} value={raw} onChange={(e) => setRaw(e.target.value)} />
          </div>
          {over && <p className="form-error" role="alert">{`Bộ chỉ giữ tối đa ${KB_FACTS_MAX} dữ kiện, còn chỗ cho ${room}.`}</p>}
          <div className="fact-paste-acts">
            <span className="kb-faint">{`Đọc được ${parsed.length} dữ kiện`}</span>
            <button type="button" className="cmp-btn" onClick={() => { setPasting(false); setRaw('') }}>Huỷ</button>
            <button type="button" className="btn-primary" disabled={!parsed.length || over || add.isPending} onClick={submitMany}>{`Thêm ${parsed.length} dữ kiện`}</button>
          </div>
        </section>
      )}
      {adding && <AddSource collectionId={collectionId} forGuests={collection?.forGuests ?? false} onClose={() => setAdding(false)} />}
      {q.data && facts.length === 0 && (
        <div className="kb-none">
          Chưa có dữ kiện nào. Liệt kê những câu bộ này bắt buộc phải trả lời được, Aris sẽ kiểm xem tài liệu đã phủ chưa và báo khi nguồn đổi.
          {noHelper && <span>{NO_HELPER}</span>}
        </div>
      )}
      {facts.length > 0 && noHelper && <p className="kb-note fact-nohelper">{NO_HELPER}</p>}
      {facts.length > 0 && phone && (
        <ul className="fact-cards" aria-label="Dữ kiện">
          {[...facts].sort((a, b) => RANK[a.status] - RANK[b.status]).map((f) => {
            const chip = CHIP[f.status]
            return (
              <li key={f.id} className="fact-card">
                <div className="fact-card-q">{f.question}</div>
                <div className="fact-card-s">
                  <span className={`tag ${chip.cls}`}>{chip.text}</span>
                  {f.verdictBy === 'keywords' && f.status !== 'unchecked' && <span className="tag quiet">chấm thô</span>}
                  {f.reason && <span className="fact-card-r">{f.reason}</span>}
                </div>
                {f.evidence.map((e, k) => <button key={e.chunkId} type="button" className="fact-ev" onClick={() => open(f, k + 1)}>{`[${k + 1}] ${e.title}${locLabel(e.loc) ? ` · ${locLabel(e.loc)}` : ''}`}</button>)}
                <div className="fact-card-a">{act(f)}</div>
              </li>
            )
          })}
        </ul>
      )}
      {facts.length > 0 && !phone && (<>
        <div className="kb-table-wrap">
          <table className="kb-table fact-table">
            <thead><tr><th scope="col">Câu hỏi</th><th scope="col">Đáp án mong đợi</th><th scope="col">Kết quả</th><th scope="col">Bằng chứng</th><th scope="col"><span className="visually-hidden">Thao tác</span></th></tr></thead>
            <tbody>
              {facts.map((f) => {
                const chip = CHIP[f.status]
                return (
                  <tr key={f.id}>
                    <td className="fact-q">{f.question}</td>
                    <td>{f.expected || '–'}</td>
                    <td className="kb-stc">
                      <span className={`tag ${chip.cls}`}>{chip.text}</span>
                      {f.verdictBy === 'keywords' && f.status !== 'unchecked' && <span className="tag quiet fact-rough">chấm thô</span>}
                      {f.reason && <small>{f.reason}</small>}
                    </td>
                    <td>
                      {f.evidence.length === 0 ? '–' : f.evidence.map((e, k) => (
                        <button key={e.chunkId} type="button" className="fact-ev" onClick={() => open(f, k + 1)}>{`[${k + 1}] ${e.title}${locLabel(e.loc) ? ` · ${locLabel(e.loc)}` : ''}`}</button>
                      ))}
                    </td>
                    <td className="kb-acts fact-acts"><div>{act(f)}</div></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <p className="kb-note">Nút ⋯: Sửa, Kiểm lại, Xoá. Sửa câu hỏi hay đáp án thì dữ kiện về "Chưa kiểm". Tối đa 200 dữ kiện mỗi bộ. Bấm bằng chứng mở đoạn gốc ở panel phải.</p>
      </>)}
      {phone && canEdit && (
        <div className="fact-foot">
          <button type="button" className="btn-primary" aria-expanded={formOpen} onClick={() => setFormOpen((v) => !v)}>Thêm dữ kiện</button>
          <button type="button" className="cmp-btn" disabled={check.isPending || busy || facts.length === 0} onClick={() => check.mutate(undefined)}>{busy ? 'Đang kiểm…' : 'Kiểm độ phủ'}</button>
        </div>
      )}
      {cite && (() => {
        const item = cite.items.find((x) => x.n === cite.n)
        return item ? <CitationPanel item={item} others={cite.items} onOpen={(n) => setCite({ ...cite, n })} onClose={() => setCite(null)} /> : null
      })()}
      {editing && <EditDialog key={editing.id} fact={editing} busy={update.isPending} error={update.error ? errText(update.error) : null}
        onSave={(v) => update.mutate({ id: editing.id, ...v })} onClose={() => setEditing(null)} />}
      {deleting && <Confirm title={`Xoá dữ kiện "${deleting.question.length > 60 ? `${deleting.question.slice(0, 60)}…` : deleting.question}"?`} body="Dữ kiện và kết quả kiểm của nó bị xoá, không khôi phục được." busy={del.isPending}
        error={del.error ? errText(del.error) : null} onOk={() => del.mutate(deleting.id)} onClose={() => setDeleting(null)} />}
    </div>
  )
}
