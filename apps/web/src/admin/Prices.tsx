import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { parseDecimal } from '../lib/money.ts'
import { useSearch } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { VOICE_KIND_LABEL } from '../settings/voice/VoiceLogo.tsx'

type Row = { model: string; credentialId: string | null; credentialLabel: string | null; input: number | null; output: number | null; cacheRead: number | null; cacheWrite: number | null; source: 'company' | 'builtin' | 'none'; calls90d: number }
type Save = Pick<Row, 'model' | 'credentialId' | 'input' | 'output' | 'cacheRead' | 'cacheWrite'>
/** Ô trống là chưa có (null); chữ sai hay số âm là NaN. Giá luôn là USD. */
const n = (s: string) => parseDecimal(s, { allowZero: true })
const bad = (v: number | null) => v !== null && !(Number.isFinite(v) && v >= 0)
const s = (v: number | null) => (v == null ? '' : String(v).replace('.', ','))
const SRC = (asOf: string) => ({ company: { t: 'công ty sửa', c: 'accent' }, builtin: { t: `có sẵn ${asOf.slice(8, 10)}/${asOf.slice(5, 7)}`, c: 'neutral' }, none: { t: 'chưa có giá', c: 'warning' } })

function PriceRow({ r, asOf, onSave, onReset }: { r: Row; asOf: string; onSave(v: Save): void; onReset(): void }) {
  const [v, setV] = useState({ input: s(r.input), output: s(r.output), cacheRead: s(r.cacheRead), cacheWrite: s(r.cacheWrite) })
  const dirty = v.input !== s(r.input) || v.output !== s(r.output) || v.cacheRead !== s(r.cacheRead) || v.cacheWrite !== s(r.cacheWrite)
  // Ô không đụng tới giữ nguyên số đã lưu (không đọc lại từ chữ), vì set xoá trường bị bỏ.
  const pick = (k: keyof typeof v) => (v[k] === s(r[k]) ? r[k] : n(v[k]))
  const parsed = { input: pick('input'), output: pick('output'), cacheRead: pick('cacheRead'), cacheWrite: pick('cacheWrite') }
  const invalid = Object.values(parsed).some(bad) || parsed.input == null || parsed.output == null
  const src = SRC(asOf)[r.source]
  const field = (k: keyof typeof v, label: string) => <td data-label={label}><input className="pr-in num" aria-label={`${label} ${r.model}`} value={v[k]} placeholder="—" onChange={(e) => setV({ ...v, [k]: e.target.value })} /></td>
  return (
    <tr className={r.source === 'none' ? 'pr-missing' : ''}>
      <td data-label="Model"><b>{r.model}</b><div className="bg-faint">{`dùng 90 ngày qua · ${r.calls90d} lời gọi`}</div></td>
      <td className="bg-faint" data-label="Khoá">{r.credentialLabel ?? 'Mọi khoá'}</td>
      {field('input', 'Giá vào')}{field('output', 'Giá ra')}{field('cacheRead', 'Giá đọc cache')}{field('cacheWrite', 'Giá ghi cache')}
      <td data-label="Nguồn giá"><span className={`pill ${src.c}`}>{src.t}</span></td>
      <td>
        {(dirty || r.source === 'none') && <button type="button" className="text-act" disabled={invalid} onClick={() => onSave({ model: r.model, credentialId: r.credentialId, ...parsed })}>Lưu</button>}
        {r.source === 'company' && !dirty && <button type="button" className="text-act" onClick={onReset}>Về giá có sẵn</button>}
      </td>
    </tr>
  )
}

type VoiceRow = { kind: string; perThousandChars: number | null; perMinute: number | null; source: 'company' | 'builtin' | 'none' }
type VoiceSave = { model: string; credentialId: null; perThousandChars: number | null; perMinute: number | null }
const VOICE_SRC = { company: { t: 'công ty sửa', c: 'accent' }, builtin: { t: 'có sẵn', c: 'neutral' }, none: { t: 'chưa có giá', c: 'warning' } }

/** Một dòng giá giọng (mọi khoá của loại đó): USD / 1.000 ký tự (đọc, tạo giọng) và USD / phút (nhận giọng). Cần ít nhất một ô. */
function VoicePriceRow({ v: r, onSave, onReset }: { v: VoiceRow; onSave(v: VoiceSave): void; onReset(): void }) {
  const [v, setV] = useState({ perThousandChars: s(r.perThousandChars), perMinute: s(r.perMinute) })
  const dirty = v.perThousandChars !== s(r.perThousandChars) || v.perMinute !== s(r.perMinute)
  const pick = (k: keyof typeof v) => (v[k] === s(r[k]) ? r[k] : n(v[k]))
  const parsed = { perThousandChars: pick('perThousandChars'), perMinute: pick('perMinute') }
  const invalid = Object.values(parsed).some(bad) || (parsed.perThousandChars == null && parsed.perMinute == null)
  const name = (VOICE_KIND_LABEL as Record<string, string>)[r.kind] ?? r.kind
  const src = VOICE_SRC[r.source]
  const field = (k: keyof typeof v, label: string) => <td data-label={label}><input className="pr-in num" aria-label={`${label} ${name}`} value={v[k]} placeholder="—" onChange={(e) => setV({ ...v, [k]: e.target.value })} /></td>
  return (
    <tr className={r.source === 'none' ? 'pr-missing' : ''}>
      <td data-label="Nhà cung cấp giọng"><b>{name}</b></td>
      {field('perThousandChars', 'USD / 1.000 ký tự')}{field('perMinute', 'USD / phút')}
      <td data-label="Nguồn giá"><span className={`pill ${src.c}`}>{src.t}</span></td>
      <td>
        {dirty && <button type="button" className="text-act" disabled={invalid} onClick={() => onSave({ model: r.kind, credentialId: null, ...parsed })}>Lưu</button>}
        {r.source === 'company' && !dirty && <button type="button" className="text-act" onClick={onReset}>Về giá có sẵn</button>}
      </td>
    </tr>
  )
}

/**
 * Quản trị → Bảng giá (NC15b): giá USD cho 1 triệu token; chưa có giá lên đầu; sửa tại dòng, về giá có sẵn, thêm model, tab giọng nói.
 * `?missing=1` lọc sẵn mục chưa có giá, `&tab=voice` mở tab giọng nói (link của thông báo "chưa có giá").
 */
export function Prices() {
  const rpc = useRpc()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['admin-prices'], queryFn: () => rpc.admin.prices.list({}) })
  const done = () => { void qc.invalidateQueries({ queryKey: ['admin-prices'] }); void qc.invalidateQueries({ queryKey: ['admin-budget'] }) }
  const save = useMutation({ mutationFn: (i: Parameters<typeof rpc.admin.prices.set>[0]) => rpc.admin.prices.set(i), onSuccess: done })
  const reset = useMutation({ mutationFn: (i: Parameters<typeof rpc.admin.prices.reset>[0]) => rpc.admin.prices.reset(i), onSuccess: done })
  const search = useSearch()
  const [missingOnly, setMissingOnly] = useState(() => new URLSearchParams(search).get('missing') === '1')
  const [find, setFind] = useState('')
  const [adding, setAdding] = useState(false)
  const [nw, setNw] = useState({ model: '', input: '', output: '', cacheRead: '', cacheWrite: '' })
  const [voice, setVoice] = useState(() => new URLSearchParams(search).get('tab') === 'voice')
  // Mở link thông báo khi đang ở sẵn Bảng giá: đổi query thì áp lại bộ lọc và tab.
  useEffect(() => { const q = new URLSearchParams(search); setMissingOnly(q.get('missing') === '1'); setVoice(q.get('tab') === 'voice') }, [search])
  const d = q.data
  if (!d) return <section className="pr-view" aria-busy="true">{q.isPending && <p className="adm-empty">Đang tải…</p>}{q.isError && <p className="form-error" role="alert">{(q.error as Error).message}</p>}</section>
  const missing = d.rows.filter((r) => r.source === 'none').length
  const ordered = [...d.rows].sort((a, b) => Number(b.source === 'none') - Number(a.source === 'none'))
  const rows = ordered.filter((r) => (!missingOnly || r.source === 'none') && r.model.toLowerCase().includes(find.trim().toLowerCase()))
  const err = save.error ?? reset.error
  const nwVals = [n(nw.input), n(nw.output), n(nw.cacheRead), n(nw.cacheWrite)]
  return (
    <section className="pr-view">
      <div className="adm-head">
        <div><h1 className="adm-h">Bảng giá</h1><p className="adm-sub">Giá USD cho mỗi 1 triệu token, theo giá gốc của hãng. Aris có sẵn giá ngày {d.asOf.split('-').reverse().join('/')}; anh sửa được để khớp giá chiết khấu riêng. Sửa giá chỉ áp cho lời gọi từ lúc sửa.</p></div>
        <button type="button" className="btn-primary" onClick={() => setAdding(true)}>Thêm model</button>
      </div>
      {err && <p className="form-error" role="alert">{(err as Error).message}</p>}
      <div className="bg-tools">
        <div className="seg" role="tablist" aria-label="Loại giá"><button type="button" role="tab" aria-selected={!voice} onClick={() => setVoice(false)}>Model</button><button type="button" role="tab" aria-selected={voice} onClick={() => setVoice(true)}>Giọng nói</button></div>
        <label className="bg-check"><input type="checkbox" checked={missingOnly} onChange={(e) => setMissingOnly(e.target.checked)} />Chỉ chưa có giá <span className="pill warning">{missing}</span></label>
        <label className="bg-line"><span className="bg-faint">Tìm</span><input type="search" className="bg-in" placeholder="Tên model" value={find} onChange={(e) => setFind(e.target.value)} /></label>
      </div>
      {!voice && (
        <table className="bg-table" aria-label="Giá model">
          <thead><tr><th>Model</th><th>Khoá</th><th>Vào</th><th>Ra</th><th>Đọc cache</th><th>Ghi cache</th><th>Nguồn giá</th><th /></tr></thead>
          <tbody>{rows.length === 0 && <tr><td colSpan={8} className="bg-none">{d.rows.length ? 'Không có model nào khớp bộ lọc.' : 'Chưa có model nào. Bấm Thêm model để khai giá.'}</td></tr>}{rows.map((r) => <PriceRow key={`${r.model}|${r.credentialId ?? ''}|${r.input}|${r.output}|${r.cacheRead}|${r.cacheWrite}|${r.source}`} r={r} asOf={d.asOf} onSave={(v) => save.mutate(v)} onReset={() => reset.mutate({ model: r.model, credentialId: r.credentialId })} />)}</tbody>
        </table>
      )}
      {voice && <p className="bg-faint">Giá áp cho mọi khoá của nhà cung cấp đó. Nhà cung cấp chưa có giá vẫn dùng được nhưng không được tính tiền, không tính vào trần; máy chủ tự host không tốn tiền thì nhập 0.</p>}
      {voice && (
        <table className="bg-table" aria-label="Giá giọng nói">
          <thead><tr><th>Nhà cung cấp giọng</th><th>USD / 1.000 ký tự</th><th>USD / phút</th><th>Nguồn giá</th><th /></tr></thead>
          <tbody>{d.voice.map((v) => <VoicePriceRow key={`${v.kind}|${v.perThousandChars}|${v.perMinute}|${v.source}`} v={v} onSave={(x) => save.mutate(x)} onReset={() => reset.mutate({ model: v.kind, credentialId: null })} />)}</tbody>
        </table>
      )}
      {adding && (
        <section className="pr-add" aria-label="Thêm model">
          <b>Thêm model</b>
          <div className="pr-add-row">
            <label><span className="bg-faint">Tên model</span><input className="bg-in" value={nw.model} onChange={(e) => setNw({ ...nw, model: e.target.value })} /></label>
            {(['input', 'output', 'cacheRead', 'cacheWrite'] as const).map((k) => <label key={k}><span className="bg-faint">{{ input: 'Vào', output: 'Ra', cacheRead: 'Đọc cache', cacheWrite: 'Ghi cache' }[k]}</span><input className="pr-in num" placeholder={k.startsWith('cache') ? '= vào' : ''} value={nw[k]} onChange={(e) => setNw({ ...nw, [k]: e.target.value })} /></label>)}
            <button type="button" className="btn-primary sm" disabled={!nw.model.trim() || n(nw.input) == null || n(nw.output) == null || nwVals.some(bad)}
              onClick={() => { save.mutate({ model: nw.model.trim(), credentialId: null, input: n(nw.input), output: n(nw.output), cacheRead: n(nw.cacheRead), cacheWrite: n(nw.cacheWrite) }); setAdding(false); setNw({ model: '', input: '', output: '', cacheRead: '', cacheWrite: '' }) }}>Lưu giá</button>
          </div>
          <span className="bg-faint">Model tự host không tốn tiền thì nhập 0: lời gọi được tính là có giá (0 đ) và hết nhắc thêm giá.</span>
        </section>
      )}
    </section>
  )
}
