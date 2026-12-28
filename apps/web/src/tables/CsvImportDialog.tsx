import { useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { TABLE_LIMITS, type TableDetail } from '@aris/contracts/tables'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { useRpc } from '../lib/rpc.ts'

type Kind = 'text' | 'number' | 'date' | 'select'
type Choice = Kind | 'skip'
type Preview = { header: string[]; sample: string[][]; rowCount: number; delimiter: string; encoding: string; guesses: Array<{ name: string; type: Kind; withTime?: boolean }> }
type ImportErr = { line: number; column: string; message: string }
type Target = { kind: 'new'; spaceId: string } | { kind: 'existing'; table: TableDetail }

const num = new Intl.NumberFormat('vi-VN')
const KINDS: Array<[Kind, string]> = [['text', 'Chữ'], ['number', 'Số'], ['date', 'Ngày'], ['select', 'Chọn']]
const ERR_CAP = 20
const MB = TABLE_LIMITS.csvBytes
const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)
const delimName = (d: string) => (d === '\t' ? 'Tab' : `"${d}"`)

/** Đọc tệp thành base64 (readAsDataURL tránh nối chuỗi byte lớn gây tràn ngăn xếp). */
function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onerror = () => reject(new Error('Không đọc được tệp.'))
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''))
    r.readAsDataURL(file)
  })
}

/**
 * Hộp nhập CSV (NC18, bản vẽ 6): chọn tệp, xem trước 20 dòng, chọn kiểu từng cột
 * (bảng mới) hoặc cột đích (bảng có sẵn), rồi nhập.
 */
export function CsvImportDialog({ target, onDone, onClose }: { target: Target; onDone(tableId: string): void; onClose(): void }) {
  const rpc = useRpc()
  const boxRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<{ name: string; b64: string } | null>(null)
  const [pv, setPv] = useState<Preview | null>(null)
  const [name, setName] = useState('')
  const [choices, setChoices] = useState<Choice[]>([])
  const [dest, setDest] = useState<string[]>([])
  const [reading, setReading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [errors, setErrors] = useState<ImportErr[] | null>(null)
  const existing = target.kind === 'existing' ? target.table : null
  const cols = (existing?.columns ?? []).filter((c) => !c.archived && c.type !== 'file')

  const run = useMutation({
    mutationFn: async () => {
      const mapping = pv!.header.map((_, i) => {
        if (existing) return dest[i] ? { source: i, columnId: dest[i] } : { source: i, skip: true }
        const c = choices[i]
        return c === 'skip' ? { source: i, skip: true } : { source: i, type: c, ...(c === 'date' && pv!.guesses[i]?.withTime ? { withTime: true } : {}) }
      })
      return rpc.tables.csv.import({
        fileBase64: file!.b64, fileName: file!.name, mapping,
        target: existing ? { kind: 'existing', tableId: existing.id } : { kind: 'new', spaceId: (target as { spaceId: string }).spaceId, name: name.trim() },
      })
    },
    onSuccess: (r) => { if (r.ok) onDone(r.tableId); else setErrors(r.errors) },
  })
  const busy = reading || run.isPending
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy })

  async function pick(f: File | undefined) {
    if (!f) return
    setError(null); setErrors(null)
    if (f.size > MB) { setError('Tệp lớn quá, tối đa 5 MB.'); return }
    setReading(true)
    try {
      const b64 = await toBase64(f)
      const p = await rpc.tables.csv.preview({ fileBase64: b64 }) as Preview
      run.reset(); setFile({ name: f.name, b64 }); setPv(p)
      setName(f.name.replace(/\.[^./\\]+$/, '').slice(0, TABLE_LIMITS.tableName))
      setChoices(p.header.map((_, i) => p.guesses[i]?.type ?? 'text'))
      const used = new Set<string>()
      setDest(p.header.map((h) => {
        const id = cols.find((c) => !used.has(c.id) && c.name.trim().toLocaleLowerCase('vi') === h.trim().toLocaleLowerCase('vi'))?.id ?? ''
        if (id) used.add(id)
        return id
      }))
    } catch (e) { setError(errText(e, 'Không đọc được tệp CSV. Kiểm tra lại tệp.')) } finally { setReading(false) }
  }

  const set = <T,>(arr: T[], i: number, v: T) => arr.map((x, j) => (j === i ? v : x))
  const kept = existing ? dest.some(Boolean) : choices.some((c) => c !== 'skip')
  const ready = !!pv && kept && (existing || name.trim().length > 0)
  const label = (g: Kind | undefined, k: Kind) => `${KINDS.find(([v]) => v === k)![1]}${g === k && k !== 'text' ? ' (đoán)' : ''}`
  const guess = (i: number) => pv?.guesses[i]?.type

  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} className="ng sp-dialog tb-dlg tb-csv" role="dialog" aria-modal="true" aria-labelledby="tb-csv-title">
        <div className="tb-csv-head">
          <h2 id="tb-csv-title">{existing ? `Nhập CSV vào ${existing.name}` : 'Tạo bảng từ CSV'}</h2>
          <button type="button" className="icon-btn" aria-label="Đóng" onClick={requestClose}>✕</button>
        </div>
        <input ref={fileRef} type="file" accept=".csv,text/csv" aria-label="Chọn tệp CSV" hidden={!!pv} disabled={reading} onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = '' }} />
        {reading && <p className="sp-body">Đang đọc tệp…</p>}
        {pv && file && (
          <>
            {!existing && <div className="field"><label htmlFor="tb-csv-name">Tên bảng</label><input id="tb-csv-name" value={name} maxLength={TABLE_LIMITS.tableName} onChange={(e) => setName(e.target.value)} /></div>}
            <p className="tb-csv-info">{`${file.name} · ${num.format(pv.rowCount)} dòng · phân cách ${delimName(pv.delimiter)} · ${pv.encoding}`}</p>
            {existing ? (
              <div className="tb-csv-map">
                {pv.header.map((h, i) => (
                  <div key={i} className="tb-csv-maprow">
                    <span>{h}</span><span aria-hidden="true">→</span>
                    <select aria-label={`Cột đích của ${h}`} value={dest[i]} onChange={(e) => setDest(set(dest, i, e.target.value))}>
                      <option value="">Bỏ qua</option>
                      {cols.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </div>
                ))}
              </div>
            ) : (
              <div className="tb-csv-scroll">
                <table className="tb-csv-tbl">
                  <thead>
                    <tr>{pv.header.map((h, i) => (
                      <th key={i} className={choices[i] === 'skip' ? 'skip' : undefined}>
                        <b>{h}</b>
                        <select aria-label={`Kiểu của ${h}`} value={choices[i]} onChange={(e) => setChoices(set(choices, i, e.target.value as Choice))}>
                          {KINDS.map(([k]) => <option key={k} value={k}>{label(guess(i), k)}</option>)}
                          <option value="skip">Bỏ qua</option>
                        </select>
                      </th>
                    ))}</tr>
                  </thead>
                  <tbody>{pv.sample.slice(0, 20).map((r, ri) => <tr key={ri}>{pv.header.map((_, ci) => <td key={ci} className={choices[ci] === 'skip' ? 'skip' : undefined}>{r[ci] ?? ''}</td>)}</tr>)}</tbody>
                </table>
              </div>
            )}
            <p className="tb-csv-note">{`Số điện thoại để là Chữ để giữ số 0 đầu. Nhập không kích hoạt routine "khi có dòng mới". Tối đa 5 MB, ${num.format(TABLE_LIMITS.rows)} dòng.`}</p>
          </>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
        {run.error && <p className="form-error" role="alert">{errText(run.error, 'Không nhập được tệp. Thử lại sau.')}</p>}
        {errors && (
          <div className="tb-csv-err" role="alert">
            <b>{`Chưa nhập dòng nào: ${errors.length >= ERR_CAP ? 'ít nhất ' : ''}${num.format(new Set(errors.map((e) => e.line)).size)} dòng lỗi`}</b>
            <ul>{errors.slice(0, 20).map((e, i) => <li key={i}>{`Dòng ${num.format(e.line)}, "${e.column}": ${e.message}`}</li>)}</ul>
            <p>Đổi cột sang Chữ hoặc sửa tệp rồi nhập lại.</p>
          </div>
        )}
        <div className="ng-foot">
          {pv && <button type="button" className="btn-text" disabled={busy} onClick={() => { setPv(null); setFile(null); setErrors(null); setError(null); run.reset(); fileRef.current?.click() }}>Chọn tệp khác</button>}
          <button type="button" className="btn-primary" disabled={!ready || busy} onClick={() => { setErrors(null); run.mutate() }}>
            {pv ? `${existing ? 'Nhập' : 'Tạo bảng'} ${num.format(pv.rowCount)} dòng` : existing ? 'Nhập' : 'Tạo bảng'}
          </button>
        </div>
      </div>
    </div>
  )
}
