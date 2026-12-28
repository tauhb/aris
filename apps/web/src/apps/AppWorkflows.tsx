// NC25b: tab Quy trình của trang App: các workflow Được gọi gắn vào trang, mỗi cái một mã ngắn trang dùng trong aris.runWorkflow('<mã>').
// Chỉ chủ bot của trang hoặc quản trị space gắn và bỏ gắn (bot không tự gắn); thành viên khác chỉ xem.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AppLinkKeyZ, type AppPage } from '@aris/contracts/apps'
import { copyText } from '../chat/text.ts'
import { useRpc } from '../lib/rpc.ts'
import { shownName } from './AppBridge.tsx'

const errText = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Không làm được. Thử lại sau.')
/** Gợi ý mã từ tên: bỏ dấu, chữ thường, gạch ngang, tối đa 40 ký tự. */
export const keyFromName = (name: string) => name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'd').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '')
export const callCode = (key: string) => `aris.runWorkflow('${key}', { … })`

function CopyCode({ text }: { text: string }) {
  const [ok, setOk] = useState<boolean | null>(null)
  return <button type="button" className="btn-text" onClick={() => { copyText(text).then(() => setOk(true), () => setOk(false)) }}>{ok === null ? 'Chép' : ok ? 'Đã chép' : 'Không chép được'}</button>
}

export function AppWorkflows({ page }: { page: AppPage }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['app-workflows', page.id], queryFn: () => rpc.apps.workflows.list({ pageId: page.id }) })
  const [pick, setPick] = useState('')
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const data = q.data
  const keyOk = AppLinkKeyZ.safeParse(key).success
  const taken = !!data?.items.some((l) => l.key === key)
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true); setErr(null)
    try { await fn(); await qc.invalidateQueries({ queryKey: ['app-workflows', page.id] }) } catch (e) { setErr(errText(e)) } finally { setBusy(false) }
  }
  const link = () => act(async () => { await rpc.apps.workflows.link({ pageId: page.id, workflowId: pick, key }); setPick(''); setKey('') })
  return (
    <section className="app-blk app-wfs" aria-label="Quy trình gọi từ trang">
      <h2>Quy trình gọi từ trang</h2>
      <p className="muted">Trang gọi bằng <code>aris.runWorkflow('mã', {'{…}'})</code>. Mỗi lần gọi, người xem thấy hộp xác nhận của Aris; quy trình chạy dưới tên người bật. Chỉ chạy khi xem trang trong Aris, không chạy ở link công khai.</p>
      {q.isPending && <p className="muted">Đang tải…</p>}
      {q.isError && <p className="form-error" role="alert">{errText(q.error)}</p>}
      {data && data.items.length === 0 && <p className="muted">Trang chưa gắn quy trình nào.</p>}
      {data && data.items.length > 0 && (
        <ul className="app-wf-list">
          {data.items.map((l) => (
            <li key={l.workflowId} className="app-wf-row">
              <div className="app-wf-t">
                <b>{shownName(l.name)}</b>
                <code>{callCode(l.key)}</code>
                <small>{l.callable ? `Chạy dưới tên ${shownName(l.runAsName ?? '')}${l.output ? ' · trang đọc được kết quả' : ''}` : l.runAsName === null ? 'Không gọi được: người bật không còn trong space' : 'Không gọi được: quy trình đang tắt hoặc không còn là Được gọi'}</small>
              </div>
              {!l.callable && <span className="app-pill off">Không gọi được</span>}
              <CopyCode text={callCode(l.key)} />
              {data.canLink && <button type="button" className="cmp-btn" disabled={busy} aria-label={`Bỏ gắn ${shownName(l.name)}`} onClick={() => { void act(() => rpc.apps.workflows.unlink({ pageId: page.id, workflowId: l.workflowId })) }}>Bỏ gắn</button>}
            </li>
          ))}
        </ul>
      )}
      {data?.canLink && (
        <form className="app-wf-add" onSubmit={(e) => { e.preventDefault(); if (pick && keyOk && !taken) void link() }}>
          <label>Quy trình
            <select className="app-sel" value={pick} disabled={busy || data.candidates.length === 0} onChange={(e) => { const id = e.target.value; setPick(id); const w = data.candidates.find((x) => x.id === id); if (w && !key) setKey(keyFromName(w.name)) }}>
              <option value="">{data.candidates.length ? 'Chọn quy trình Được gọi…' : 'Không còn quy trình Được gọi nào để gắn'}</option>
              {data.candidates.map((w) => <option key={w.id} value={w.id}>{shownName(w.name)}</option>)}
            </select>
          </label>
          <label>Mã
            <input className="app-q" value={key} maxLength={40} disabled={busy} placeholder="vd: gui-bao-gia" aria-invalid={key !== '' && (!keyOk || taken)} onChange={(e) => setKey(e.target.value.trim())} />
          </label>
          <button type="submit" className="btn-primary" disabled={busy || !pick || !keyOk || taken}>Gắn</button>
          {key !== '' && !keyOk && <small className="form-error">Mã chỉ gồm chữ thường không dấu, số và gạch ngang, tối đa 40 ký tự.</small>}
          {taken && <small className="form-error">Mã này đã dùng cho quy trình khác của trang.</small>}
        </form>
      )}
      {data && !data.canLink && <p className="muted small">Chỉ chủ bot của trang hoặc quản trị space gắn được quy trình.</p>}
      {err && <p className="form-error" role="alert">{err}</p>}
    </section>
  )
}
