import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { AppPage } from '@aris/contracts/apps'
import { copyText } from '../chat/text.ts'
import { useRpc } from '../lib/rpc.ts'
import { ago } from './format.ts'
import { onLinkOf } from './VersionStrip.tsx'

const errText = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Không làm được. Thử lại sau.')
const dateOf = (iso: string | null) => { if (!iso) return ''; const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
/** "Đến hết ngày": cuối ngày theo giờ máy người đặt. */
const endOfDay = (ymd: string) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(y!, m! - 1, d!, 23, 59, 59).toISOString() }
export const iframeCode = (url: string) => `<iframe src="${url}" width="100%" height="640" style="border:0"></iframe>`

/** Nút chép có phản hồi tại chỗ. */
function CopyBtn({ text, label, done = 'Đã chép' }: { text: string; label: string; done?: string }) {
  const [ok, setOk] = useState<boolean | null>(null)
  return <button type="button" className="cmp-btn" onClick={() => { copyText(text).then(() => setOk(true), () => setOk(false)) }}>{ok === null ? label : ok ? done : 'Không chép được'}</button>
}

/**
 * Tab Chia sẻ (NC8b; bản vẽ "Chi tiết trang: Chia sẻ"): bốn khối Link công khai, Mật khẩu, Hạn dùng, Nhúng vào website.
 * Mật khẩu chỉ nằm trong state của ô nhập tới khi gửi (gọi trực tiếp, không qua bộ đệm mutation), gửi xong thì xoá.
 * Dòng embed gửi nguyên mảng dòng (kể cả dòng trống) để số dòng lỗi của máy chủ khớp với dòng người dùng thấy.
 */
export function ShareSettings({ page, canControl, onChanged }: { page: AppPage; canControl: boolean; onChanged(p: AppPage): void }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const [needPw, setNeedPw] = useState(page.hasPassword)
  const [pw, setPw] = useState('')
  const [hasExp, setHasExp] = useState(!!page.expiresAt)
  const [date, setDate] = useState(dateOf(page.expiresAt))
  const [embed, setEmbed] = useState(page.embedOrigins.join('\n'))
  const [confirm, setConfirm] = useState<null | 'rotate' | 'revoke'>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const dis = !canControl || busy
  const url = page.publicUrl
  const embedOff = needPw
  const pwShort = needPw && pw !== '' && (pw.length < 8 || pw.length > 128)
  const pwMissing = needPw && !page.hasPassword && pw === ''
  const dateMissing = hasExp && !date

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setErr(null); setSaved(false)
    try { await fn() } catch (e) { setErr(errText(e)) } finally { setBusy(false) }
  }
  const after = (p: AppPage) => { onChanged(p); void qc.invalidateQueries({ queryKey: ['apps'] }) }
  const toggle = (on: boolean) => run(async () => { after((await rpc.apps.setShare({ pageId: page.id, public: on })).page); setConfirm(null) })
  const rotate = () => run(async () => { await rpc.apps.rotateKey({ pageId: page.id }); setConfirm(null); await qc.invalidateQueries({ queryKey: ['app', page.id] }); void qc.invalidateQueries({ queryKey: ['apps'] }) })
  const save = () => run(async () => {
    const lines = embed.trim() === '' ? [] : embed.split('\n')
    const input: Parameters<typeof rpc.apps.setShare>[0] = { pageId: page.id }
    if (!needPw && page.hasPassword) input.password = null
    else if (needPw && pw !== '') input.password = pw
    // Chỉ gửi hạn khi người dùng đổi: trang đã hết hạn mà gửi lại hạn cũ thì máy chủ từ chối, lưu việc khác cũng hỏng.
    const expChanged = hasExp !== !!page.expiresAt || (hasExp && date !== dateOf(page.expiresAt))
    if (expChanged) input.expiresAt = hasExp ? endOfDay(date) : null
    // Có mật khẩu thì không nhúng được: gửi danh sách rỗng để máy chủ và ô nhập khớp nhau.
    input.embedOrigins = embedOff ? [] : lines
    const r = await rpc.apps.setShare(input)
    setPw('')
    setSaved(true)
    after(r.page)
  })
  return (
    <div className="app-share">
      <div className="app-share-bar">
        {!canControl && <p className="muted small">Chỉ chủ bot hoặc quản trị đổi được chia sẻ.</p>}
        {err && <p className="form-error" role="alert">{err}</p>}
        {saved && !err && <p className="app-ok" role="status">Đã lưu thay đổi.</p>}
        {canControl && <button type="button" className="btn-primary" disabled={dis || pwShort || pwMissing || dateMissing} onClick={() => { void save() }}>Lưu thay đổi</button>}
      </div>

      <section className="app-blk" aria-labelledby="as-link">
        <h2 id="as-link">Link công khai</h2>
        <p className="muted">Ai có link đều mở được. Lần đầu bật qua thẻ duyệt bot gửi, hoặc bật tại đây.</p>
        {page.public && url ? (
          <>
            <p className="app-meta">{new Intl.NumberFormat('vi-VN').format(page.viewCount)} lượt xem{page.lastViewedAt ? ` · lần cuối ${ago(page.lastViewedAt)}` : ''}</p>
            <p className="app-meta">{page.expired
              ? <><span className="app-pill warn">Đã hết hạn</span> người xem thấy "Link đã hết hạn"; đổi hạn dùng bên dưới để mở lại.</>
              : <><span className="app-pill pos">Đang bật</span> hiện {page.pinnedVersion != null ? `bản ghim v${page.pinnedVersion}` : `bản mới nhất (v${onLinkOf(page)})`}</>}</p>
            <div className="app-url"><code>{url}</code><CopyBtn text={url} label="Chép" /></div>
            {canControl && (confirm === null ? (
              <div className="app-acts">
                <button type="button" className="cmp-btn" disabled={dis} onClick={() => setConfirm('rotate')}>Đổi link (link cũ ngừng chạy)</button>
                <button type="button" className="cmp-btn danger" disabled={dis} onClick={() => setConfirm('revoke')}>Thu hồi link</button>
              </div>
            ) : (
              <div className="app-confirm" role="alertdialog" aria-label={confirm === 'rotate' ? 'Đổi link' : 'Thu hồi link'}>
                <p>{confirm === 'rotate' ? 'Đổi sang link mới? Link cũ ngừng chạy ngay, ai đang giữ link cũ sẽ không mở được.' : 'Thu hồi link công khai? Link ngừng chạy ngay; trang vẫn còn trong space.'}</p>
                <button type="button" className={confirm === 'revoke' ? 'cmp-btn danger' : 'btn-primary'} disabled={busy} onClick={() => { void (confirm === 'rotate' ? rotate() : toggle(false)) }}>{confirm === 'rotate' ? 'Đổi link' : 'Thu hồi'}</button>
                <button type="button" className="cmp-btn" disabled={busy} onClick={() => setConfirm(null)}>Huỷ</button>
              </div>
            ))}
          </>
        ) : (
          <>
            <p className="app-meta"><span className="app-pill off">Riêng</span> chỉ người trong space xem được</p>
            {canControl && <div className="app-acts"><button type="button" className="btn-primary" disabled={dis} onClick={() => { void toggle(true) }}>Bật link công khai</button></div>}
          </>
        )}
      </section>

      <section className="app-blk" aria-labelledby="as-pw">
        <h2 id="as-pw">Mật khẩu</h2>
        <p className="muted">Trang có mật khẩu không nhúng được vào website.</p>
        <div className="rt-radios">
          <label><input type="radio" name="as-pw" checked={!needPw} disabled={dis} onChange={() => { setNeedPw(false); setPw('') }} />Không cần mật khẩu</label>
          <label><input type="radio" name="as-pw" checked={needPw} disabled={dis} onChange={() => setNeedPw(true)} />Cần mật khẩu</label>
        </div>
        {needPw && (
          <div className="rt-f">
            <label htmlFor="as-pw-in">{page.hasPassword ? 'Mật khẩu mới (bỏ trống để giữ mật khẩu hiện tại)' : 'Mật khẩu (8 đến 128 ký tự)'}</label>
            <input id="as-pw-in" type="password" autoComplete="new-password" value={pw} disabled={dis} maxLength={128} onChange={(e) => setPw(e.target.value)} />
            {pwShort && <p className="form-error">Mật khẩu từ 8 đến 128 ký tự.</p>}
          </div>
        )}
      </section>

      <section className="app-blk" aria-labelledby="as-exp">
        <h2 id="as-exp">Hạn dùng</h2>
        <p className="muted">Quá hạn, người xem thấy "Link đã hết hạn".</p>
        <div className="rt-radios">
          <label><input type="radio" name="as-exp" checked={!hasExp} disabled={dis} onChange={() => setHasExp(false)} />Không hết hạn</label>
          <label><input type="radio" name="as-exp" checked={hasExp} disabled={dis} onChange={() => setHasExp(true)} />Đến hết ngày</label>
        </div>
        {hasExp && (
          <div className="rt-f">
            <label htmlFor="as-date">Ngày hết hạn</label>
            <input id="as-date" type="date" value={date} disabled={dis} onChange={(e) => setDate(e.target.value)} />
          </div>
        )}
      </section>

      <section className="app-blk" aria-labelledby="as-emb">
        <h2 id="as-emb">Nhúng vào website</h2>
        <p className="muted">Chỉ website trong danh sách hiện được trang trong iframe. Bot không sửa được danh sách này.</p>
        <div className="rt-f">
          <label htmlFor="as-emb-in">Website được nhúng, mỗi dòng một địa chỉ</label>
          <textarea id="as-emb-in" className="rt-mono" rows={4} placeholder="https://ten-mien.vn" value={embedOff ? '' : embed} disabled={dis || embedOff} onChange={(e) => setEmbed(e.target.value)} />
        </div>
        {embedOff && <p className="muted small">Đang cần mật khẩu nên không nhúng được.</p>}
        {url && page.public && !embedOff && (
          <div className="app-url"><code>{iframeCode(url)}</code><CopyBtn text={iframeCode(url)} label="Chép mã" /></div>
        )}
      </section>
    </div>
  )
}
