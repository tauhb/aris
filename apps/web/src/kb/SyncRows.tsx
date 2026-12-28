import { Fragment, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useMutation } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { kbPath, navigate } from '../lib/route.ts'
import { useRpc, type Rpc } from '../lib/rpc.ts'
import { safeHref } from '../lib/safeHref.ts'
import { fmtDay, fmtListTime } from '../lib/time.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { MoreMenu } from './MoreMenu.tsx'
import { StatusPill, useKbRefresh, useKbSyncs } from './SourceTable.tsx'
import { SyncLog } from './SyncLog.tsx'
import { errText, fmtWhen, kindLabel, type KbCollection, type KbSource, type KbSync, SYNC_EVERY, SYNC_KIND, type SyncSchedule, WEEKDAYS } from './types.ts'

type Update = Parameters<Rpc['kb']['syncs']['update']>[0]
const SHOWN = 3

const unitOf = (s: KbSync) => (s.kind === 'website' ? 'trang' : 'tệp')

/** Mô tả cấu hình ở dòng phụ: "gồm thư mục con", "nhánh main · thư mục docs/", "theo sitemap". */
function configText(s: KbSync): string {
  const c = s.config as { recursive?: boolean; branch?: string; path?: string; mode?: string; prefix?: string }
  if (s.kind === 'drive') return c.recursive === false ? 'chỉ thư mục này' : 'gồm thư mục con'
  if (s.kind === 'github') return [c.branch && `nhánh ${c.branch}`, c.path && `thư mục ${c.path}`].filter(Boolean).join(' · ') || 'cả repo'
  if (c.mode === 'sitemap') return 'theo sitemap'
  let p = ''
  try { p = c.prefix ? new URL(c.prefix).pathname : '' } catch { p = '' }
  return p && p !== '/' ? `các trang dưới ${p}` : 'các trang dưới địa chỉ gốc'
}

/** Dòng "+a · sửa u · bỏ r" của lần chạy cuối; không đổi gì thì "không đổi gì". */
function changeParts(st: NonNullable<KbSync['lastStats']>): string[] {
  const p = [st.added > 0 && `+${st.added}`, st.updated > 0 && `sửa ${st.updated}`, st.removed > 0 && `bỏ ${st.removed}`].filter(Boolean) as string[]
  return p.length ? p : ['không đổi gì']
}

/** Chữ và lớp màu ở cột Trạng thái (thứ tự ưu tiên: đang chạy, tạm dừng, kết quả lần cuối, chưa chạy). */
function statusOf(s: KbSync): { text: string; cls: string; note: string | null } {
  if (s.running) return { text: 'Đang đồng bộ', cls: 'acc', note: null }
  // Bị tạm dừng vì kết nối đã tắt (gỡ người khỏi công ty): vẫn phải thấy cần nối lại.
  if (s.paused && s.lastStatus !== 'needs_reauth') return { text: 'Tạm dừng', cls: '', note: null }
  switch (s.lastStatus) {
    case 'ok': return { text: 'Xong', cls: 'pos', note: null }
    case 'partial': return { text: 'Một phần', cls: 'warn', note: s.lastError }
    case 'error': return { text: 'Lỗi', cls: 'neg', note: s.lastError }
    case 'needs_reauth': return { text: 'Cần nối lại', cls: 'warn', note: s.lastError }
    default: return { text: 'Đang đồng bộ lần đầu', cls: 'acc', note: null }
  }
}

/** Hộp "Sửa": chỉ tên, lịch và token GitHub. Đổi link hoặc thư mục thì xoá đồng bộ rồi tạo lại. */
function EditDialog({ sync, onClose, onSaved }: { sync: KbSync; onClose(): void; onSaved(): void }) {
  const rpc = useRpc()
  const [title, setTitle] = useState(sync.title)
  const [every, setEvery] = useState(sync.schedule.every)
  const [at, setAt] = useState(sync.schedule.at ?? '07:00')
  const [weekday, setWeekday] = useState(sync.schedule.weekday ?? 1)
  const [token, setToken] = useState('')
  const [clear, setClear] = useState(false)
  const schedule: SyncSchedule = every === 'hour' || every === '6h' ? { every } : every === 'day' ? { every, at } : { every, at, weekday }
  const patch: Update = { id: sync.id }
  if (title.trim() && title.trim() !== sync.title) patch.title = title.trim()
  if (JSON.stringify(schedule) !== JSON.stringify(sync.schedule)) patch.schedule = schedule
  if (sync.kind === 'github' && token.trim()) patch.token = token.trim()
  else if (sync.kind === 'github' && clear) patch.clearToken = true
  const dirty = Object.keys(patch).length > 1
  const save = useMutation({ mutationFn: () => rpc.kb.syncs.update(patch), onSuccess: () => { onSaved(); onClose() } })
  const box = useRef<HTMLFormElement>(null)
  const { requestClose } = useDialogTrap(box, { onClose, busy: save.isPending })
  const first = useRef<HTMLInputElement>(null)
  useEffect(() => { first.current?.focus() }, [])
  return (
    <div className="cmp-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <form ref={box} className="cmp-dialog kb-sy-edit" role="dialog" aria-modal="true" aria-labelledby="kb-se-h" onSubmit={(e) => { e.preventDefault(); if (dirty && !save.isPending) save.mutate() }}>
        <h2 id="kb-se-h">Sửa đồng bộ</h2>
        <div className="field"><label htmlFor="kb-se-t">Tên đồng bộ</label><input id="kb-se-t" ref={first} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} /></div>
        <fieldset className="kb-sy-set">
          <legend>Đồng bộ</legend>
          <div className="kb-sy-every">
            {SYNC_EVERY.map((o) => <label key={o.v} className="kb-sy-chk"><input type="radio" name="kb-se-e" checked={every === o.v} onChange={() => setEvery(o.v)} />{o.label}</label>)}
          </div>
          {(every === 'day' || every === 'week') && (
            <div className="kb-sy-row2">
              {every === 'week' && <div className="field"><label htmlFor="kb-se-w">Thứ</label><select id="kb-se-w" value={weekday} onChange={(e) => setWeekday(Number(e.target.value))}>{WEEKDAYS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></div>}
              <div className="field"><label htmlFor="kb-se-h2">Giờ</label><input id="kb-se-h2" type="time" value={at} onChange={(e) => setAt(e.target.value || '07:00')} /></div>
            </div>
          )}
          <small className="kb-note">Giờ theo múi giờ công ty.</small>
        </fieldset>
        {sync.kind === 'github' && (
          <div className="field">
            <label htmlFor="kb-se-k">{sync.hasSecret ? 'Token mới (để trống thì giữ token cũ)' : 'Token (chỉ cần cho repo riêng)'}</label>
            <input id="kb-se-k" type="password" autoComplete="off" value={token} maxLength={500} onChange={(e) => setToken(e.target.value)} />
            {sync.hasSecret && <label className="kb-sy-chk"><input type="checkbox" checked={clear} disabled={!!token.trim()} onChange={(e) => setClear(e.target.checked)} />Xoá token đã lưu</label>}
          </div>
        )}
        <p className="kb-note">Muốn đổi link hoặc thư mục thì xoá đồng bộ này và tạo lại.</p>
        {save.error && <p className="form-error" role="alert">{errText(save.error)}</p>}
        <div className="cmp-dacts">
          <button type="button" className="cmp-btn" onClick={onClose}>Huỷ</button>
          <button type="submit" className="btn-primary" disabled={!dirty || save.isPending}>Lưu</button>
        </div>
      </form>
    </div>
  )
}

/** Hộp xác nhận "Xoá đồng bộ": xoá cả nguồn con (mặc định) hoặc giữ nguồn con thành nguồn thường. */
function DeleteDialog({ sync, busy, error, onOk, onClose }: { sync: KbSync; busy: boolean; error: string | null; onOk(keepSources: boolean): void; onClose(): void }) {
  const [keep, setKeep] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const { requestClose } = useDialogTrap(box, { onClose, busy })
  useEffect(() => { cancel.current?.focus() }, [])
  const n = sync.sourceCount
  return (
    <div className="cmp-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={box} className="cmp-dialog" role="alertdialog" aria-modal="true" aria-labelledby="kb-sd-h">
        <h2 id="kb-sd-h">{`Xoá đồng bộ "${sync.title}"?`}</h2>
        <label className="kb-sy-opt" data-on={!keep}><input type="radio" name="kb-sd" checked={!keep} onChange={() => setKeep(false)} /><span><b>{`Xoá cả ${n} nguồn đã đồng bộ`}</b><small>Bot không trích được các tài liệu này nữa.</small></span></label>
        <label className="kb-sy-opt" data-on={keep}><input type="radio" name="kb-sd" checked={keep} onChange={() => setKeep(true)} /><span><b>{`Giữ ${n} nguồn, chỉ ngừng đồng bộ`}</b><small>Các nguồn thành nguồn thường, không tự cập nhật nữa.</small></span></label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="cmp-dacts">
          <button ref={cancel} type="button" className="cmp-btn" onClick={onClose}>Huỷ</button>
          <button type="button" className="cmp-btn danger" disabled={busy} onClick={() => onOk(keep)}>Xoá đồng bộ</button>
        </div>
      </div>
    </div>
  )
}

/** Các nguồn con của một đồng bộ: chỉ đọc, menu ⋯ chỉ có "Tải tệp gốc" và "Thử lại" (khi lỗi). */
function ChildRows({ collection, sync, kids, sourcePath, onRetry }: { collection: KbCollection; sync: KbSync; kids: KbSource[]; sourcePath?: (id: string) => string; onRetry(id: string): void }) {
  const [all, setAll] = useState(false)
  const shown = all ? kids : kids.slice(0, SHOWN)
  const more = kids.length - shown.length
  const unit = unitOf(sync)
  return (<>
    {shown.map((s) => {
      const href = sourcePath ? sourcePath(s.id) : kbPath({ collectionId: collection.id, sourceId: s.id })
      const file = s.kind === 'file'
      const ext = safeHref(s.externalUrl)
      const retry = collection.canEdit && s.status === 'error'
      return (
        <tr key={s.id} className="kb-sy-child">
          <td className="kb-name">
            <a href={href} onClick={(e) => { e.preventDefault(); navigate(href) }}>{s.title}</a>
            <small>
              {s.externalPath}{s.externalPath && ext ? ' · ' : ''}
              {ext && <a href={ext} target="_blank" rel="noopener noreferrer">{SYNC_KIND[sync.kind].open}</a>}
            </small>
          </td>
          <td>{kindLabel(s)}</td>
          <td className="kb-stc">
            <StatusPill status={s.status} />
            {s.status === 'ready_lexical' && <small>Chưa có vector, tự bù sau</small>}
            {s.status === 'error' && s.error && <small className="kb-err">{s.error}</small>}
          </td>
          <td className="num">{s.status === 'pending' || s.status === 'processing' ? '–' : s.chunkCount}</td>
          <td className="kb-sy-hide">đồng bộ</td>
          <td className="num kb-sy-hide">{fmtDay(new Date(s.processedAt ?? s.createdAt))}</td>
          <td className="kb-acts">
            {(file || retry) && (
              <MoreMenu label={`Thao tác với ${s.title}`} items={(item, close) => (<>
                {file && <a role="menuitem" className="kb-menu-a" href={`/api/kb/sources/${s.id}/file`} download onClick={close}><span>Tải tệp gốc</span></a>}
                {retry && item('Thử lại', () => onRetry(s.id))}
              </>)} />
            )}
          </td>
        </tr>
      )
    })}
    {kids.length > SHOWN && (
      <tr className="kb-sy-more"><td colSpan={7}>
        {all ? <button type="button" className="kb-sy-link" onClick={() => setAll(false)}>Thu gọn</button>
          : <>{`và ${more} ${unit} khác · `}<button type="button" className="kb-sy-link" onClick={() => setAll(true)}>Xem tất cả</button></>}
        {' · nguồn đồng bộ chỉ đọc, sửa ở nơi gốc'}
      </td></tr>
    )}
  </>)
}

/**
 * Các dòng nhóm đồng bộ ở đầu `<tbody>` của bảng nguồn (bản vẽ "Main", "Trạng thái", "Nhật ký", "Điện thoại: bộ có đồng bộ").
 * `sources` là các nguồn con (có syncId); mở nhóm thì liệt kê chúng, mặc định 3 nguồn đầu.
 */
export function SyncRows({ collection, sources, sourcePath }: { collection: KbCollection; sources: KbSource[]; sourcePath?: (sourceId: string) => string }) {
  const rpc = useRpc()
  const syncs = useKbSyncs(collection.id)
  const refresh = useKbRefresh(collection.id)
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [note, setNote] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [logging, setLogging] = useState<string | null>(null)
  const after = { onMutate: () => setNote(null), onSuccess: () => void refresh(), onError: (e: unknown) => setNote(errText(e)) }
  const run = useMutation({ mutationFn: (id: string) => rpc.kb.syncs.runNow({ id }), ...after })
  const pause = useMutation({ mutationFn: (v: { id: string; paused: boolean }) => rpc.kb.syncs.pause(v), ...after })
  const take = useMutation({ mutationFn: (id: string) => rpc.kb.syncs.takeOver({ id }), ...after })
  const retry = useMutation({ mutationFn: (id: string) => rpc.kb.retrySource({ id }), ...after })
  const del = useMutation({ mutationFn: (v: { id: string; keepSources: boolean }) => rpc.kb.syncs.delete(v), onSuccess: async () => { setDeleting(null); await refresh() } })
  const list = syncs.data ?? []
  const delSync = list.find((s) => s.id === deleting)
  const editSync = list.find((s) => s.id === editing)
  const logSync = list.find((s) => s.id === logging)
  if (!list.length) return null
  return (<>
    {note && <tr className="kb-sy-note"><td colSpan={7}><p className="form-error" role="alert">{note}</p></td></tr>}
    {list.map((s) => {
      const st = statusOf(s)
      const isOpen = !!open[s.id]
      const kids = sources.filter((x) => x.syncId === s.id)
      const last = s.lastStats
      const failed = last?.failed ?? 0
      return (
        <Fragment key={s.id}>
          <tr className="kb-sy-row" data-state={s.running ? 'running' : s.paused ? 'paused' : s.lastStatus ?? 'new'}>
            <td className="kb-name">
              <div className="kb-sy-name">
                <button type="button" className="icon-btn" aria-expanded={isOpen} aria-label={`${isOpen ? 'Thu gọn' : 'Mở'} ${s.title}`} onClick={() => setOpen((o) => ({ ...o, [s.id]: !isOpen }))}>
                  <span className="kb-sy-chev" data-open={isOpen}><Icon name="chevron" /></span>
                </button>
                <div>
                  <b>{s.title}</b>
                  <small>{`${s.scheduleText} · ${configText(s)} · ${s.sourceCount} ${unitOf(s)}`}</small>
                  {s.lastRunAt && last && (
                    <small>
                      {`${s.running ? 'Lần trước' : 'Lần cuối'} ${fmtWhen(s.lastRunAt)} · ${changeParts(last).join(' · ')}`}
                      {failed > 0 && <>{' · '}<button type="button" className="kb-sy-link" onClick={() => setLogging(s.id)}>{`${failed} ${unitOf(s)} lỗi`}</button></>}
                    </small>
                  )}
                </div>
              </div>
            </td>
            <td>
              {SYNC_KIND[s.kind].name}
              {s.kind === 'github' && s.hasSecret && <small className="kb-sy-sub">repo riêng · có token</small>}
            </td>
            <td className="kb-stc">
              <span className={`tag kb-st ${st.cls}`}>{st.text}</span>
              {st.note && <small className={s.lastStatus === 'error' ? 'kb-err' : undefined}>{st.note}</small>}
              {s.lastStatus === 'needs_reauth' && !s.running && (
                <span className="kb-sy-fix">
                  {s.canTakeOver && <button type="button" className="cmp-btn sm" disabled={take.isPending} onClick={() => take.mutate(s.id)}>Dùng kết nối của em</button>}
                  {s.kind === 'github' && s.canEdit && <button type="button" className="cmp-btn sm" onClick={() => setEditing(s.id)}>Đổi token</button>}
                </span>
              )}
            </td>
            <td className="num">{s.chunkCount}</td>
            <td className="kb-sy-hide">{s.createdByName}</td>
            <td className="num kb-sy-hide">{s.lastRunAt ? fmtListTime(new Date(s.lastRunAt)) : '–'}</td>
            <td className="kb-acts kb-sy-acts">
              {s.canRun && s.running && <button type="button" className="cmp-btn sm" disabled>Đang chạy</button>}
              {s.canRun && !s.running && !s.paused && <button type="button" className="cmp-btn sm" disabled={run.isPending} onClick={() => run.mutate(s.id)}>Đồng bộ ngay</button>}
              {s.canRun && !s.running && s.paused && <button type="button" className="cmp-btn sm" disabled={pause.isPending} onClick={() => pause.mutate({ id: s.id, paused: false })}>Tiếp tục</button>}
              <MoreMenu label={`Thao tác với đồng bộ ${s.title}`} items={(item) => (<>
                {s.canEdit && item('Sửa', () => setEditing(s.id))}
                {s.canRun && item(s.paused ? 'Tiếp tục' : 'Tạm dừng', () => pause.mutate({ id: s.id, paused: !s.paused }))}
                {item('Nhật ký', () => setLogging(s.id))}
                {s.canTakeOver && item('Dùng kết nối của em', () => take.mutate(s.id))}
                {s.canEdit && item('Xoá đồng bộ', () => { del.reset(); setDeleting(s.id) }, 'kb-menu-neg')}
              </>)} />
            </td>
          </tr>
          {isOpen && <ChildRows collection={collection} sync={s} kids={kids} sourcePath={sourcePath} onRetry={(id) => retry.mutate(id)} />}
        </Fragment>
      )
    })}
    {createPortal(<>
      {editSync && <EditDialog sync={editSync} onClose={() => setEditing(null)} onSaved={() => void refresh()} />}
      {delSync && <DeleteDialog sync={delSync} busy={del.isPending} error={del.error ? errText(del.error) : null} onOk={(keepSources) => del.mutate({ id: delSync.id, keepSources })} onClose={() => setDeleting(null)} />}
      {logSync && <SyncLog sync={logSync} onClose={() => setLogging(null)} />}
    </>, document.body)}
  </>)
}
