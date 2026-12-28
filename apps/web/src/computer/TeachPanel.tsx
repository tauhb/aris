import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { TeachStepT } from '@aris/contracts'
import { useRpc } from '../lib/rpc.ts'

const mmss = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` }
const host = (u: string) => u.replace(/^https?:\/\//, '').replace(/\/$/, '')
const SECRET = '••• bí mật, không ghi giá trị'

/** Một dòng mô tả bước đã ghi theo tên phần tử; ô bí mật không bao giờ hiện giá trị. */
export function describeStep(s: TeachStepT): { title: string; sub: string; secret: boolean } {
  const t = s.target
  const name = t ? t.name || t.label || t.placeholder || t.text || t.tag || '' : ''
  if (s.kind === 'navigate') return { title: 'Mở trang', sub: host(s.url), secret: false }
  if (s.kind === 'input') return s.secret ? { title: `Nhập ô "${name}"`, sub: SECRET, secret: true } : { title: `Nhập ô "${name}"`, sub: s.value ?? '', secret: false }
  if (s.kind === 'select') return { title: `Chọn "${name}" = ${s.value ?? ''}`, sub: s.title, secret: false }
  if (s.kind === 'key') return { title: `Nhấn phím ${s.key ?? ''}`, sub: s.title, secret: false }
  if (s.kind === 'submit') return { title: 'Gửi biểu mẫu', sub: s.secret ? 'có ô bí mật, không ghi giá trị' : s.title, secret: !!s.secret }
  if (s.kind === 'click') {
    if (!t) return { title: 'Bấm vào màn hình', sub: 'không nhận ra phần tử', secret: false }
    const what = t.role === 'button' ? 'nút ' : t.role === 'link' ? 'liên kết ' : ''
    return { title: `Bấm ${what}"${name}"`, sub: s.title, secret: false }
  }
  return { title: s.kind, sub: s.title, secret: false }
}

export function useTeach(sessionId: string, live = true) {
  const rpc = useRpc()
  return useQuery({ queryKey: ['teach', sessionId], queryFn: () => rpc.teach.get({ sessionId }), refetchInterval: live ? 1500 : false })
}

/** Dải đỏ báo đang ghi thao tác (chỉ khi phiên còn ở trạng thái ghi). */
export function TeachBar({ sessionId, botName, expiresAt, onStopped }: { sessionId: string; botName: string; expiresAt: Date; onStopped?: () => void }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const t = useTeach(sessionId)
  const [now, setNow] = useState(Date.now())
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(i) }, [])
  const stop = useMutation({ mutationFn: () => rpc.teach.stop({ sessionId }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['teach', sessionId] }); onStopped?.() } })
  if (t.data?.state !== 'recording') return null
  return (
    <div className="tc-rec" role="status">
      <span className="tc-live" aria-hidden="true" />
      <span><b>Đang ghi thao tác để dạy {botName}</b> · bạn đang cầm máy · còn <span className="num">{mmss(new Date(expiresAt).getTime() - now)}</span></span>
      {stop.error && <span className="tc-err" role="alert">{(stop.error as Error).message}</span>}
      <button type="button" className="tc-stop" disabled={stop.isPending} onClick={() => stop.mutate()}>Dừng và soạn skill</button>
    </div>
  )
}

/** Ngăn phải lúc dạy: các bước vừa ghi và ô kể cho bot. */
export function TeachPanel({ sessionId, botName }: { sessionId: string; botName: string }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const t = useTeach(sessionId)
  const [text, setText] = useState('')
  const note = useMutation({
    mutationFn: () => rpc.teach.note({ sessionId, text: text.trim() }),
    onSuccess: () => { setText(''); void qc.invalidateQueries({ queryKey: ['teach', sessionId] }) },
  })
  const steps = t.data?.steps ?? []
  const list = useRef<HTMLOListElement>(null)
  // Bước mới nhất luôn trong tầm nhìn.
  useEffect(() => { const el = list.current; if (el && steps.length) el.scrollTop = el.scrollHeight }, [steps.length])
  return (
    <aside className="pc-log tc-side" aria-labelledby="tc-h">
      <h2 id="tc-h">Bước đã ghi <span className="num">{steps.length} bước</span></h2>
      {steps.length === 0 && <p className="pc-muted">Làm thử trên màn hình: mỗi lần bấm, nhập, chọn sẽ hiện ở đây.</p>}
      <ol className="tc-steps" ref={list}>
        {steps.map((s, i) => {
          const d = describeStep(s)
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: danh sách bước chỉ nối thêm, thứ tự không đổi
            <li key={i} aria-current={i === steps.length - 1 ? 'step' : undefined}>
              <i className="num">{i + 1}</i>
              <p><b>{d.title}</b>{d.sub && <span className={d.secret ? 'tc-sub secret' : 'tc-sub'}>{d.sub}</span>}{s.note && <span className="tc-say">{s.note}</span>}</p>
            </li>
          )
        })}
      </ol>
      <form className="tc-note" onSubmit={(e) => { e.preventDefault(); if (text.trim()) note.mutate() }}>
        <label htmlFor="tc-note">Kể cho {botName} bạn đang làm gì</label>
        <textarea id="tc-note" rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="Ví dụ: nếu không có đơn nào thì báo 0 đồng" />
        <div className="tc-row">
          <span>{steps.length ? `Ghi chú gắn vào bước ${steps.length}` : 'Ghi chú gắn vào bước đầu tiên'}</span>
          <button type="submit" className="ghost" disabled={!text.trim() || note.isPending}>Gửi ghi chú</button>
        </div>
        {note.error && <p className="form-error" role="alert">{(note.error as Error).message}</p>}
      </form>
    </aside>
  )
}
