import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useRpc } from '../lib/rpc.ts'
import { formatMoney, fromUsd, levelOf, parseMoneyInput, safeMoney, type MoneyPolicy } from '../lib/money.ts'

const showAmount = (usd: number | null, m: MoneyPolicy) => (usd == null ? '' : m.currency === 'VND' ? fromUsd(usd, m).toLocaleString('vi-VN') : usd.toLocaleString('vi-VN', { maximumFractionDigits: 2 }))

function AmountInput({ label, usd, money, placeholder, onSave }: { label: string; usd: number | null; money: MoneyPolicy; placeholder?: string; onSave(v: number | null): void }) {
  const shown = showAmount(usd, money)
  const [v, setV] = useState(shown)
  useEffect(() => setV(shown), [shown])
  const commit = () => { const a = parseMoneyInput(v, money.currency); if (a !== null && Number.isNaN(a)) { setV(shown); return } if (v !== shown) onSave(a) }
  return <input className="bg-in num" aria-label={label} value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
}

function Share({ share }: { share: number | null }) {
  if (share == null) return <span className="bg-faint">—</span>
  const lvl = levelOf(share)
  return <span className="bg-share"><span className="ug-bar sm" data-level={lvl}><div style={{ width: `${Math.min(100, share * 100)}%` }} /></span><b className={`lvl-${lvl}`}>{Math.round(share * 100)}%</b></span>
}

const KIND_LABEL = { own: 'riêng', default: 'mức chung', unlimited: 'không giới hạn', none: 'chưa có' } as const
type Tab = 'department' | 'user' | 'bot'

/** Quản trị → Ngân sách (NC15b): đơn vị tiền và tỉ giá, trần công ty, mức chung mỗi người, bảng trần theo người, phòng ban, bot. */
export function Budget() {
  const rpc = useRpc()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['admin-budget'], queryFn: () => rpc.admin.budget.overview({}) })
  const done = () => { void qc.invalidateQueries({ queryKey: ['admin-budget'] }); void qc.invalidateQueries({ queryKey: ['usage-month'] }) }
  const set = useMutation({ mutationFn: (i: Parameters<typeof rpc.admin.budget.set>[0]) => rpc.admin.budget.set(i), onSuccess: done })
  const money = useMutation({ mutationFn: (i: Parameters<typeof rpc.admin.budget.setMoney>[0]) => rpc.admin.budget.setMoney(i), onSuccess: done })
  const dismiss = useMutation({ mutationFn: () => rpc.admin.budget.dismissNudge({}), onSuccess: done })
  // ?scope=&id= từ nút "Nâng trần" ở thẻ Đã chạm trần: mở đúng bảng và đánh dấu dòng.
  const focus = useRef(new URLSearchParams(location.search)).current
  const focusScope = focus.get('scope'); const focusId = focus.get('id')
  const [tab, setTab] = useState<Tab>(focusScope === 'department' || focusScope === 'bot' || focusScope === 'user' ? focusScope : 'user')
  const [near, setNear] = useState(false)
  const [rate, setRate] = useState('')
  const [needRate, setNeedRate] = useState(false)
  const rateRef = useRef<HTMLInputElement>(null)
  const serverRate = q.data?.money.vndPerUsd ?? null
  useEffect(() => { setRate(serverRate ? serverRate.toLocaleString('vi-VN') : ''); if (serverRate) setNeedRate(false) }, [serverRate])
  const d = q.data
  // biome-ignore lint/correctness/useExhaustiveDependencies: cuộn tới dòng được chỉ định khi dữ liệu về lần đầu
  useEffect(() => { if (d && focusId) document.querySelector('.bg-table tr.is-focus')?.scrollIntoView?.({ block: 'center' }) }, [!!d])
  if (!d) return <section className="bg-view" aria-busy="true">{q.isPending && <p className="adm-empty">Đang tải…</p>}{q.isError && <p className="form-error" role="alert">{(q.error as Error).message}</p>}</section>
  const raw = d.money
  const m = safeMoney(raw)
  const nearOnly = <T extends { share: number | null }>(rows: T[]) => (near ? rows.filter((r) => (r.share ?? 0) >= 0.8) : rows)
  const err = set.error ?? money.error
  return (
    <section className="bg-view">
      <div className="adm-head">
        <div><h1 className="adm-h">Ngân sách</h1><p className="adm-sub">Trần chi tiêu theo tháng (múi giờ công ty), về 0 ngày 1. Chạm trần thì bot dừng trước lời gọi model kế tiếp. Bot chạy bằng gói thuê bao không tính.</p></div>
        <div className="bg-money">
          <span className="bg-faint">Đơn vị</span>
          <div className="seg" role="radiogroup" aria-label="Đơn vị tiền">
            {(['USD', 'VND'] as const).map((c) => <button key={c} type="button" role="radio" aria-checked={raw.currency === c} onClick={() => { if (c === 'USD') money.mutate({ currency: 'USD' }); else if (raw.vndPerUsd) money.mutate({ currency: 'VND', vndPerUsd: raw.vndPerUsd }); else { setNeedRate(true); rateRef.current?.focus() } }}>{c}</button>)}
          </div>
          <label className="bg-rate"><span className="bg-faint">Tỉ giá</span><input ref={rateRef} className="bg-in num" aria-label="Tỉ giá đồng mỗi USD" value={rate} onChange={(e) => setRate(e.target.value)}
            onBlur={() => { const r = parseMoneyInput(rate, 'VND', { rate: true }); if (r === null || Number.isNaN(r)) { setRate(serverRate ? serverRate.toLocaleString('vi-VN') : ''); return } if (r !== serverRate) money.mutate({ currency: 'VND', vndPerUsd: r }) }} /><span className="bg-faint">đ/USD</span></label>
          {needRate && !raw.vndPerUsd && <span className="bg-faint" role="status">Nhập tỉ giá để dùng VND</span>}
        </div>
      </div>
      {err && <p className="form-error" role="alert">{(err as Error).message}</p>}
      {raw.currency === 'VND' && !raw.vndPerUsd && <p className="form-error" role="alert">Đang tính bằng đồng nhưng chưa có tỉ giá. Anh nhập tỉ giá để xem tiền bằng đồng; tạm thời hiện bằng USD.</p>}
      {d.nudge && (
        <div className="bg-nudge" role="status">
          <span>Chưa đặt trần chi tiêu. Bot có thể dùng không giới hạn.</span>
          <button type="button" className="btn-primary sm" onClick={() => document.getElementById('bg-org')?.querySelector('input')?.focus()}>Đặt trần</button>
          <button type="button" className="text-act" onClick={() => dismiss.mutate()}>Ẩn</button>
        </div>
      )}
      <div className="bg-cards">
        <section className="bg-card" aria-label="Trần công ty">
          <span className="bg-faint">Công ty · tháng này</span>
          <b className="bg-big">{formatMoney(d.org.spentUsd, m)}</b>
          {d.org.limitUsd != null && <Share share={d.org.spentUsd / d.org.limitUsd} />}
          <label className="bg-line"><span className="bg-faint">Trần mỗi tháng</span><span id="bg-org"><AmountInput label="Trần công ty mỗi tháng" usd={d.org.limitUsd} money={m} placeholder="Không giới hạn" onSave={(a) => set.mutate({ scope: 'org', amount: a })} /></span><span className="bg-faint">{m.currency === 'VND' ? 'đ' : 'USD'} · để trống là không giới hạn</span></label>
        </section>
        <section className="bg-card" aria-label="Mức chung mỗi người">
          <span className="bg-faint">Mức chung mỗi người</span>
          <b className="bg-big">{d.userDefault == null ? 'Không giới hạn' : formatMoney(d.userDefault, m)}</b>
          <span className="bg-faint">Áp cho {d.people.filter((p) => p.kind === 'default').length} người · {d.people.filter((p) => p.kind === 'own').length} người có mức riêng · {d.people.filter((p) => (p.share ?? 0) >= 0.8).length} người đã qua 80%</span>
          <label className="bg-line"><span className="bg-faint">Mức chung</span><AmountInput label="Mức chung mỗi người" usd={d.userDefault} money={m} placeholder="Không giới hạn" onSave={(a) => set.mutate({ scope: 'user_default', amount: a })} /></label>
        </section>
      </div>
      <div className="bg-tools">
        <div className="seg" role="tablist" aria-label="Bảng">
          {([['department', 'Phòng ban'], ['user', 'Người'], ['bot', 'Bot']] as const).map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{l}</button>)}
        </div>
        <label className="bg-check"><input type="checkbox" checked={near} onChange={(e) => setNear(e.target.checked)} />Chỉ gần trần (≥ 80%)</label>
      </div>
      {tab === 'user' && (
        <table className="bg-table" aria-label="Người">
          <thead><tr><th>Người</th><th>Phòng ban</th><th>Đã dùng</th><th>Trần</th><th>Kiểu trần</th><th>%</th></tr></thead>
          <tbody>{nearOnly(d.people).map((p) => (
            <tr key={p.userId} className={focusScope === 'user' && focusId === p.userId ? 'is-focus' : undefined}><td data-label="Người"><b>{p.name}</b></td><td className="bg-faint" data-label="Phòng ban">{p.departments.join(', ')}</td><td className="num" data-label="Đã dùng">{formatMoney(p.spentUsd, m)}</td>
              <td data-label="Trần"><AmountInput label={`Trần của ${p.name}`} usd={p.kind === 'own' ? p.limitUsd : null} money={m} placeholder={p.kind === 'default' ? showAmount(d.userDefault, m) : 'Không giới hạn'} onSave={(a) => set.mutate({ scope: 'user', scopeId: p.userId, amount: a })} /></td>
              <td data-label="Kiểu trần"><span className={`pill ${p.kind === 'unlimited' ? 'positive' : 'neutral'}`}>{KIND_LABEL[p.kind]}</span>{p.kind !== 'unlimited' && <button type="button" className="text-act sm" onClick={() => set.mutate({ scope: 'user', scopeId: p.userId, amount: null, unlimited: true })}>Không giới hạn</button>}</td>
              <td data-label="%"><Share share={p.share} /></td></tr>
          ))}</tbody>
        </table>
      )}
      {tab === 'department' && (
        <table className="bg-table" aria-label="Phòng ban">
          <thead><tr><th>Phòng ban</th><th>Người</th><th>Đã dùng</th><th>Trần</th><th>%</th></tr></thead>
          <tbody>{nearOnly(d.departments).map((x) => (
            <tr key={x.id} className={focusScope === 'department' && focusId === x.id ? 'is-focus' : undefined}><td data-label="Phòng ban"><b>{x.name}</b></td><td className="bg-faint" data-label="Người">{x.members}</td><td className="num" data-label="Đã dùng">{formatMoney(x.spentUsd, m)}</td>
              <td data-label="Trần"><AmountInput label={`Trần phòng ${x.name}`} usd={x.limitUsd} money={m} placeholder="Không giới hạn" onSave={(a) => set.mutate({ scope: 'department', scopeId: x.id, amount: a })} /></td><td data-label="%"><Share share={x.share} /></td></tr>
          ))}</tbody>
        </table>
      )}
      {tab === 'bot' && (
        <table className="bg-table" aria-label="Bot">
          <thead><tr><th>Bot</th><th>Chủ bot</th><th>Đã dùng</th><th>Trần</th><th>%</th></tr></thead>
          <tbody>{nearOnly(d.bots).map((x) => (
            <tr key={x.id} className={focusScope === 'bot' && focusId === x.id ? 'is-focus' : undefined}><td data-label="Bot"><b>{x.name}</b></td><td className="bg-faint" data-label="Chủ bot">{x.ownerName}</td><td className="num" data-label="Đã dùng">{formatMoney(x.spentUsd, m)}</td>
              <td data-label="Trần"><AmountInput label={`Trần bot ${x.name}`} usd={x.limitUsd} money={m} placeholder="Không giới hạn" onSave={(a) => set.mutate({ scope: 'bot', scopeId: x.id, amount: a })} /></td><td data-label="%"><Share share={x.share} /></td></tr>
          ))}</tbody>
        </table>
      )}
      <p className="bg-faint">Người thuộc nhiều phòng ban: chi phí tính vào trần của từng phòng. Đổi trần ghi vào Nhật ký.</p>
    </section>
  )
}
