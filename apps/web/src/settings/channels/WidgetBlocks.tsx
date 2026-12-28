import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { defaultWidgetConfig, originPatternOk, WIDGET_LIMITS, type WidgetConfig } from '@aris/contracts/widget'
import type { ChannelDetailT } from '@aris/contracts'
import { useRpc } from '../../lib/rpc.ts'
import { useDialogTrap } from '../../lib/useDialogTrap.ts'
import { apiErrText } from '../ApiKeyDialog.tsx'

const MAX_ORIGINS = 20
const FIELD_ORDER = ['name', 'phone', 'email'] as const
const FIELD_LABEL = { name: 'Tên', phone: 'Số điện thoại', email: 'Email' } as const
const CONTACT_MODES = [['off', 'Không hỏi'], ['optional', 'Hỏi, khách bỏ qua được'], ['required', 'Bắt buộc trước khi chat']] as const

/** Mỗi dòng một website: dòng trống bỏ qua; số dòng báo lỗi đếm theo ô nhập (từ 1). */
export function parseOrigins(text: string): { origins: string[]; bad: number[]; tooMany: boolean } {
  const origins: string[] = []; const bad: number[] = []
  text.split('\n').forEach((line, i) => {
    const v = line.trim()
    if (!v) return
    if (originPatternOk(v)) origins.push(v); else bad.push(i + 1)
  })
  return { origins, bad, tooMany: origins.length > MAX_ORIGINS }
}

/** Ô nhiều dòng "Website được nhúng" kèm báo dòng sai; dùng ở hộp nối kênh và chi tiết kênh. */
export function OriginsField({ id, value, onChange, disabled }: { id: string; value: string; onChange(v: string): void; disabled?: boolean }) {
  const p = parseOrigins(value)
  return (
    <div className="field wg-origins">
      <label htmlFor={id}>Website được nhúng</label>
      <p className="hint" id={`${id}-h`}>Mỗi dòng một địa chỉ. Danh sách trống thì không nơi nào nhúng được.</p>
      <textarea id={id} rows={4} spellCheck={false} autoComplete="off" value={value} disabled={disabled} aria-describedby={`${id}-h`} aria-invalid={p.bad.length > 0 || p.tooMany}
        placeholder={'https://an-phat.vn\nhttps://*.an-phat.vn'} onChange={(e) => onChange(e.target.value)} />
      {p.bad.map((n) => <p key={n} className="form-error small" role="status">{`Dòng ${n} chưa đúng. Dùng dạng https://ten-mien.vn, https://*.ten-mien.vn hoặc http://localhost:3000.`}</p>)}
      {p.tooMany && <p className="form-error small" role="status">{`Tối đa ${MAX_ORIGINS} website.`}</p>}
    </div>
  )
}

const embedCode = (base: string, key: string) => `<script src="${base}/w/${key}/loader.js" async></script>`
const clean = (w: WidgetConfig): WidgetConfig => {
  const { subtitle, greeting, ...rest } = w
  return { ...rest, ratings: w.ratings !== false, ...(subtitle?.trim() ? { subtitle: subtitle.trim() } : {}), ...(greeting?.trim() ? { greeting: greeting.trim() } : {}), title: w.title.trim(), quickReplies: w.quickReplies.map((q) => q.trim()).filter(Boolean) }
}

/**
 * Ba khối cài đặt của kênh Website (bản vẽ màn 4) và cột Xem trước: Giao diện, Hỏi thông tin khách, Website được nhúng + mã nhúng.
 * Một nút Lưu cho cả ba khối (updateWidget); Đổi khoá có hộp hỏi lại.
 */
export function WidgetBlocks({ channel }: { channel: ChannelDetailT }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const edit = channel.canEdit
  const base = useMemo(() => channel.widget ?? defaultWidgetConfig(channel.name), [channel.widget, channel.name])
  const [w, setW] = useState<WidgetConfig>(base)
  const [originsText, setOriginsText] = useState((channel.allowedOrigins ?? []).join('\n'))
  const [saved, setSaved] = useState(() => JSON.stringify([clean(base), channel.allowedOrigins ?? []]))
  const [key, setKey] = useState(channel.publicKey ?? '')
  const [err, setErr] = useState<string | null>(null)
  const [ask, setAsk] = useState(false)
  const [copied, setCopied] = useState(false)
  const set = (p: Partial<WidgetConfig>) => { setW({ ...w, ...p }); setErr(null) }

  const parsed = parseOrigins(originsText)
  const cfg = clean(w)
  const valid = !!cfg.title && !parsed.bad.length && !parsed.tooMany
  const dirty = JSON.stringify([cfg, parsed.origins]) !== saved
  const save = useMutation({
    mutationFn: (v: { widget: WidgetConfig; origins: string[] }) => rpc.channels.updateWidget({ channelId: channel.id, ...v }),
    onSuccess: (_, v) => { setSaved(JSON.stringify([v.widget, v.origins])); setErr(null); void qc.invalidateQueries({ queryKey: ['channel', channel.id] }); void qc.invalidateQueries({ queryKey: ['channels'] }) },
    onError: (e) => setErr(apiErrText(e)),
  })
  const rotate = useMutation({
    mutationFn: () => rpc.channels.rotateWidgetKey({ channelId: channel.id }),
    onSuccess: (r) => { setKey(r.publicKey); setAsk(false); setErr(null); void qc.invalidateQueries({ queryKey: ['channel', channel.id] }) },
    onError: (e) => { setAsk(false); setErr(apiErrText(e)) },
  })

  const origin = channel.channelsPublicUrl
  const code = origin && key ? embedCode(origin, key) : null
  const frame = useRef<HTMLIFrameElement>(null)
  const loaded = useRef(false)
  const pushPreview = () => {
    if (!origin || !loaded.current) return
    frame.current?.contentWindow?.postMessage({ type: 'aris:preview', config: cfg }, origin)
  }
  // Mỗi lần đổi ô: gửi lại cấu hình cho khung xem trước (khung chỉ nhận từ cửa sổ cha, không gọi phiên).
  useEffect(pushPreview, [JSON.stringify(cfg), origin]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const on = (e: MessageEvent) => { if (e.source === frame.current?.contentWindow && (e.data as { type?: string } | null)?.type === 'aris:preview-ready') { loaded.current = true; pushPreview() } }
    addEventListener('message', on)
    return () => removeEventListener('message', on)
  })

  const setReply = (i: number, v: string) => set({ quickReplies: w.quickReplies.map((q, j) => (j === i ? v : q)) })
  const toggleField = (f: (typeof FIELD_ORDER)[number]) => set({ contactFields: FIELD_ORDER.filter((x) => (x === f ? !w.contactFields.includes(f) : w.contactFields.includes(x))) })
  const copy = () => { void navigator.clipboard?.writeText(code!); setCopied(true); setTimeout(() => setCopied(false), 2000) }

  return (
    <div className="wg-grid">
      <div className="wg-main">
        <div className="wg-bar">
          {err && <p className="form-error small" role="alert">{err}</p>}
          <button type="button" className="btn-primary" disabled={!edit || !valid || !dirty || save.isPending} onClick={() => { setErr(null); save.mutate({ widget: cfg, origins: parsed.origins }) }}>Lưu</button>
        </div>
        <div className="block ch-block wg-block">
          <h3>Giao diện</h3>
          <div className="field"><label htmlFor="wg-title">Tiêu đề</label><input id="wg-title" value={w.title} maxLength={60} disabled={!edit} onChange={(e) => set({ title: e.target.value })} /></div>
          <div className="field"><label htmlFor="wg-sub">Phụ đề</label><input id="wg-sub" value={w.subtitle ?? ''} maxLength={80} disabled={!edit} onChange={(e) => set({ subtitle: e.target.value })} /></div>
          <div className="field"><label htmlFor="wg-greet">Lời chào</label>
            <textarea id="wg-greet" rows={2} value={w.greeting ?? ''} maxLength={300} disabled={!edit} aria-describedby="wg-greet-h" onChange={(e) => set({ greeting: e.target.value })} />
            <p className="hint" id="wg-greet-h">Khung tự hiện, không gửi cho model.</p></div>
          <div className="field"><span className="wg-label" id="wg-qr">{`Câu gợi ý · ${w.quickReplies.length} trên ${WIDGET_LIMITS.quickRepliesMax}`}</span>
            <div className="wg-replies" role="group" aria-labelledby="wg-qr">
              {w.quickReplies.map((q, i) => (
                <div key={i} className="wg-reply">
                  <input aria-label={`Câu gợi ý ${i + 1}`} value={q} maxLength={WIDGET_LIMITS.quickReplyMax} disabled={!edit} onChange={(e) => setReply(i, e.target.value)} />
                  {edit && <button type="button" className="icon-btn" aria-label={`Bỏ câu ${i + 1}`} onClick={() => set({ quickReplies: w.quickReplies.filter((_, j) => j !== i) })}>×</button>}
                </div>
              ))}
              {edit && w.quickReplies.length < WIDGET_LIMITS.quickRepliesMax && <button type="button" className="kn-btn sm" onClick={() => set({ quickReplies: [...w.quickReplies, ''] })}>Thêm câu</button>}
            </div></div>
          <div className="wg-row">
            <div className="field"><label htmlFor="wg-accent">Màu nhấn</label>
              <span className="wg-accent"><input id="wg-accent" type="color" value={w.accent} disabled={!edit} onChange={(e) => set({ accent: e.target.value })} /><code>{w.accent}</code></span></div>
            <div className="field"><span className="wg-label" id="wg-pos">Vị trí</span>
              <fieldset className="seg" aria-labelledby="wg-pos">
                {([['left', 'Góc trái'], ['right', 'Góc phải']] as const).map(([p, label]) => <button key={p} type="button" aria-pressed={w.position === p} disabled={!edit} onClick={() => set({ position: p })}>{label}</button>)}
              </fieldset></div>
          </div>
        </div>

        <div className="block ch-block wg-block">
          <h3>Hỏi thông tin khách</h3>
          <fieldset className="seg wg-seg" aria-label="Hỏi thông tin khách">
            {CONTACT_MODES.map(([m, label]) => <button key={m} type="button" aria-pressed={w.contactForm === m} disabled={!edit} onClick={() => set({ contactForm: m })}>{label}</button>)}
          </fieldset>
          {w.contactForm !== 'off' && (
            <div className="wg-checks" role="group" aria-label="Thông tin cần hỏi">
              {FIELD_ORDER.map((f) => <label key={f}><input type="checkbox" checked={w.contactFields.includes(f)} disabled={!edit} onChange={() => toggleField(f)} />{FIELD_LABEL[f]}</label>)}
            </div>
          )}
          <div className="switch-row ch-line">
            <span className="t" id="wg-files">Cho khách gửi ảnh và tệp, tối đa 10 MB</span>
            <input type="checkbox" className="switch" role="switch" aria-labelledby="wg-files" checked={w.allowFiles} aria-checked={w.allowFiles} disabled={!edit} onChange={(e) => set({ allowFiles: e.target.checked })} />
          </div>
          <div className="switch-row ch-line">
            <span className="t" id="wg-ratings">Cho khách đánh giá câu trả lời</span>
            <input type="checkbox" className="switch" role="switch" aria-labelledby="wg-ratings" checked={w.ratings !== false} aria-checked={w.ratings !== false} disabled={!edit} onChange={(e) => set({ ratings: e.target.checked })} />
          </div>
        </div>

        <div className="block ch-block wg-block">
          <h3>Website được nhúng</h3>
          <OriginsField id="wg-origins" value={originsText} onChange={(v) => { setOriginsText(v); setErr(null) }} disabled={!edit} />
          {code
            ? <div className="wg-embed">
                <code className="wg-code">{code}</code>
                <div className="wg-embed-acts">
                  <button type="button" className="kn-btn sm" onClick={copy}>{copied ? 'Đã chép' : 'Chép mã'}</button>
                  {edit && <button type="button" className="kn-btn sm" onClick={() => setAsk(true)}>Đổi khoá</button>}
                </div>
              </div>
            : <p className="hint">Máy chủ chưa đặt ARIS_CHANNELS_PUBLIC_URL nên chưa có mã nhúng. Nhờ quản trị đặt biến này cho dịch vụ kênh.</p>}
        </div>
        <p className="hint wg-more">Người trực, giờ làm việc, giới hạn, chuyển người, Kho kiến thức: các khối sẵn có của kênh, bên dưới.</p>
      </div>

      <aside className="wg-preview" aria-label="Xem trước">
        <h3>Xem trước, đổi theo từng ô</h3>
        {origin && key
          ? <iframe ref={frame} title="Xem trước khung chat" src={`${origin}/w/${key}/frame?preview=1`} onLoad={() => { loaded.current = true; pushPreview() }} />
          : <p className="hint">Chưa có địa chỉ công khai của dịch vụ kênh nên chưa xem trước được.</p>}
      </aside>

      {ask && <RotateDialog busy={rotate.isPending} onClose={() => setAsk(false)} onOk={() => rotate.mutate()} />}
    </div>
  )
}

function RotateDialog({ busy, onClose, onOk }: { busy: boolean; onClose(): void; onOk(): void }) {
  const ref = useRef<HTMLDivElement>(null)
  useDialogTrap(ref, { onClose, busy })
  return (
    <div className="ng-overlay"><div ref={ref} className="ng kn-dlg" role="alertdialog" aria-modal="true" aria-labelledby="wg-rot-h">
      <div className="ng-head"><h2 id="wg-rot-h">Đổi khoá mã nhúng?</h2></div>
      <p className="kn-note">Mã nhúng cũ ngừng chạy ngay. Bạn cần dán mã mới vào từng website.</p>
      <div className="kn-end"><button type="button" className="kn-btn" onClick={onClose}>Huỷ</button><button type="button" className="kn-btn primary" disabled={busy} onClick={onOk}>Đổi khoá</button></div>
    </div></div>
  )
}
