import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { WatchBot, WatchItemRow, WatchRow, WatchSchedule } from '@aris/contracts'
import { navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { fmtListTime } from '../lib/time.ts'
import { Switch } from '../settings/Notifications.tsx'

/** Chữ lịch: "Mỗi giờ" / "Mỗi 3 giờ" / "Mỗi ngày lúc HH:MM". */
export const scheduleText = (s: WatchSchedule) => (s.kind === 'hourly' ? 'Mỗi giờ' : s.kind === 'every3h' ? 'Mỗi 3 giờ' : `Mỗi ngày lúc ${s.at}`)
const KINDS: { kind: WatchSchedule['kind']; label: string }[] = [{ kind: 'hourly', label: 'Mỗi giờ' }, { kind: 'every3h', label: 'Mỗi 3 giờ' }, { kind: 'daily', label: 'Mỗi ngày' }]
const usable = (b: WatchBot) => b.gmail || b.calendar
const errText = (e: unknown) => (e instanceof Error ? e.message : 'Không lưu được, thử lại sau.')
const CONNECTIONS = '/app/skills/connections'

/** Mục mới do Theo dõi tìm thấy: mục gấp đứng đầu, bấm Xong thì bỏ khỏi danh sách và huy hiệu. */
function ItemList({ items }: { items: WatchItemRow[] }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const done = useMutation({ mutationFn: (id: string) => rpc.today.watchItems.done({ id }), onSuccess: () => qc.invalidateQueries({ queryKey: ['today'] }) })
  const sorted = [...items].sort((a, b) => Number(b.urgent) - Number(a.urgent))
  return (
    <>
      <ul className="today-work watch-items">
        {sorted.map((w) => (
          <li key={w.id}>
            <span className="t">{w.urgent && <span className="today-pill warn">Gấp</span>} <strong>{w.title}</strong>
              <span className="watch-sum">{w.summary}</span></span>
            <span className="b">{w.botName}</span>
            <span className="today-when">{fmtListTime(new Date(w.createdAt))}</span>
            <button type="button" className="ghost" disabled={done.isPending} onClick={() => done.mutate(w.id)}>Xong</button>
          </li>
        ))}
      </ul>
      {done.isError && <p className="form-error small" role="alert">{errText(done.error)}</p>}
    </>
  )
}

function WatchLine({ w, onChanged }: { w: WatchRow; onChanged(): void }) {
  const rpc = useRpc()
  const toggle = useMutation({ mutationFn: () => rpc.today.watches.update({ id: w.id, enabled: !w.enabled }), onSuccess: onChanged })
  const remove = useMutation({ mutationFn: () => rpc.today.watches.remove({ id: w.id }), onSuccess: onChanged })
  const err = toggle.error ?? remove.error
  return (
    <li className="watch-line">
      <span className="t watch-ins">{w.instruction}</span>
      <span className="b">Bot: {w.botName}</span>
      <span className="today-when">{scheduleText(w.schedule)}</span>
      <Switch on={w.enabled} locked={toggle.isPending} label={`Bật theo dõi: ${w.instruction}`} onToggle={() => toggle.mutate()} />
      <button type="button" className="ghost" disabled={remove.isPending} onClick={() => { if (window.confirm('Xoá Theo dõi này?')) remove.mutate() }}>Xoá</button>
      {err && <p className="form-error small watch-err" role="alert">{errText(err)}</p>}
    </li>
  )
}

function WatchForm({ bots, onSaved, onCancel }: { bots: WatchBot[]; onSaved(): void; onCancel(): void }) {
  const rpc = useRpc()
  const ok = bots.filter(usable)
  const [instruction, setInstruction] = useState('')
  const [botId, setBotId] = useState(ok[0]?.id ?? '')
  const [kind, setKind] = useState<WatchSchedule['kind']>('hourly')
  const [at, setAt] = useState('08:00')
  const schedule: WatchSchedule = kind === 'daily' ? { kind, at } : { kind }
  const create = useMutation({ mutationFn: () => rpc.today.watches.create({ botId, instruction: instruction.trim(), schedule }), onSuccess: onSaved })
  if (!ok.length) {
    return (
      <div className="watch-form">
        <p className="muted">Chưa có bot nào nối Gmail hoặc Lịch cho bạn.</p>
        <a className="text-act" href={CONNECTIONS} onClick={(e) => { e.preventDefault(); navigate(CONNECTIONS) }}>Nối Gmail hoặc Lịch ở Kết nối</a>
      </div>
    )
  }
  return (
    <form className="watch-form" onSubmit={(e) => { e.preventDefault(); if (instruction.trim() && botId) create.mutate() }}>
      <label className="watch-f">Canh gì?
        <textarea rows={2} value={instruction} placeholder="Ví dụ: mail từ khách có chữ hợp đồng" onChange={(e) => setInstruction(e.target.value)} />
      </label>
      <fieldset className="watch-f" role="radiogroup" aria-label="Bot">
        <legend>Bot</legend>
        {bots.map((b) => (
          <label key={b.id} className={usable(b) ? 'watch-bot' : 'watch-bot off'}>
            <input type="radio" name="watch-bot" value={b.id} checked={botId === b.id} disabled={!usable(b)} onChange={() => setBotId(b.id)} />
            {b.name}{!usable(b) && <span className="today-when"> · chưa có Gmail/Lịch</span>}
          </label>
        ))}
      </fieldset>
      <div className="watch-f" role="radiogroup" aria-label="Lịch">
        {KINDS.map((k) => <button key={k.kind} type="button" role="radio" aria-checked={kind === k.kind} className="ghost watch-kind" onClick={() => setKind(k.kind)}>{k.label}</button>)}
        {kind === 'daily' && <label className="watch-at">Giờ <input type="time" value={at} onChange={(e) => setAt(e.target.value)} /></label>}
      </div>
      {create.isError && <p className="form-error small" role="alert">{errText(create.error)}</p>}
      <div className="watch-actions">
        <button type="submit" className="btn-primary" disabled={create.isPending || !instruction.trim() || !botId}>Lưu</button>
        <button type="button" className="ghost" onClick={onCancel}>Huỷ</button>
      </div>
    </form>
  )
}

/** Khối "Theo dõi của tôi" (NC21b): mục mới, danh sách Theo dõi và form thêm. Chỉ đọc Gmail/Lịch của chính mình. */
export function WatchBlock({ items }: { items: WatchItemRow[] }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['today', 'watches'], queryFn: () => rpc.today.watches.list() })
  const [adding, setAdding] = useState(false)
  const changed = () => { void qc.invalidateQueries({ queryKey: ['today'] }); void qc.invalidateQueries({ queryKey: ['today', 'watches'] }) }
  const watches = q.data?.watches ?? []
  return (
    <section className="today-sec" aria-label="Theo dõi của tôi">
      <div className="today-h"><h2>Theo dõi của tôi</h2>{items.length > 0 && <span className="today-n num">{items.length}</span>}</div>
      {items.length > 0 && <ItemList items={items} />}
      {watches.length > 0 && <ul className="today-work watch-list">{watches.map((w) => <WatchLine key={w.id} w={w} onChanged={changed} />)}</ul>}
      {q.isError && <p className="form-error small" role="alert">Không tải được danh sách Theo dõi.</p>}
      {adding
        ? <WatchForm bots={q.data?.bots ?? []} onSaved={() => { setAdding(false); changed() }} onCancel={() => setAdding(false)} />
        : <button type="button" className="ghost" onClick={() => setAdding(true)}>Thêm theo dõi</button>}
    </section>
  )
}
