import { type FormEvent, useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { copyText } from '../chat/text.ts'
import { type Rpc, useRpc } from '../lib/rpc.ts'
import { AddMcp } from './AddMcp.tsx'
import { SearchSettings } from './SearchSettings.tsx'

type Org = Awaited<ReturnType<Rpc['orgConnect']['get']>>
type SetInput = Parameters<Rpc['orgConnect']['set']>[0]

const errText = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Không lưu được. Thử lại sau.')

/** Ô sửa một giá trị trong dòng: Lưu, Huỷ; `secret` thì dạng mật khẩu có nút Hiện. Giá trị xoá khỏi state ngay khi gửi. */
function EditField({ label, secret = false, initial = '', busy, error, hint, onSave, onCancel }: {
  label: string; secret?: boolean; initial?: string; busy: boolean; error: string | null; hint?: string; onSave(v: string): void; onCancel(): void
}) {
  const [v, setV] = useState(initial)
  const [shown, setShown] = useState(false)
  const box = useRef<HTMLInputElement>(null)
  useEffect(() => { box.current?.focus() }, [])
  const id = `oc-${label.replace(/\s+/g, '-').toLowerCase()}`
  const submit = (e: FormEvent) => { e.preventDefault(); const x = v.trim(); if (!x || busy) return; if (secret) setV(''); onSave(x) }
  return (
    <form className="oc-row edit" onSubmit={submit}>
      <label className="oc-label" htmlFor={id}>{label}</label>
      <div className="oc-edit">
        <div className="oc-inputs">
          <span className={error ? 'oc-input bad' : 'oc-input'}>
            <input id={id} className="mono" type={secret && !shown ? 'password' : 'text'} value={v} autoComplete="off" spellCheck={false} ref={box} aria-invalid={!!error}
              onChange={(e) => setV(e.target.value)} />
            {secret && <button type="button" className="oc-show" onClick={() => setShown(!shown)}>{shown ? 'Ẩn' : 'Hiện'}</button>}
          </span>
          <button type="submit" className="kn-btn primary" disabled={busy || !v.trim()}>Lưu</button>
          <button type="button" className="kn-btn plain" disabled={busy} onClick={onCancel}>Huỷ</button>
        </div>
        {error ? <p className="oc-err" role="alert"><Icon name="warn" />{error}</p> : hint && <p className="kn-hint">{hint}</p>}
      </div>
    </form>
  )
}

/** Kết nối của công ty (bản vẽ K3, chỉ quản trị; `embedded`: nằm trong trang quản trị, không có nút quay lại, tiêu đề và khối Tìm kiếm web): ứng dụng Google, khoá Composio, tìm kiếm web (GĐ 5B), máy chủ MCP của công ty, công tắc thành viên tự thêm máy chủ. */
export function OrgConnect({ onBack, embedded = false }: { onBack?(): void; embedded?: boolean }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const org = useQuery({ queryKey: ['org-connect'], queryFn: () => rpc.orgConnect.get({}) })
  const [edit, setEdit] = useState<null | 'clientId' | 'secret' | 'composio'>(null)
  const [confirm, setConfirm] = useState<null | 'composio' | string>(null)
  const [adding, setAdding] = useState(false)
  const [copied, setCopied] = useState(false)
  const done = (o: Org) => { qc.setQueryData(['org-connect'], o); void qc.invalidateQueries({ queryKey: ['connections'] }) }
  // Lưu xong chỉ đóng ô của chính lần lưu đó: người dùng có thể đã mở ô khác trong lúc chờ.
  const save = useMutation({ mutationFn: (v: SetInput & { field?: typeof edit }) => { const { field: _f, ...rest } = v; return rpc.orgConnect.set(rest) }, onSuccess: (o, v) => { done(o); setEdit((e) => (e === (v.field ?? null) ? null : e)); setConfirm(null) } })
  const remove = useMutation({ mutationFn: (id: string) => rpc.orgConnect.removeServer({ id }), onSuccess: (o) => { done(o); setConfirm(null) } })
  const open = (k: typeof edit) => { save.reset(); setConfirm(null); setEdit(k) }
  const o = org.data
  const fieldErr = (k: typeof edit) => (edit === k && save.error ? errText(save.error) : null)
  return (
    <section className={embedded ? 'kn oc oc-embedded' : 'kn oc'}>
      {!embedded && (
        <div className="oc-top">
          <button type="button" className="icon-btn" aria-label="Về Kết nối" onClick={onBack}><Icon name="back" /></button>
          <div><h2>Kết nối của công ty</h2><p className="sum">Chỉ quản trị thấy và sửa mục này. Khoá và mật mã được mã hoá, không hiện lại sau khi lưu.</p></div>
        </div>
      )}
      {org.isError && <p className="form-error" role="alert">{errText(org.error)}</p>}
      {org.isPending && <p className="kn-empty">Đang tải…</p>}
      {o && (<>
        <h3 className="kn-h">Ứng dụng Google cho Gmail và Lịch</h3>
        <div className="kn-card">
          {edit === 'clientId'
            ? <EditField label="Client ID" initial={o.googleClientId ?? ''} busy={save.isPending} error={fieldErr('clientId')} onCancel={() => setEdit(null)} onSave={(v) => save.mutate({ googleClientId: v, field: 'clientId' })} />
            : <div className="oc-row"><span className="oc-label">Client ID</span>
              <span className={o.googleClientId ? 'oc-value mono' : 'oc-value faint'}>{o.googleClientId ?? 'Chưa có'}</span>
              <button type="button" className="kn-act" aria-label={o.googleClientId ? 'Sửa Client ID' : 'Thêm Client ID'} onClick={() => open('clientId')}>{o.googleClientId ? 'Sửa' : 'Thêm'}</button></div>}
          {edit === 'secret'
            ? <EditField label="Client secret" secret busy={save.isPending} error={fieldErr('secret')} onCancel={() => setEdit(null)} onSave={(v) => save.mutate({ googleClientSecret: v, field: 'secret' })} />
            : <div className="oc-row"><span className="oc-label">Client secret</span>
              <span className={o.hasGoogleSecret ? 'oc-value' : 'oc-value faint'}>{o.hasGoogleSecret ? 'Đã lưu' : 'Chưa có'}</span>
              <button type="button" className="kn-act" aria-label={o.hasGoogleSecret ? 'Thay Client secret' : 'Thêm Client secret'} onClick={() => open('secret')}>{o.hasGoogleSecret ? 'Thay' : 'Thêm'}</button></div>}
          <div className="oc-row"><span className="oc-label">Đường dẫn trả về</span>
            <span className="oc-value mono" title={o.redirectUri}>{o.redirectUri}</span>
            <button type="button" className="kn-act" onClick={() => { void copyText(o.redirectUri); setCopied(true); setTimeout(() => setCopied(false), 1500) }}>{copied ? 'Đã chép' : 'Chép'}</button></div>
        </div>

        <h3 className="kn-h">Composio</h3>
        <div className="kn-card">
          {edit === 'composio'
            ? <EditField label="Khoá API" secret busy={save.isPending} error={fieldErr('composio')} hint="Bấm Lưu thì aris thử khoá ngay. Khoá được mã hoá và không hiện lại."
              onCancel={() => setEdit(null)} onSave={(v) => save.mutate({ composioKey: v, field: 'composio' })} />
            : o.hasComposioKey
              ? <div className="oc-row"><span className="oc-label">Khoá API</span><span className="oc-value">Đã lưu</span>
                {confirm === 'composio'
                  ? <span className="kn-acts"><button type="button" className="kn-act neg" disabled={save.isPending} onClick={() => save.mutate({ composioKey: null })}>Xoá hẳn</button><button type="button" className="kn-act" onClick={() => setConfirm(null)}>Huỷ</button></span>
                  : <span className="kn-acts"><button type="button" className="kn-act" aria-label="Thay khoá Composio" onClick={() => open('composio')}>Thay</button><button type="button" className="kn-act neg" aria-label="Xoá khoá Composio" onClick={() => setConfirm('composio')}>Xoá</button></span>}
              </div>
              : <div className="oc-row tall"><span className="oc-label">Khoá API</span>
                <span className="oc-value"><span className="faint">Chưa có</span><span className="kn-sub">Lấy khoá ở trang Settings → API Keys của Composio. Có khoá thì mọi người nối được Slack, HubSpot và nhiều app khác.</span></span>
                <button type="button" className="kn-btn primary" onClick={() => open('composio')}>Thêm khoá</button></div>}
        </div>
        {confirm === 'composio' && <p className="kn-hint">Xoá khoá thì mọi người không dùng được các app đã nối qua Composio cho tới khi có khoá mới.</p>}
        {save.error && !edit && <p className="form-error" role="alert">{errText(save.error)}</p>}

        {!embedded && <SearchSettings />}

        <div className="kn-addhead">
          <h3 className="kn-h">Máy chủ MCP của công ty</h3>
          <button type="button" className="kn-btn" onClick={() => setAdding(true)}>Thêm máy chủ</button>
        </div>
        {o.servers.length > 0 ? (
          <div className="kn-card">
            {o.servers.map((s) => (
              <div key={s.id} className="kn-row">
                <span className="kn-ic"><Icon name="server" /></span>
                <span className="kn-text"><span className="kn-name">{s.label}</span>
                  <span className="kn-sub">{[s.url, s.keyHeader ? 'đăng nhập bằng khoá API' : s.login ? 'đăng nhập OAuth' : 'không cần đăng nhập', `${s.connected} người đã nối`].filter(Boolean).join(' · ')}</span></span>
                {confirm === s.id
                  ? <span className="kn-acts"><button type="button" className="kn-act neg" disabled={remove.isPending} onClick={() => remove.mutate(s.id)}>Gỡ hẳn</button><button type="button" className="kn-act" onClick={() => setConfirm(null)}>Huỷ</button></span>
                  : <button type="button" className="kn-act neg" aria-label={`Gỡ ${s.label}`} onClick={() => { remove.reset(); setConfirm(s.id) }}>Gỡ</button>}
              </div>
            ))}
          </div>
        ) : <p className="kn-empty">Chưa có máy chủ MCP nào của công ty.</p>}
        {remove.error && <p className="form-error" role="alert">{errText(remove.error)}</p>}

        <div className="kn-card">
          <div className="kn-row kn-switch">
            <span className="kn-text"><span className="kn-name" id="oc-allow">Thành viên tự thêm máy chủ MCP</span><span className="kn-sub">Máy chủ thành viên tự thêm chỉ người đó dùng. Thao tác ghi vẫn phải duyệt.</span></span>
            <input type="checkbox" className="switch" role="switch" aria-labelledby="oc-allow" aria-checked={o.allowMemberMcp} checked={o.allowMemberMcp} disabled={save.isPending}
              onChange={(e) => { setEdit(null); save.mutate({ allowMemberMcp: e.target.checked }) }} />
          </div>
        </div>
      </>)}
      {adding && <AddMcp admin onClose={() => setAdding(false)} />}
    </section>
  )
}
