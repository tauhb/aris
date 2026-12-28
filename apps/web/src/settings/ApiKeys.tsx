// NC11: Cài đặt → Khoá API (bản vẽ khung 1–4, 6). Khoá cá nhân theo space, ba mức; hiện khoá một lần kèm đoạn mẫu curl, Claude Desktop, CLI.
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ApiKeyItemT } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { fmtListTime } from '../lib/time.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { needsReauth, ReauthDialog } from './ReauthDialog.tsx'

type Level = 'read' | 'run' | 'manage'
const LEVELS: Array<[Level, string, string]> = [
  ['read', 'Chỉ đọc', 'Xem bot, kênh, hội thoại, tìm transcript, xem việc.'],
  ['run', 'Chạy bot', 'Thêm: giao việc cho bot, theo dõi, chờ xong, ngắt lượt.'],
  ['manage', 'Quản lý', 'Thêm: tạo và sửa bot, sửa kênh, việc, áp đội từ file.'],
]
const levelName = (l: string) => LEVELS.find(([k]) => k === l)?.[1] ?? l
const statusText = (k: ApiKeyItemT) =>
  k.status === 'revoked' ? `Đã thu hồi${k.revokedAt ? ` ${fmtListTime(new Date(k.revokedAt))}` : ''}`
    : k.status === 'expired' ? 'Đã hết hạn'
      : k.status === 'orphaned' ? 'Mất hiệu lực: người tạo đã rời space'
        : k.expiresAt ? `Còn ${Math.max(0, Math.ceil((+new Date(k.expiresAt) - Date.now()) / 86_400_000))} ngày` : 'Không hạn'

/** Hộp thoại: nền mờ, bẫy focus, Esc đóng, trả focus khi đóng. */
function Modal({ label, busy = false, dismissable = true, onClose, children }: { label: string; busy?: boolean; /** false: Esc và bấm nền không đóng (hộp hiện khoá một lần). */ dismissable?: boolean; onClose(): void; children: ReactNode }) {
  const boxRef = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy: busy || !dismissable })
  useEffect(() => { boxRef.current?.querySelector<HTMLElement>('input, button.ak-focus')?.focus() }, [])
  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} className="ng ak-dlg" role="dialog" aria-modal="true" aria-label={label}>{children}</div>
    </div>
  )
}

function KeyTable({ rows, withOwner, onRevoke }: { rows: ApiKeyItemT[]; withOwner: boolean; onRevoke(k: ApiKeyItemT): void }) {
  return (
    <div className="ak-table-wrap">
      <table className="ak-table">
        <thead><tr>{withOwner && <th>Người tạo</th>}<th>Tên</th>{!withOwner && <th>Space</th>}<th>Mức</th><th>Dùng lần cuối</th><th>Hạn</th><th><span className="ak-sr">Thao tác</span></th></tr></thead>
        <tbody>{rows.map((k) => (
          <tr key={k.id} className={k.status === 'active' ? '' : 'ak-off'}>
            {withOwner && <td>{k.userName}</td>}
            <td><b>{k.name}</b><code>aris_{k.prefix}…</code></td>
            {!withOwner && <td>{k.spaceName}</td>}
            <td><span className={`ak-level ak-${k.level}`}>{levelName(k.level)}</span></td>
            <td>{k.lastUsedAt ? fmtListTime(new Date(k.lastUsedAt)) : 'Chưa dùng'}</td>
            <td>{statusText(k)}</td>
            <td>{k.status === 'active' && <button type="button" className="cmp-btn sm" aria-label={`Thu hồi khoá ${k.name}`} onClick={() => onRevoke(k)}>Thu hồi</button>}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  )
}

function Snippets({ apiKey }: { apiKey: string }) {
  const [tab, setTab] = useState<'curl' | 'desktop' | 'cli'>('desktop')
  const url = location.origin
  const text = tab === 'curl'
    ? `curl -N ${url}/v1/bots/<botId>/runs \\\n  -H "Authorization: Bearer ${apiKey}" \\\n  -H "Accept: text/event-stream" \\\n  -H "Content-Type: application/json" \\\n  -d '{"input":"Báo giá đơn #4821"}'`
    : tab === 'desktop'
      ? JSON.stringify({ mcpServers: { aris: { command: 'node', args: ['/đường/dẫn/aris.mjs', 'mcp'], env: { ARIS_URL: url, ARIS_API_KEY: apiKey } } } }, null, 2)
      : `export ARIS_URL=${url}\nexport ARIS_API_KEY=${apiKey}\nnode aris.mjs run "<tên bot>" "Báo giá đơn #4821"`
  return (
    <div className="ak-snip">
      <div role="tablist" aria-label="Cách dùng" className="ak-tabs">
        {([['curl', 'curl'], ['desktop', 'Claude Desktop'], ['cli', 'CLI']] as const).map(([k, l]) => <button type="button" role="tab" key={k} aria-selected={tab === k} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      <pre className="ak-pre">{text}</pre>
    </div>
  )
}

function CreateDialog({ spaces, onClose, onCreated }: { spaces: Array<{ id: string; name: string }>; onClose(): void; onCreated(key: string, item: ApiKeyItemT): void }) {
  const rpc = useRpc()
  const [name, setName] = useState(''); const [pickedSpace, setPickedSpace] = useState('')
  const spaceId = pickedSpace || spaces[0]?.id || '' // spaces tải muộn thì lấy space đầu khi có
  const [level, setLevel] = useState<Level>('run'); const [days, setDays] = useState<'30' | '90' | '365' | 'none'>('90')
  const [reauth, setReauth] = useState(false)
  const create = useMutation({
    mutationFn: () => rpc.apiKeys.create({ name: name.trim(), spaceId, level, expiresInDays: days === 'none' ? null : (Number(days) as 30 | 90 | 365) }),
    gcTime: 0, // khoá thật không nằm lại trong MutationCache
    onSuccess: (r) => { onCreated(r.key, r.item); create.reset() },
    onError: (e) => { if (needsReauth(e)) setReauth(true) },
  })
  // Hộp xác nhận danh tính thay chỗ hộp tạo (không chồng hai bẫy focus); form giữ nguyên giá trị.
  if (reauth) return <ReauthDialog action="tạo" name="khoá API" onCancel={() => setReauth(false)} onDone={() => { setReauth(false); create.mutate() }} />
  const err = create.error && !needsReauth(create.error) ? (create.error as Error).message : null
  return (
    <Modal label="Tạo khoá API" busy={create.isPending} onClose={onClose}>
      <div className="ng-head"><h2>Tạo khoá API</h2><button type="button" className="icon-btn" aria-label="Đóng" disabled={create.isPending} onClick={onClose}><Icon name="x" /></button></div>
      <form className="ak-form" onSubmit={(e) => { e.preventDefault(); if (name.trim() && spaceId && !create.isPending) create.mutate() }}>
        <div className="field"><label htmlFor="ak-name">Tên khoá</label><input id="ak-name" value={name} maxLength={60} autoComplete="off" onChange={(e) => setName(e.target.value)} /><span className="hint">Đặt theo nơi dùng khoá, để sau này biết thu hồi cái nào.</span></div>
        <div className="field"><label htmlFor="ak-space">Space</label><select id="ak-space" value={spaceId} onChange={(e) => setPickedSpace(e.target.value)}>{spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
        <fieldset className="ak-levels"><legend>Mức quyền</legend>{LEVELS.map(([k, l, d]) => (
          <label key={k} className={level === k ? 'on' : ''}><input type="radio" name="ak-level" checked={level === k} onChange={() => setLevel(k)} /><span><b>{l}</b><small>{d}</small></span></label>
        ))}</fieldset>
        <div className="field"><label htmlFor="ak-days">Hạn dùng</label><select id="ak-days" value={days} onChange={(e) => setDays(e.target.value as typeof days)}><option value="30">30 ngày</option><option value="90">90 ngày</option><option value="365">365 ngày</option><option value="none">Không hạn</option></select></div>
        <p className="ak-note">Mọi mức đều không duyệt, không xoá, không đổi cài đặt, không xem bí mật và không đụng máy tính. Bước cần duyệt sẽ chờ anh duyệt trên web.</p>
        {err && <p className="form-error" role="alert">{err}</p>}
        <div className="ak-end"><button type="button" className="cmp-btn" disabled={create.isPending} onClick={onClose}>Huỷ</button><button type="submit" className="btn-primary" disabled={!name.trim() || !spaceId || create.isPending}>Tạo khoá</button></div>
      </form>
    </Modal>
  )
}

/** Cài đặt → Khoá API: khoá của anh, và (admin space) mọi khoá trong space. */
export function ApiKeys() {
  const rpc = useRpc(); const qc = useQueryClient()
  const spaces = useQuery({ queryKey: ['spaces'], queryFn: () => rpc.spaces.list() })
  const mine = useQuery({ queryKey: ['api-keys'], queryFn: () => rpc.apiKeys.list({}) })
  const adminSpaces = (spaces.data ?? []).filter((s) => s.role === 'owner' || s.role === 'admin')
  const [tab, setTab] = useState<'mine' | 'space'>('mine')
  const [spaceId, setSpaceId] = useState<string | null>(null)
  const sid = spaceId ?? adminSpaces[0]?.id ?? null
  const all = useQuery({ queryKey: ['api-keys-space', sid], queryFn: () => rpc.apiKeys.listSpace({ spaceId: sid! }), enabled: tab === 'space' && !!sid })
  const [creating, setCreating] = useState(false)
  const [fresh, setFresh] = useState<{ key: string; item: ApiKeyItemT } | null>(null)
  const [revoking, setRevoking] = useState<ApiKeyItemT | null>(null)
  const [copied, setCopied] = useState(false)
  const revoke = useMutation({
    mutationFn: (id: string) => rpc.apiKeys.revoke({ id }),
    onSuccess: () => { setRevoking(null); void qc.invalidateQueries({ queryKey: ['api-keys'] }); void qc.invalidateQueries({ queryKey: ['api-keys-space'] }) },
  })
  const rows = mine.data ?? []
  return (
    <section className="ak" aria-labelledby="ak-h">
      <header className="ak-head">
        <div><h2 id="ak-h">Khoá API</h2><p className="sum">Cho script, CI và Claude Desktop điều khiển aris thay anh, trong một space. Khoá làm được đúng những gì anh làm được, không duyệt, không xoá, không đổi cài đặt.</p></div>
        {rows.length > 0 && <button type="button" className="btn-primary" onClick={() => setCreating(true)}><Icon name="plus" />Tạo khoá</button>}
      </header>
      {adminSpaces.length > 0 && (
        <div role="tablist" aria-label="Phạm vi" className="ak-tabs">
          <button type="button" role="tab" aria-selected={tab === 'mine'} onClick={() => setTab('mine')}>Khoá của anh</button>
          <button type="button" role="tab" aria-selected={tab === 'space'} onClick={() => setTab('space')}>Mọi khoá trong space</button>
        </div>
      )}
      {tab === 'mine' && (mine.isPending ? <p className="kn-empty">Đang tải…</p> : mine.isSuccess && rows.length === 0 ? (
        <div className="ak-empty"><h3>Anh chưa có khoá API</h3><p className="sum">Tạo khoá để giao việc cho bot từ script, CI, Zapier, hoặc dùng aris ngay trong Claude Desktop và Cursor.</p><button type="button" className="btn-primary" onClick={() => setCreating(true)}>Tạo khoá đầu tiên</button></div>
      ) : <KeyTable rows={rows} withOwner={false} onRevoke={setRevoking} />)}
      {tab === 'space' && (<>
        {adminSpaces.length > 1 && <div className="field"><label htmlFor="ak-sp">Space</label><select id="ak-sp" value={sid ?? ''} onChange={(e) => setSpaceId(e.target.value)}>{adminSpaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>}
        <p className="sum">Thu hồi có hiệu lực ngay ở lần gọi kế tiếp.</p>
        {all.isLoading ? <p className="kn-empty">Đang tải…</p> : <KeyTable rows={all.data ?? []} withOwner onRevoke={setRevoking} />}
      </>)}
      <div className="ak-cli">
        <span><b>CLI và MCP cho Claude Desktop, Cursor</b><small>Một tệp aris.mjs, cần Node 22. Chạy <code>aris run</code> trong CI hoặc <code>aris mcp</code> cho Claude Desktop.</small></span>
        <a className="cmp-btn" href="/api/cli/aris.mjs" download>Tải aris.mjs</a>
        <a className="ak-doc" href="/v1/openapi.json" target="_blank" rel="noreferrer">Tài liệu API</a>
      </div>
      {creating && <CreateDialog spaces={spaces.data ?? []} onClose={() => setCreating(false)} onCreated={(key, item) => { setCreating(false); setCopied(false); setFresh({ key, item }); void qc.invalidateQueries({ queryKey: ['api-keys'] }) }} />}
      {fresh && (
        <Modal label="Khoá API mới" dismissable={false} onClose={() => setFresh(null)}>
          <div className="ng-head"><h2>Đã tạo khoá “{fresh.item.name}”</h2></div>
          <p className="sum">{fresh.item.spaceName} · {levelName(fresh.item.level)}</p>
          <div className="field"><label htmlFor="ak-key">Khoá API</label>
            <span className="ak-copy"><input id="ak-key" className="mono" readOnly value={fresh.key} onFocus={(e) => e.currentTarget.select()} />
              <button type="button" className="btn-primary" onClick={() => { void navigator.clipboard?.writeText(fresh.key); setCopied(true) }}>{copied ? 'Đã chép' : 'Chép'}</button></span></div>
          <p className="ak-warn">Khoá chỉ hiện một lần. Lưu vào trình quản lý mật khẩu hoặc biến bí mật của CI ngay bây giờ. Mất thì tạo khoá mới và thu hồi khoá này.</p>
          <Snippets apiKey={fresh.key} />
          <div className="ak-end"><button type="button" className="cmp-btn ak-focus" onClick={() => setFresh(null)}>Xong, anh đã lưu khoá</button></div>
        </Modal>
      )}
      {revoking && (
        <Modal label={`Thu hồi khoá ${revoking.name}`} busy={revoke.isPending} onClose={() => setRevoking(null)}>
          <div className="ng-head"><h2>Thu hồi khoá “{revoking.name}”?</h2></div>
          <p>Mọi script, CI hay Claude Desktop đang dùng <code>aris_{revoking.prefix}…</code> sẽ bị từ chối ngay ở lần gọi kế tiếp. Lượt đang chạy vẫn chạy nốt. Không hoàn tác được.</p>
          {revoke.error && <p className="form-error" role="alert">{(revoke.error as Error).message}</p>}
          <div className="ak-end"><button type="button" className="cmp-btn ak-focus" disabled={revoke.isPending} onClick={() => setRevoking(null)}>Huỷ</button><button type="button" className="cmp-btn danger" disabled={revoke.isPending} onClick={() => revoke.mutate(revoking.id)}>Thu hồi</button></div>
        </Modal>
      )}
    </section>
  )
}
