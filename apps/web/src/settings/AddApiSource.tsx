import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ApiAuthZ, SourcePreviewT, SourceSaveZ } from '@aris/contracts'
import type { z } from 'zod'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import '../styles/bot-caps.css'
import '../styles/sources.css'
import { apiErrText, KEY_NOTE, KeyFields } from './ApiKeyDialog.tsx'

export type SourceSaveInput = z.infer<typeof SourceSaveZ>
type Auth = z.infer<typeof ApiAuthZ>
type AuthType = Auth['type']
type Op = SourcePreviewT['operations'][number]
const STEPS = ['Nguồn', 'Thao tác', 'Khoá']
const NAME_OK = /^[A-Za-z0-9_-]{1,64}$/
/** Câu của bộ chặn địa chỉ (source-egress SOURCE_MSG.internal). */
const INTERNAL_BLOCKED = 'Địa chỉ nội bộ bị chặn'

/** Chỉ báo bước: xong là dấu check trong vòng đặc, hiện tại là số trong vòng đặc, sau là số trong vòng viền. */
function Steps({ step, last }: { step: number; last: number }) {
  return (
    <ol className="src-steps" aria-label="Các bước">
      {STEPS.slice(0, last).map((s, i) => (
        <li key={s} className={i + 1 < step ? 'done' : i + 1 === step ? 'now' : ''} aria-current={i + 1 === step ? 'step' : undefined}>
          <span className="src-dot">{i + 1 < step ? <Icon name="check" /> : i + 1}</span>{s}
        </li>
      ))}
    </ol>
  )
}

/** Hàng kiểu đăng nhập: Khoá API (Header hay Query kèm tên), Bearer, Basic, Không đăng nhập. */
function AuthRow({ auth, onChange }: { auth: Auth; onChange(a: Auth): void }) {
  return (
    <div className="src-auth">
      <span className="src-sel"><Icon name="key" />
        <select aria-label="Kiểu đăng nhập" value={auth.type} onChange={(e) => { const type = e.target.value as AuthType; onChange(type === 'api_key' ? { type, in: auth.in ?? 'header', name: auth.name ?? '' } : { type }) }}>
          <option value="api_key">Khoá API</option><option value="bearer">Bearer</option><option value="basic">Basic</option><option value="none">Không đăng nhập</option>
        </select>
      </span>
      {auth.type === 'api_key' && (<>
        <select aria-label="Vị trí khoá" value={auth.in ?? 'header'} onChange={(e) => onChange({ ...auth, in: e.target.value as 'header' | 'query' })}>
          <option value="header">Header</option><option value="query">Query</option>
        </select>
        <input className="mono" aria-label="Tên header hoặc tham số" value={auth.name ?? ''} maxLength={64} spellCheck={false} autoComplete="off"
          aria-invalid={auth.name && !NAME_OK.test(auth.name) ? true : undefined} onChange={(e) => onChange({ ...auth, name: e.target.value })} />
      </>)}
    </div>
  )
}

function OpRow({ o, kind, on, onToggle }: { o: Op; kind: 'openapi' | 'graphql'; on: boolean; onToggle(): void }) {
  const method = o.method ?? (kind === 'graphql' ? (o.kind === 'read' ? 'query' : 'mutation') : '')
  return (
    <li className={on ? 'src-op' : 'src-op off'}>
      <span className="src-op-name">{o.name}</span>
      <b className={kind === 'graphql' ? 'src-m gql' : 'src-m'}>{kind === 'graphql' ? method : method.toUpperCase()}</b>
      {kind === 'openapi' && o.path && <span className="src-path">{o.path}</span>}
      <button type="button" role="switch" className="bc-switch" aria-checked={on} aria-label={`Bật ${o.name}`} onClick={onToggle} />
    </li>
  )
}

/**
 * Hộp "Thêm nguồn API" ba bước (bản vẽ them-api, them-api-loi, dt-them-api): Nguồn, Thao tác, Khoá. `edit` mở thẳng bước Thao tác
 * của nguồn đã có, Lưu gọi setOperations. `save` và `extra` cho Task 11 (thêm nguồn cho công ty kèm phạm vi).
 */
export function AddApiSource(p: {
  kind: 'openapi' | 'graphql'; onClose(): void
  save?: (input: SourceSaveInput) => Promise<{ connectorId: string }>
  extra?: ReactNode
  edit?: { connectorId: string }
}) {
  const rpc = useRpc(); const qc = useQueryClient()
  const { kind, edit } = p
  const [step, setStep] = useState<1 | 2 | 3>(edit ? 2 : 1)
  const [mode, setMode] = useState<'url' | 'text'>('url')
  const [url, setUrl] = useState('')
  const [text, setText] = useState('')
  const [tags, setTags] = useState<string[]>([])
  const [auth, setAuth] = useState<Auth>({ type: 'bearer' })
  const [authShown, setAuthShown] = useState(false)
  const [key, setKey] = useState('')
  const [pv, setPv] = useState<SourcePreviewT | null>(null)
  const [label, setLabel] = useState('')
  const [enabled, setEnabled] = useState<Set<string>>(new Set())
  const [err, setErr] = useState<string | null>(null)
  const [formErr, setFormErr] = useState<string | null>(null)

  const detail = useQuery({ queryKey: ['source', edit?.connectorId], queryFn: () => rpc.sources.get({ connectorId: edit?.connectorId ?? '' }), enabled: !!edit })
  const ops: Op[] = (edit ? detail.data?.operations : pv?.operations) ?? []
  useEffect(() => {
    if (!detail.data) return
    setLabel(detail.data.label); setAuth(detail.data.auth)
    setEnabled(new Set(detail.data.operations.filter((o) => o.enabled).map((o) => o.id)))
  }, [detail.data])

  const source = kind === 'openapi' ? (mode === 'url' ? url.trim() : text.trim()) : url.trim()
  const tooMany = pv?.tooMany ?? null
  const needsKey = !!pv?.needsKey

  const preview = useMutation({
    mutationFn: () => rpc.sources.preview({
      kind, ...(kind === 'openapi' && mode === 'text' ? { text: source } : { url: source }),
      ...(tags.length ? { tags } : {}), ...(authShown && key ? { auth, key } : {}),
    }),
    onSuccess: (r) => {
      setPv(r); setErr(null)
      if (r.tooMany) { setTags([]); return }
      if (r.needsKey) { setAuthShown(true); return }
      setLabel(r.name)
      if (!authShown) setAuth(r.auth)
      setEnabled(new Set(r.operations.filter((o) => o.enabled).map((o) => o.id)))
      setStep(2)
    },
    onError: (e) => setErr(apiErrText(e)),
  })
  const submitSave = useMutation({
    mutationFn: async () => {
      if (edit) { await rpc.sources.setOperations({ connectorId: edit.connectorId, enabled: ops.filter((o) => enabled.has(o.id)).map((o) => o.id) }); return }
      const input: SourceSaveInput = {
        kind, ...(kind === 'openapi' && mode === 'text' ? { text: source } : { url: source }),
        ...(tags.length ? { tags } : {}), label: label.trim(), auth,
        enabled: ops.filter((o) => enabled.has(o.id)).map((o) => o.id),
        ...(auth.type !== 'none' && key ? { key } : {}), ...(pv ? { baseUrl: pv.baseUrl } : {}),
      }
      await (p.save ?? ((i) => rpc.sources.save(i)))(input)
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['connections'] }); if (edit) void qc.invalidateQueries({ queryKey: ['source', edit.connectorId] }); p.onClose() },
    onError: (e) => {
      // Địa chỉ gốc bị chặn là lỗi của tệp mô tả: quay về bước 1 để đổi tệp.
      const m = apiErrText(e)
      if (!edit && m === INTERNAL_BLOCKED) { setFormErr(null); setErr(m); setPv(null); setStep(1); return }
      setFormErr(m)
    },
  })
  const busy = preview.isPending || submitSave.isPending
  const boxRef = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose: p.onClose, busy })
  useEffect(() => { boxRef.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea')?.focus() }, [])

  const none = auth.type === 'none'
  const authOk = auth.type !== 'api_key' || NAME_OK.test(auth.name ?? '')
  const last = none ? 2 : 3
  const edited = () => { setErr(null); setPv(null) }
  const step1Ready = !!source && !err && !busy && (!tooMany || tags.length > 0) && (!needsKey || (!!key && authOk && auth.type !== 'none'))
  const toggle = (id: string) => setEnabled((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const groups = [{ title: 'Đọc', rows: ops.filter((o) => o.kind === 'read') }, { title: 'Ghi', rows: ops.filter((o) => o.kind === 'write') }].filter((g) => g.rows.length > 0)

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    setFormErr(null)
    if (step === 1) { if (step1Ready) preview.mutate() }
    else if (step === 2) { if (!authOk || !label.trim()) return; if (edit || none) submitSave.mutate(); else setStep(3) }
    else if (key) submitSave.mutate()
  }
  const keyInput = (id: string) => <KeyFields basic={auth.type === 'basic'} value={key} id={id} onChange={(v) => { setKey(v); setErr(null) }} />
  const title = 'Thêm nguồn API'
  return (
    <div className="ng-overlay src-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} className="ng kn-dlg src-dlg" role="dialog" aria-modal="true" aria-label={edit ? 'Sửa thao tác' : title}>
        <div className="ng-head">
          <h2>{edit ? 'Sửa thao tác' : title}</h2>
          {!edit && <Steps step={step} last={last} />}
          <button type="button" className="icon-btn" aria-label="Đóng" disabled={busy} onClick={p.onClose}><Icon name="x" /></button>
        </div>
        <form className="kn-form" onSubmit={onSubmit}>
          {step === 1 && (<>
            {kind === 'openapi' ? (<>
              <div className="src-modes">
                <button type="button" className={mode === 'url' ? 'kn-btn on' : 'kn-btn'} aria-pressed={mode === 'url'} onClick={() => { setMode('url'); edited() }}>Dán đường dẫn</button>
                <button type="button" className={mode === 'text' ? 'kn-btn on' : 'kn-btn'} aria-pressed={mode === 'text'} onClick={() => { setMode('text'); edited() }}>Dán nội dung</button>
              </div>
              <div className="field">{mode === 'url'
                ? <input className="mono" aria-label="Đường dẫn tệp mô tả" value={url} placeholder="https://…/openapi.json" spellCheck={false} autoComplete="off"
                  aria-invalid={err ? true : undefined} onChange={(e) => { setUrl(e.target.value); setTags([]); edited() }} />
                : <textarea className="mono" aria-label="Nội dung tệp mô tả" rows={8} value={text} spellCheck={false}
                  aria-invalid={err ? true : undefined} onChange={(e) => { setText(e.target.value); setTags([]); edited() }} />}</div>
            </>) : (
              <div className="field"><input className="mono" aria-label="Endpoint GraphQL" value={url} placeholder="https://…/graphql" spellCheck={false} autoComplete="off"
                aria-invalid={err ? true : undefined} onChange={(e) => { setUrl(e.target.value); edited() }} /></div>
            )}
            {err && <p className="form-error src-err" role="alert"><Icon name="warn" />{err}</p>}
            {tooMany && !err && (
              <fieldset className="src-tags">
                <legend>Tệp có {tooMany.total} thao tác, quá 200. Chọn nhóm để lấy bớt.</legend>
                {tooMany.tags.map((t) => (
                  <label key={t.name} className="ng-pick"><input type="checkbox" checked={tags.includes(t.name)} onChange={() => { setTags((s) => (s.includes(t.name) ? s.filter((x) => x !== t.name) : [...s, t.name])) }} />
                    <span className="ng-name">{`${t.name} (${t.count})`}</span></label>
                ))}
              </fieldset>
            )}
            {needsKey && !err && (<>
              <p className="kn-hint">Endpoint đòi khoá; chọn kiểu đăng nhập và nhập khoá rồi thử lại</p>
              <AuthRow auth={auth} onChange={(a) => { setAuth(a); setKey('') }} />
              {keyInput('src-key1')}
            </>)}
            <div className="kn-end">
              <button type="button" className="kn-btn plain" disabled={busy} onClick={p.onClose}>Huỷ</button>
              <button type="submit" className="kn-btn primary" disabled={!step1Ready}>Tiếp</button>
            </div>
          </>)}

          {step === 2 && (<>
            <div className="field src-name"><input aria-label="Tên nguồn" value={label} maxLength={80} readOnly={!!edit} onChange={(e) => setLabel(e.target.value)} autoComplete="off" /></div>
            {edit && detail.isError && <p className="form-error" role="alert">{apiErrText(detail.error)}</p>}
            {pv && pv.skipped.length > 0 && <p className="kn-hint">{pv.skipped.length} thao tác bị bỏ qua vì không dùng được.</p>}
            <div className="src-table">
              {groups.map((g) => (
                <div key={g.title} className="src-group"><h3>{g.title}</h3>
                  <ul>{g.rows.map((o) => <OpRow key={o.id} o={o} kind={edit ? (detail.data?.kind ?? kind) : kind} on={enabled.has(o.id)} onToggle={() => toggle(o.id)} />)}</ul></div>
              ))}
            </div>
            {!edit && <AuthRow auth={auth} onChange={(a) => { setAuth(a); setKey('') }} />}
            {!edit && p.extra}
            {formErr && <p className="form-error" role="alert">{formErr}</p>}
            <div className="kn-end">
              {!edit && <button type="button" className="kn-btn plain" disabled={busy} onClick={() => { setErr(null); setStep(1) }}>Quay lại</button>}
              <button type="submit" className="kn-btn primary" disabled={busy || !authOk || !label.trim() || (!!edit && !detail.data)}>{edit || none ? 'Lưu' : 'Tiếp'}</button>
            </div>
          </>)}

          {step === 3 && (<>
            {keyInput('src-key3')}
            <p className="kn-hint">{KEY_NOTE}</p>
            {formErr && <p className="form-error" role="alert">{formErr}</p>}
            <div className="kn-end">
              <button type="button" className="kn-btn plain" disabled={busy} onClick={() => setStep(2)}>Quay lại</button>
              <button type="submit" className="kn-btn primary" disabled={busy || !key}>Lưu</button>
            </div>
          </>)}
        </form>
      </div>
    </div>
  )
}
