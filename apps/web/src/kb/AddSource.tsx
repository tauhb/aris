import { useId, useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { useKbRefresh } from './useKbRefresh.ts'
import { errText, fmtSize } from './types.ts'
import { SyncForm } from './SyncForm.tsx'
import { KB_MAX_BYTES, uploadKbFile } from './upload.ts'

type Tab = 'file' | 'url' | 'note' | 'sync'
type Up = { key: string; name: string; size: number; state: 'wait' | 'up' | 'done' | 'err'; msg?: string }
const ACCEPT = '.pdf,.docx,.xlsx,.pptx,.csv,.txt,.md'

/** Câu lỗi của một tệp: luôn có tên tệp ở đầu để biết tệp nào hỏng. */
const lineErr = (name: string, e: unknown) => { const m = errText(e); return m.startsWith(name) ? m : `${name}: ${m}` }

/**
 * Tab "Tải tệp": vùng kéo thả (label bọc ô chọn nhiều tệp), danh sách tệp đang tải. Tệp quá 10 MB báo ngay trên trình duyệt,
 * không gửi; tệp còn lại tải lần lượt, xong mỗi tệp thì tải lại bảng nguồn và danh sách bộ.
 */
function UploadTab({ collectionId }: { collectionId: string }) {
  const refresh = useKbRefresh(collectionId)
  const [ups, setUps] = useState<Up[]>([])
  const [over, setOver] = useState(false)
  const seq = useRef(0)
  const chain = useRef(Promise.resolve())
  const patch = (key: string, p: Partial<Up>) => setUps((l) => l.map((u) => (u.key === key ? { ...u, ...p } : u)))
  const add = (files: File[]) => {
    const rows = files.map((f) => ({ f, up: { key: `u${++seq.current}`, name: f.name, size: f.size, ...(f.size > KB_MAX_BYTES ? { state: 'err' as const, msg: `${f.name} vượt 10 MB` } : { state: 'wait' as const }) } }))
    setUps((l) => [...rows.map((r) => r.up), ...l])
    for (const { f, up } of rows) {
      if (up.state === 'err') continue
      chain.current = chain.current.then(async () => {
        patch(up.key, { state: 'up' })
        try { await uploadKbFile(collectionId, f); patch(up.key, { state: 'done' }); void refresh() } catch (e) { patch(up.key, { state: 'err', msg: lineErr(f.name, e) }) }
      })
    }
  }
  return (
    <div className="kb-up">
      <label className={over ? 'kb-drop over' : 'kb-drop'}
        onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); add([...e.dataTransfer.files]) }}>
        <Icon name="upload" />
        <span className="kb-drop-t">Kéo thả tệp vào đây hoặc chọn tệp</span>
        <input type="file" multiple accept={ACCEPT} className="visually-hidden" onChange={(e) => { const l = [...(e.target.files ?? [])]; e.target.value = ''; if (l.length) add(l) }} />
      </label>
      <small className="kb-drop-h">PDF, DOCX, XLSX, PPTX, CSV, TXT, MD · tối đa 10 MB mỗi tệp · PDF chỉ có ảnh chưa đọc được</small>
      {ups.length > 0 && (
        <ul className="kb-ups" aria-label="Tệp đang tải">
          {ups.map((u) => u.state === 'err'
            ? <li key={u.key} className="kb-up-row err"><span role="alert">{u.msg}</span></li>
            : (
              <li key={u.key} className="kb-up-row">
                <span className="kb-up-n">{u.name}</span>
                {u.state === 'done' ? <span className="kb-up-s">Đã tải lên, đang xử lý</span> : <>
                  <span className="kb-up-s num">{u.state === 'wait' ? 'Đang chờ' : fmtSize(u.size)}</span>
                  <progress className="kb-prog" aria-label={`Đang tải ${u.name}`} />
                </>}
              </li>
            ))}
        </ul>
      )}
    </div>
  )
}

/** Tab "Trang web": dán đường dẫn, "Lấy trang" thêm nguồn URL, việc nền lấy và đọc trang. */
function UrlTab({ collectionId }: { collectionId: string }) {
  const rpc = useRpc()
  const refresh = useKbRefresh(collectionId)
  const id = useId()
  const [url, setUrl] = useState('')
  const go = useMutation({ mutationFn: (u: string) => rpc.kb.addUrl({ collectionId, url: u }), onSuccess: () => { setUrl(''); void refresh() } })
  const ready = !!url.trim() && !go.isPending
  return (
    <form className="kb-add-f" onSubmit={(e) => { e.preventDefault(); if (ready) go.mutate(url.trim()) }}>
      <div className="field"><label htmlFor={id}>Đường dẫn trang web</label><input id={id} type="url" inputMode="url" placeholder="https://" value={url} maxLength={2000} onChange={(e) => { setUrl(e.target.value); if (go.isSuccess) go.reset() }} /></div>
      {go.error && <p className="form-error" role="alert">{errText(go.error)}</p>}
      {go.isSuccess && <p className="kb-msg" role="status">Đã thêm, đang lấy trang.</p>}
      <div className="kb-add-acts"><button type="submit" className="btn-primary" disabled={!ready}>Lấy trang</button></div>
    </form>
  )
}

/** Tab "Soạn tay": tiêu đề và nội dung Markdown, "Lưu" thêm mục soạn tay. */
function NoteTab({ collectionId }: { collectionId: string }) {
  const rpc = useRpc()
  const refresh = useKbRefresh(collectionId)
  const id = useId()
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const go = useMutation({ mutationFn: () => rpc.kb.addNote({ collectionId, title: title.trim(), body }), onSuccess: () => { setTitle(''); setBody(''); void refresh() } })
  const ready = !!title.trim() && !!body.trim() && !go.isPending
  return (
    <form className="kb-add-f" onSubmit={(e) => { e.preventDefault(); if (ready) go.mutate() }}>
      <div className="field"><label htmlFor={`${id}t`}>Tiêu đề</label><input id={`${id}t`} value={title} maxLength={200} onChange={(e) => { setTitle(e.target.value); if (go.isSuccess) go.reset() }} /></div>
      <div className="field"><label htmlFor={`${id}b`}>Nội dung (Markdown)</label><textarea id={`${id}b`} className="kb-md" value={body} maxLength={200_000} onChange={(e) => setBody(e.target.value)} /></div>
      {go.error && <p className="form-error" role="alert">{errText(go.error)}</p>}
      {go.isSuccess && <p className="kb-msg" role="status">Đã lưu, đang xử lý.</p>}
      <div className="kb-add-acts"><button type="submit" className="btn-primary" disabled={!ready}>Lưu</button></div>
    </form>
  )
}

/** Khung "Thêm nguồn" (bản vẽ "2. Chi tiết bộ + Thêm nguồn"): bốn tab Tải tệp, Trang web, Soạn tay, Đồng bộ. */
export function AddSource({ collectionId, forGuests, onClose }: { collectionId: string; forGuests: boolean; onClose(): void }) {
  const [tab, setTab] = useState<Tab>('file')
  const base = useId()
  const item = (k: Tab, text: string) => (
    <button type="button" role="tab" id={`${base}-${k}`} aria-controls={`${base}-p-${k}`} aria-selected={tab === k} onClick={() => setTab(k)}>{text}</button>
  )
  return (
    <section className="kb-add" aria-labelledby={`${base}-h`}>
      <div className="kb-add-h"><h2 id={`${base}-h`}>Thêm nguồn</h2><button type="button" className="icon-btn" aria-label="Đóng khung thêm nguồn" onClick={onClose}><Icon name="x" /></button></div>
      <div className="sc-tabs" role="tablist" aria-label="Kiểu nguồn">{item('file', 'Tải tệp')}{item('url', 'Trang web')}{item('note', 'Soạn tay')}{item('sync', 'Đồng bộ')}</div>
      {/* Giữ cả bốn tab trong cây (ẩn tab không chọn) để danh sách tệp đang tải và chữ đang gõ không mất khi đổi tab. */}
      <div role="tabpanel" id={`${base}-p-file`} aria-labelledby={`${base}-file`} hidden={tab !== 'file'}><UploadTab collectionId={collectionId} /></div>
      <div role="tabpanel" id={`${base}-p-url`} aria-labelledby={`${base}-url`} hidden={tab !== 'url'}><UrlTab collectionId={collectionId} /></div>
      <div role="tabpanel" id={`${base}-p-note`} aria-labelledby={`${base}-note`} hidden={tab !== 'note'}><NoteTab collectionId={collectionId} /></div>
      {/* Tạo xong vẫn mở khung: form tự hiện "Đã tạo" và dòng đồng bộ mới hiện ở bảng bên dưới. */}
      <div role="tabpanel" id={`${base}-p-sync`} aria-labelledby={`${base}-sync`} hidden={tab !== 'sync'}><SyncForm collectionId={collectionId} forGuests={forGuests} onDone={() => {}} /></div>
    </section>
  )
}
