import { useId, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { connectStartUrl, openConnectWindow, POPUP_BLOCKED, useConnectedListener } from '../lib/connect.ts'
import { useRpc, type Rpc } from '../lib/rpc.ts'
import { useKbRefresh } from './SourceTable.tsx'
import { errText, SYNC_EVERY, WEEKDAYS } from './types.ts'

type Kind = 'drive' | 'github' | 'website'
type Draft = Parameters<Rpc['kb']['syncs']['probe']>[0]
type Schedule = Parameters<Rpc['kb']['syncs']['create']>[0]['schedule']
type Every = Schedule['every']

const KINDS: Array<{ k: Kind; name: string; hint: string }> = [
  { k: 'drive', name: 'Google Drive', hint: 'Thư mục hoặc một tệp' },
  { k: 'github', name: 'GitHub', hint: 'Repo công khai hoặc riêng' },
  { k: 'website', name: 'Trang web', hint: 'Sitemap hoặc các trang dưới một đường dẫn' },
]
const EXTS: Array<{ v: string[]; label: string; on: boolean }> = [
  { v: ['md', 'mdx'], label: '.md, .mdx', on: true }, { v: ['txt'], label: '.txt', on: true }, { v: ['pdf'], label: '.pdf', on: true },
  { v: ['docx'], label: '.docx', on: true }, { v: ['xlsx', 'csv'], label: '.xlsx, .csv', on: false }, { v: ['pptx'], label: '.pptx', on: false },
]
const EVERY = SYNC_EVERY
const TREE = /\/tree\/([^/]+)\/(.*)$/

/** Form "Đồng bộ" (Drive, GitHub, trang web): điền, "Kiểm" qua rồi mới "Tạo và đồng bộ"; đổi trường nào thì phải Kiểm lại. */
export function SyncForm({ collectionId, forGuests, onDone }: { collectionId: string; forGuests: boolean; onDone(): void }) {
  const rpc = useRpc()
  const refresh = useKbRefresh(collectionId)
  const id = useId()
  const [kind, setKind] = useState<Kind>('drive')
  const [link, setLink] = useState('')
  const [recursive, setRecursive] = useState(true)
  const [branch, setBranch] = useState('')
  const [path, setPath] = useState('')
  const [exts, setExts] = useState<boolean[]>(() => EXTS.map((e) => e.on))
  const [token, setToken] = useState('')
  const [mode, setMode] = useState<'prefix' | 'sitemap'>('prefix')
  const [maxPages, setMaxPages] = useState('100')
  const [every, setEvery] = useState<Every>('day')
  const [at, setAt] = useState('07:00')
  const [weekday, setWeekday] = useState(1)
  const [probed, setProbed] = useState<{ sig: string; res: Awaited<ReturnType<Rpc['kb']['syncs']['probe']>> } | null>(null)
  const [done, setDone] = useState(false)
  const [popupErr, setPopupErr] = useState(false)

  const drive = useQuery({ queryKey: ['kb-drive-status'], queryFn: () => rpc.kb.syncs.driveStatus({}), enabled: kind === 'drive' })
  useConnectedListener(() => { void drive.refetch() })

  const pages = Math.min(500, Math.max(1, Math.floor(Number(maxPages)) || 100))
  const config: Draft['config'] = kind === 'drive' ? { recursive }
    : kind === 'github' ? { ...(branch.trim() ? { branch: branch.trim() } : {}), ...(path.trim() ? { path: path.trim() } : {}), exts: EXTS.flatMap((e, i) => (exts[i] ? e.v : [])) }
      : { mode, maxPages: pages }
  const schedule: Schedule = every === 'hour' || every === '6h' ? { every } : every === 'day' ? { every, at } : { every, at, weekday }
  const draft: Draft = { collectionId, kind, link: link.trim(), config, ...(kind === 'github' && token ? { token } : {}) }
  const sig = JSON.stringify([draft, schedule])
  const check = probed && probed.sig === sig ? probed.res : null

  const probe = useMutation({
    mutationFn: async () => { const s = sig; const res = await rpc.kb.syncs.probe(draft); return { sig: s, res } },
    onSuccess: (r) => setProbed(r),
  })
  const create = useMutation({
    mutationFn: () => rpc.kb.syncs.create({ ...draft, schedule }),
    onSuccess: () => { setDone(true); setLink(''); setToken(''); setProbed(null); onDone(); void refresh() },
  })
  const touch = <T,>(set: (v: T) => void) => (v: T) => { set(v); setDone(false); create.reset(); probe.reset() }

  const onLink = (v: string) => {
    touch(setLink)(v)
    if (kind !== 'github') return
    const m = TREE.exec(v)
    if (m) { setBranch(m[1]); setPath(m[2].replace(/\/+$/, '')) }
  }
  const connect = () => {
    const cid = drive.data?.connectorId
    if (!cid) return
    setPopupErr(!openConnectWindow(connectStartUrl(cid)))
  }

  const conn = drive.data?.connection
  const driveBlocked = kind === 'drive' && (!drive.data || !drive.data.googleReady || !conn || conn.status !== 'ok')
  const ready = !!link.trim() && !driveBlocked && !probe.isPending
  const unit = kind === 'website' ? 'trang' : 'tệp'

  return (
    <form className="kb-add-f kb-sy" onSubmit={(e) => e.preventDefault()}>
      <p className="kb-sy-lead">Kho tự kéo tài liệu về theo lịch, cập nhật khi nguồn đổi và bỏ tệp đã xoá ở nguồn. Khác “Trang web” (lấy một lần).</p>

      <fieldset className="kb-sy-set">
        <legend>Lấy từ</legend>
        <div className="kb-sy-kinds">
          {KINDS.map((o) => (
            <label key={o.k} className="kb-sy-opt" data-on={kind === o.k}>
              <input type="radio" name={`${id}k`} checked={kind === o.k} onChange={() => { setKind(o.k); setLink(''); setToken(''); setProbed(null); setDone(false); probe.reset() }} />
              <span><b>{o.name}</b><small>{o.hint}</small></span>
            </label>
          ))}
        </div>
      </fieldset>

      {kind === 'drive' && (drive.isPending ? <p className="kb-msg">Đang kiểm tra kết nối.</p>
        : drive.error ? <p className="form-error" role="alert">{errText(drive.error)}</p>
          : !drive.data?.googleReady ? <p className="kb-sy-warn" role="status">Nhờ quản trị thêm ứng dụng Google ở /admin → Kết nối trước.</p>
            : !conn || conn.status !== 'ok' ? (
              <div className="kb-sy-conn">
                <p className="kb-msg">{conn ? 'Kết nối Google Drive cần nối lại.' : 'Chưa nối Google Drive.'}</p>
                <button type="button" className="btn-primary" onClick={connect}>Nối Google Drive</button>
                {popupErr && <p className="form-error" role="alert">{POPUP_BLOCKED}</p>}
              </div>
            ) : (
              <p className="kb-sy-conn kb-msg">Đã nối Google Drive: <b>{conn.accountLabel}</b> <button type="button" className="kb-sy-link" onClick={connect}>Dùng tài khoản khác</button></p>
            ))}

      {kind === 'drive' && !driveBlocked && (<>
        <div className="field"><label htmlFor={`${id}l`}>Link thư mục hoặc tệp trên Drive</label><input id={`${id}l`} type="url" inputMode="url" placeholder="https://drive.google.com/drive/folders/…" value={link} maxLength={2000} onChange={(e) => onLink(e.target.value)} /></div>
        <label className="kb-sy-chk"><input type="checkbox" checked={recursive} onChange={(e) => touch(setRecursive)(e.target.checked)} />Gồm thư mục con</label>
      </>)}

      {kind === 'github' && (<>
        <div className="field"><label htmlFor={`${id}l`}>Link repo</label><input id={`${id}l`} type="url" inputMode="url" placeholder="https://github.com/công-ty/repo" value={link} maxLength={2000} onChange={(e) => onLink(e.target.value)} /><span className="hint">Dán cả đường dẫn thư mục, Aris tự điền nhánh và thư mục.</span></div>
        <div className="kb-sy-row2">
          <div className="field"><label htmlFor={`${id}b`}>Nhánh</label><input id={`${id}b`} value={branch} maxLength={200} placeholder="main" onChange={(e) => touch(setBranch)(e.target.value)} /></div>
          <div className="field"><label htmlFor={`${id}p`}>Thư mục (để trống là cả repo)</label><input id={`${id}p`} value={path} maxLength={500} placeholder="docs/" onChange={(e) => touch(setPath)(e.target.value)} /></div>
        </div>
        <fieldset className="kb-sy-set">
          <legend>Loại tệp lấy về</legend>
          <div className="kb-sy-exts">
            {EXTS.map((e, i) => <label key={e.label} className="kb-sy-chk"><input type="checkbox" checked={exts[i]} onChange={(ev) => touch(setExts)(exts.map((x, j) => (j === i ? ev.target.checked : x)))} />{e.label}</label>)}
          </div>
        </fieldset>
        <div className="field"><label htmlFor={`${id}t`}>Token (chỉ cần cho repo riêng)</label><input id={`${id}t`} type="password" autoComplete="off" value={token} maxLength={500} onChange={(e) => touch(setToken)(e.target.value)} />
          <span className="hint">Tạo fine-grained token chỉ cho repo này, quyền Contents: Read-only. Token được mã hoá, không ai xem lại được; muốn đổi thì dán token mới.</span></div>
      </>)}

      {kind === 'website' && (<>
        <div className="field"><label htmlFor={`${id}l`}>Địa chỉ bắt đầu</label><input id={`${id}l`} type="url" inputMode="url" placeholder="https://" value={link} maxLength={2000} onChange={(e) => onLink(e.target.value)} /></div>
        <fieldset className="kb-sy-set">
          <legend>Lấy những trang nào</legend>
          <label className="kb-sy-opt" data-on={mode === 'prefix'}><input type="radio" name={`${id}m`} checked={mode === 'prefix'} onChange={() => touch(setMode)('prefix')} /><span><b>Các trang dưới đường dẫn này</b><small>Đi theo link trong trang, chỉ lấy trang bắt đầu bằng địa chỉ trên.</small></span></label>
          <label className="kb-sy-opt" data-on={mode === 'sitemap'}><input type="radio" name={`${id}m`} checked={mode === 'sitemap'} onChange={() => touch(setMode)('sitemap')} /><span><b>Theo sitemap</b><small>Đọc sitemap.xml của trang, lọc theo đường dẫn trên.</small></span></label>
        </fieldset>
        <label className="kb-sy-max">Tối đa <input type="number" inputMode="numeric" min={1} max={500} aria-label="Số trang tối đa" value={maxPages} onChange={(e) => touch(setMaxPages)(e.target.value)} /> trang (tối đa 500)</label>
      </>)}

      <fieldset className="kb-sy-set">
        <legend>Đồng bộ</legend>
        <div className="kb-sy-every">
          {EVERY.map((o) => <label key={o.v} className="kb-sy-chk"><input type="radio" name={`${id}e`} checked={every === o.v} onChange={() => touch(setEvery)(o.v)} />{o.label}</label>)}
        </div>
        {(every === 'day' || every === 'week') && (
          <div className="kb-sy-row2">
            {every === 'week' && <div className="field"><label htmlFor={`${id}w`}>Thứ</label><select id={`${id}w`} value={weekday} onChange={(e) => touch(setWeekday)(Number(e.target.value))}>{WEEKDAYS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></div>}
            <div className="field"><label htmlFor={`${id}h`}>Giờ</label><input id={`${id}h`} type="time" value={at} onChange={(e) => touch(setAt)(e.target.value || '07:00')} /></div>
          </div>
        )}
        {every === '6h' && <small className="kb-note">Chạy lúc 00:00, 06:00, 12:00, 18:00.</small>}
        <small className="kb-note">Giờ theo múi giờ công ty. Tạo xong sẽ đồng bộ lần đầu ngay.</small>
      </fieldset>

      {check && (check.ok
        ? (
          <div className="kb-sy-res ok" role="status">
            <p>Thấy {check.count} {unit} trong {check.title}.</p>
            {(check.skipped > 0 || check.failed > 0) && <small>{[check.skipped > 0 && `${check.skipped} ${unit} bỏ qua`, check.failed > 0 && `${check.failed} ${unit} lỗi`].filter(Boolean).join(' · ')}</small>}
            {check.note && <small>{check.note}</small>}
          </div>
        )
        : <div className="kb-sy-res bad" role="alert"><p>{check.message}</p></div>)}
      {probe.error && <p className="form-error" role="alert">{errText(probe.error)}</p>}

      <p className="kb-sy-warn" role="note">Mọi thành viên space và bot được gán bộ này đọc được nội dung đồng bộ, kể cả khi họ không có quyền ở nơi gốc.{forGuests ? ' Khách hỏi bot cũng có thể nhận nội dung này.' : ''}</p>

      {create.error && <p className="form-error" role="alert">{errText(create.error)}</p>}
      {done && <p className="kb-msg" role="status">Đã tạo, đang đồng bộ lần đầu.</p>}
      <div className="kb-add-acts">
        <button type="button" className="cmp-btn" disabled={!ready} onClick={() => probe.mutate()}>{check?.ok ? 'Kiểm lại' : 'Kiểm'}</button>
        <button type="submit" className="btn-primary" disabled={!(check?.ok && ready) || create.isPending} onClick={() => create.mutate()}>Tạo và đồng bộ</button>
      </div>
    </form>
  )
}
