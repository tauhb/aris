import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { EvidenceKind, SuggestionItem } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'
import { navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { safeGet, safeSet } from '../lib/storage.ts'

const KIND: Record<EvidenceKind, string> = { message: 'Tin nhắn', open_work: 'Việc dở', memory: 'Ghi nhớ', routine: 'Routine' }
const OPEN: Record<EvidenceKind, string> = { message: 'Mở tin trong hội thoại', open_work: 'Mở việc dở', memory: 'Mở ghi nhớ', routine: 'Mở routine' }
const REASONS: Array<['done' | 'not_needed' | 'wrong', string]> = [['done', 'Đã làm rồi'], ['not_needed', 'Không cần'], ['wrong', 'Sai']]

/** Nháp vào ô nhắn: ô trống thì ghi thẳng; đã có chữ chưa gửi thì nối nháp mới xuống dưới, không ghi đè. */
function putDraft(botId: string, draft: string) {
  const key = `aris.draft.${botId}`
  const old = safeGet(key)
  if (!old?.trim()) safeSet(key, draft)
  else if (!old.includes(draft)) safeSet(key, `${old.trimEnd()}\n\n${draft}`)
}

/** Một đề xuất của trợ lý (bản vẽ Main, ChiTiet A và B): dẫn chứng thu gọn được, "Làm việc này" mở chat có nháp, "Bỏ qua" hỏi lý do. */
export function SuggestionCard({ item }: { item: SuggestionItem }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const [showEv, setShowEv] = useState(false)
  const [asking, setAsking] = useState(false)
  const [reason, setReason] = useState<'done' | 'not_needed' | 'wrong' | null>(null)
  const [own, setOwn] = useState('')
  const accept = useMutation({
    mutationFn: () => rpc.today.accept({ id: item.id }),
    // Nháp vào ô nhắn của bot như AppsPage; người dùng đọc, sửa rồi mới gửi.
    onSuccess: (r) => { putDraft(r.botId, r.draft); void qc.invalidateQueries({ queryKey: ['today'] }); navigate(`/app/${r.botId}`) },
  })
  const dismiss = useMutation({
    mutationFn: (why: string) => rpc.today.dismiss({ id: item.id, reason: why }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['today'] }),
  })
  const why = own.trim() || reason
  const n = item.evidence.length
  return (
    <article className="today-sug">
      <h3>{item.title}</h3>
      <div className="today-sug-meta">
        <span>{item.botName}</span>
        <button type="button" className="today-toggle" aria-expanded={showEv} onClick={() => setShowEv((v) => !v)}>
          {n} dẫn chứng<Icon name="chevron" />
        </button>
      </div>
      {showEv && (
        <ul className="today-ev">
          {item.evidence.map((e, i) => (
            <li key={`${e.sourceId}-${i}`}>
              <span className="k">{KIND[e.kind]}</span>
              <blockquote>{e.quote}</blockquote>
              {e.link && <a className="text-act" href={e.link} onClick={(ev) => { ev.preventDefault(); navigate(e.link!) }}>{OPEN[e.kind]}</a>}
            </li>
          ))}
        </ul>
      )}
      {asking ? (
        <div className="today-why" role="group" aria-label="Lý do bỏ qua">
          <p><strong>Vì sao bỏ qua?</strong> Đêm sau trợ lý sẽ không đề xuất lại.</p>
          <div className="today-why-pick">
            {REASONS.map(([k, label]) => <button key={k} type="button" className="ghost" aria-pressed={reason === k} onClick={() => setReason(k)}>{label}</button>)}
          </div>
          <label className="today-why-own"><span>Hoặc tự ghi (không bắt buộc)</span><input type="text" maxLength={200} value={own} onChange={(e) => setOwn(e.target.value)} /></label>
          {dismiss.isError && <p className="today-err" role="alert">Chưa bỏ qua được. Thử lại sau.</p>}
          <div className="today-acts">
            <button type="button" className="btn-primary" disabled={!why || dismiss.isPending} onClick={() => why && dismiss.mutate(why)}>Bỏ qua đề xuất</button>
            <button type="button" className="ghost" onClick={() => { setAsking(false); setReason(null); setOwn('') }}>Huỷ</button>
          </div>
        </div>
      ) : (
        <div className="today-acts">
          <button type="button" className="btn-primary" disabled={accept.isPending} onClick={() => accept.mutate()}>Làm việc này</button>
          <button type="button" className="ghost" disabled={accept.isPending} onClick={() => setAsking(true)}>Bỏ qua</button>
          {accept.isError && <span className="today-err" role="alert">Chưa mở được. Thử lại sau.</span>}
        </div>
      )}
    </article>
  )
}
