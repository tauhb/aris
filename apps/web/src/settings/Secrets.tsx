import { type FormEvent, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { useRpc } from '../lib/rpc.ts'
import { KIND_LABEL, KINDS, NEEDS_ORIGIN, type SecretKind, valueLabel } from '../lib/secret-kinds.ts'
import { needsReauth, ReauthDialog } from './ReauthDialog.tsx'
import { TotpPreview, totpValid } from './TotpPreview.tsx'

const when = (d: Date | null) => {
  if (!d) return 'Chưa dùng'
  const t = new Date(d)
  const hm = t.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false })
  return t.toDateString() === new Date().toDateString() ? `Hôm nay ${hm}` : `${t.toLocaleDateString('vi-VN')} ${hm}`
}

type Field = { id: number; label: string; value: string; type: 'text' | 'totp' }
const EMPTY_LOGIN: Field[] = [{ id: 0, label: 'Email', value: '', type: 'text' }, { id: 1, label: 'Mật khẩu', value: '', type: 'text' }]
const TOTP_LABEL = 'Mã 2 lớp'

/** Form thêm bí mật theo kiểu; giá trị xoá khỏi state ngay khi gửi. */
function NewSecret({ spaceId, onClose }: { spaceId: string; onClose(): void }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const bots = useQuery({ queryKey: ['bots', spaceId], queryFn: () => rpc.bots.list({ spaceId }) })
  const [name, setName] = useState(''); const [kind, setKind] = useState<SecretKind>('login')
  const [origin, setOrigin] = useState(''); const [botId, setBotId] = useState('')
  const [extra, setExtra] = useState('') // tên header hoặc biến môi trường
  const [value, setValue] = useState(''); const [user, setUser] = useState(''); const [fields, setFields] = useState<Field[]>(EMPTY_LOGIN)
  const create = useMutation({
    mutationFn: (v: Parameters<typeof rpc.secrets.create>[0]) => rpc.secrets.create(v),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['secrets', spaceId] }); onClose() },
  })
  const origins = origin.split(/[\s,]+/).filter(Boolean)
  const filled = kind === 'login'
    ? fields.every((f) => f.label.trim() && f.value && (f.type !== 'totp' || totpValid(f.value)))
    : kind === 'basic' ? !!user && !!value : !!value
  const hasTotp = fields.some((f) => f.type === 'totp')
  const setField = (i: number, p: Partial<Field>) => setFields(fields.map((x, j) => (j === i ? { ...x, ...p } : x)))
  const ready = !!name.trim() && filled && (!NEEDS_ORIGIN.has(kind) || origins.length > 0) && (!['header', 'env'].includes(kind) || !!extra.trim())
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!ready || create.isPending) return
    const v = {
      spaceId, name: name.trim(), kind, origins, botId: botId || null,
      ...(kind === 'header' ? { headerName: extra.trim() } : kind === 'env' ? { envName: extra.trim() } : {}),
      ...(kind === 'login' ? { fields: fields.map((f) => ({ label: f.label.trim(), value: f.value, ...(f.type === 'totp' ? { type: 'totp' as const } : {}) })) } : kind === 'basic' ? { username: user, password: value } : { value }),
    }
    setValue(''); setFields(fields.map((f) => ({ ...f, value: '' })))
    create.mutate(v)
  }
  return (
    <form className="sc-new" aria-labelledby="sc-new-h" onSubmit={submit}>
      <h3 id="sc-new-h">Thêm bí mật</h3>
      <div className="sc-grid">
        <div className="sc-f"><label htmlFor="sc-name">Tên</label>
          <input id="sc-name" className="mono" value={name} onChange={(e) => setName(e.target.value)} placeholder="anphat/dang-nhap" autoComplete="off" spellCheck={false} /></div>
        <div className="sc-f"><label htmlFor="sc-kind">Kiểu</label>
          <select id="sc-kind" value={kind} onChange={(e) => setKind(e.target.value as SecretKind)}>{KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select></div>
        <div className="sc-f"><label htmlFor="sc-origin">Chỉ dùng cho{NEEDS_ORIGIN.has(kind) ? '' : ' (không bắt buộc)'}</label>
          <input id="sc-origin" className="mono" value={origin} onChange={(e) => setOrigin(e.target.value)} placeholder="https://api.vi-du.vn" autoComplete="off" spellCheck={false} /></div>
        <div className="sc-f"><label htmlFor="sc-bot">Bot được dùng</label>
          <select id="sc-bot" value={botId} onChange={(e) => setBotId(e.target.value)}>
            <option value="">Mọi bot trong space</option>
            {(bots.data ?? []).map((b) => <option key={b.id} value={b.id}>Chỉ {b.name}</option>)}
          </select></div>
        {(kind === 'header' || kind === 'env') && (
          <div className="sc-f"><label htmlFor="sc-extra">{kind === 'header' ? 'Tên header' : 'Tên biến môi trường'}</label>
            <input id="sc-extra" className="mono" value={extra} onChange={(e) => setExtra(e.target.value)} placeholder={kind === 'header' ? 'X-Api-Key' : 'API_KEY'} autoComplete="off" spellCheck={false} /></div>
        )}
        {kind === 'basic' && (
          <div className="sc-f"><label htmlFor="sc-user">Tên đăng nhập</label>
            <input id="sc-user" value={user} onChange={(e) => setUser(e.target.value)} autoComplete="off" /></div>
        )}
        {kind === 'login' ? fields.map((f, i) => (
          <div key={f.id} className={f.type === 'totp' ? 'sc-f wide' : 'sc-f'}>
            <div className="sc-fh">
              <input className="sc-lbl" aria-label={`Nhãn trường ${i + 1}`} value={f.label} onChange={(e) => setField(i, { label: e.target.value })} />
              <select className="sc-type" aria-label={`Loại trường ${i + 1}`} value={f.type}
                onChange={(e) => { const type = e.target.value as Field['type']; setField(i, { type, value: '', ...(type === 'totp' && !f.label.trim() ? { label: TOTP_LABEL } : {}) }) }}>
                <option value="text">Chữ</option>
                <option value="totp" disabled={hasTotp && f.type !== 'totp'}>Mã 2 lớp</option>
              </select>
            </div>
            {f.type === 'totp' ? (
              <div className="sc-otp">
                <input type="password" className="pw" aria-label="Khoá mã 2 lớp" placeholder="Khoá base32 hoặc otpauth://" autoComplete="off" spellCheck={false} value={f.value} onChange={(e) => setField(i, { value: e.target.value })} />
                <TotpPreview value={f.value} />
              </div>
            ) : (
              <input type="password" className="pw" aria-label={f.label || `Trường ${i + 1}`} autoComplete="off" value={f.value} onChange={(e) => setField(i, { value: e.target.value })} />
            )}
          </div>
        )) : (
          <div className="sc-f"><label htmlFor="sc-value">{kind === 'basic' ? 'Mật khẩu' : valueLabel(kind, { headerName: extra, envName: extra })}</label>
            <input id="sc-value" type="password" className="pw" value={value} onChange={(e) => setValue(e.target.value)} autoComplete="off" /></div>
        )}
      </div>
      {kind === 'login' && fields.length < 8 && (
        <button type="button" className="cmp-btn sm sc-addf" onClick={() => setFields([...fields, { id: Math.max(...fields.map((x) => x.id)) + 1, label: '', value: '', type: 'text' }])}><Icon name="plus" />Thêm trường</button>
      )}
      {create.error && <p className="form-error" role="alert">{(create.error as Error).message}</p>}
      <div className="sc-end"><button type="button" className="cmp-btn sm" onClick={onClose}>Huỷ</button><button type="submit" className="btn-primary sm" disabled={!ready || create.isPending}>Lưu bí mật</button></div>
    </form>
  )
}

/** Kho bí mật theo space (bản vẽ 3C màn 2): bot dùng bằng tên, không bao giờ thấy giá trị. */
export function Secrets() {
  const rpc = useRpc(); const qc = useQueryClient()
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get() })
  const spaces = useQuery({ queryKey: ['spaces'], queryFn: () => rpc.spaces.list() })
  const [spaceId, setSpaceId] = useState<string | null>(null)
  const sid = spaceId ?? spaces.data?.[0]?.id ?? null
  const list = useQuery({ queryKey: ['secrets', sid], queryFn: () => rpc.secrets.list({ spaceId: sid! }), enabled: !!sid })
  const [adding, setAdding] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null)
  const [shown, setShown] = useState<{ id: string; value: string; fields: Array<{ label: string; value: string }> | null } | null>(null)
  const [reauth, setReauth] = useState<{ id: string; name: string } | null>(null)
  const remove = useMutation({ mutationFn: (id: string) => rpc.secrets.delete({ id }), onSuccess: () => { setConfirm(null); void qc.invalidateQueries({ queryKey: ['secrets', sid] }) } })
  const reveal = useMutation({
    mutationFn: (s: { id: string; name: string }) => rpc.secrets.reveal({ id: s.id }),
    onSuccess: (r, s) => { setShown({ id: s.id, ...r }); setOpen(s.id) },
    onError: (e, s) => { if (needsReauth(e)) setReauth(s) },
  })
  const spaceName = spaces.data?.find((s) => s.id === sid)?.name
  const items = list.data?.items ?? []
  return (
    <section className="sc">
      <header className="sc-head">
        <div><h2>Bí mật{spaceName ? ` · ${spaceName}` : ''}</h2>
          <p className="sum">Bot dùng bí mật để đăng nhập và gọi API mà không bao giờ thấy giá trị. Mỗi bí mật chỉ dùng được ở các địa chỉ đã ghi.</p></div>
        {!adding && sid && <button type="button" className="cmp-btn" onClick={() => setAdding(true)}><Icon name="plus" />Thêm bí mật</button>}
      </header>
      {(spaces.data?.length ?? 0) > 1 && (
        <div className="field"><label htmlFor="sc-space">Space</label>
          <select id="sc-space" value={sid ?? ''} onChange={(e) => { setSpaceId(e.target.value); setShown(null) }}>
            {spaces.data!.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select></div>
      )}
      {adding && sid && <NewSecret spaceId={sid} onClose={() => setAdding(false)} />}
      {(spaces.isPending || list.isLoading) && <p className="kn-empty">Đang tải…</p>}
      {list.isSuccess && items.length === 0 && !adding && <p className="sum">Chưa có bí mật nào trong space này.</p>}
      <div className="sc-list">
        {items.map((s) => {
          const exp = open === s.id
          return (
            <article key={s.id} className="sc-box">
              <div className="sc-khead">
                <div className="sc-title">
                  <button type="button" className="sc-tg" aria-expanded={exp} onClick={() => { setOpen(exp ? null : s.id); if (exp && shown?.id === s.id) setShown(null) }}><Icon name="chevron" />{s.name}</button>
                  <div className="sc-sub"><span className="sc-kind">{KIND_LABEL[s.kind]}{s.twoFactor ? ' · 2 lớp' : ''}</span>
                    {s.origins.map((o) => <span key={o}>· {o}</span>)}
                    {s.envName && <span>· <span className="mono">{s.envName}</span></span>}
                    {s.headerName && <span>· <span className="mono">{s.headerName}</span></span>}
                    {s.bot && <span className="sc-bot">· <Mascot id={s.bot.mascot ?? 'aris'} size={16} />Chỉ {s.bot.name}</span>}
                  </div>
                </div>
                <div className="sc-acts">
                  {confirm === s.id ? (<>
                    <button type="button" className="cmp-btn sm danger" disabled={remove.isPending} onClick={() => remove.mutate(s.id)}>Xoá hẳn</button>
                    <button type="button" className="cmp-btn sm" onClick={() => setConfirm(null)}>Huỷ</button>
                  </>) : (<>
                    {s.canReveal && <button type="button" className="cmp-btn sm" disabled={reveal.isPending} onClick={() => reveal.mutate({ id: s.id, name: s.name })}><Icon name="eye" />Xem</button>}
                    {s.canDelete && <button type="button" className="cmp-btn sm danger" onClick={() => setConfirm(s.id)}>Xoá</button>}
                  </>)}
                </div>
              </div>
              {exp && (<>
                <dl className="sc-body">
                  <div><dt>Bot được dùng</dt><dd>{s.bot ? <><Mascot id={s.bot.mascot ?? 'aris'} size={18} />Chỉ {s.bot.name}</> : 'Mọi bot trong space'}</dd></div>
                  <div><dt>Dùng lần cuối</dt><dd>{when(s.lastUsedAt)}</dd></div>
                  <div><dt>Tạo bởi</dt><dd>{s.createdBy === me.data?.user.id ? 'Bạn' : s.createdByName} · {new Date(s.createdAt).toLocaleDateString('vi-VN')}</dd></div>
                </dl>
                {shown?.id === s.id && (
                  <div className="sc-value">
                    {shown.fields ? shown.fields.map((f) => <p key={f.label}><span className="faint">{f.label}</span><code>{f.value}</code></p>) : <p><code>{shown.value}</code></p>}
                    <button type="button" className="cmp-btn sm" onClick={() => setShown(null)}>Ẩn</button>
                  </div>
                )}
              </>)}
            </article>
          )
        })}
      </div>
      {(remove.error || (reveal.error && !needsReauth(reveal.error))) && <p className="form-error" role="alert">{((remove.error ?? reveal.error) as Error).message}</p>}
      {reauth && <ReauthDialog name={reauth.name} onCancel={() => setReauth(null)} onDone={() => { const s = reauth; setReauth(null); reveal.mutate(s) }} />}
    </section>
  )
}
