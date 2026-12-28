import { type ReactNode, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { PluginDiffT } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'
import { connectStartUrl, dayLabel, openConnectWindow, POPUP_BLOCKED, useConnectedListener } from '../lib/connect.ts'
import { useRpc } from '../lib/rpc.ts'
import { openSkill } from '../lib/settings-param.ts'
import '../styles/connections.css'
import '../styles/plugins.css'

const errText = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Không làm được. Thử lại sau.')
/** `https://github.com/owner/repo(.git)` rút thành `owner/repo`. */
const shortRepo = (u: string) => u.replace(/^https?:\/\/(www\.)?github\.com\//i, '').replace(/\.git$/, '').replace(/\/$/, '')

/**
 * Chi tiết plugin (bản vẽ chi-tiet-plugin), trang con của mục Plugin đã cài. Kiểm bản mới → khung khác biệt → Cập nhật đúng commit;
 * skill plugin chỉ đọc, "Nhân bản để sửa" tạo skill cá nhân. `actions` cho Task 11 (Đề xuất lên công ty).
 */
export function PluginDetail(p: { id: string; onBack(): void; actions?: ReactNode; canInstall?: boolean }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const q = useQuery({ queryKey: ['plugins', p.id], queryFn: () => rpc.plugins.get({ id: p.id }) })
  const [diff, setDiff] = useState<PluginDiffT | null>(null)
  const [sure, setSure] = useState(false)
  const [showSkipped, setShowSkipped] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  useConnectedListener(() => { void qc.invalidateQueries({ queryKey: ['plugins', p.id] }) })
  const refresh = () => { for (const k of ['plugins', 'connections', 'skills']) void qc.invalidateQueries({ queryKey: [k] }) }

  const check = useMutation({ mutationFn: () => rpc.plugins.check({ id: p.id }), onSuccess: (r) => { setDiff(r); setNote(null) }, onError: (e) => setNote(errText(e)) })
  const update = useMutation({
    mutationFn: (commitSha: string) => rpc.plugins.update({ id: p.id, commitSha }),
    onSuccess: () => { setDiff(null); setNote(null); refresh() },
    onError: (e) => { setNote(errText(e)); if (typeof e === 'object' && e && (e as { code?: string }).code === 'CONFLICT') setDiff(null) },
  })
  const uninstall = useMutation({ mutationFn: () => rpc.plugins.uninstall({ id: p.id }), onSuccess: () => { refresh(); p.onBack() }, onError: (e) => { setNote(errText(e)); setSure(false) } })
  const clone = useMutation({ mutationFn: (skillId: string) => rpc.plugins.cloneSkill({ skillId }), onSuccess: (r) => { refresh(); openSkill(r.name) }, onError: (e) => setNote(errText(e)) })
  const busy = check.isPending || update.isPending || uninstall.isPending || clone.isPending

  const connect = (connectorId: string) => { setNote(null); if (!openConnectWindow(connectStartUrl(connectorId))) setNote(POPUP_BLOCKED) }
  const d = q.data
  // Đồ cá nhân khi công ty tắt tự cài: không kiểm hay cập nhật (bản mới có thể thêm skill, MCP); vẫn gỡ được.
  const canUpdate = !!d && (d.company || p.canInstall !== false)
  return (
    <section className="kn plg-detail">
      <button type="button" className="plg-back" onClick={p.onBack}>‹ Kết nối</button>
      {q.isError && <p className="form-error" role="alert">{errText(q.error)}</p>}
      {q.isPending && <p className="kn-empty">Đang tải…</p>}
      {d && (<>
        <div className="plg-top">
          <h2>{d.name}</h2>
          {d.canManage && (
            <div className="plg-acts">
              {canUpdate && <button type="button" className="kn-btn" disabled={busy} onClick={() => check.mutate()}><Icon name="restart" />Kiểm bản mới</button>}
              {p.actions}
              {sure ? (<>
                <button type="button" className="kn-act neg" disabled={busy} onClick={() => uninstall.mutate()}>Gỡ hẳn</button>
                <button type="button" className="kn-act" disabled={busy} onClick={() => setSure(false)}>Huỷ</button>
              </>) : <button type="button" className="kn-act neg" disabled={busy} onClick={() => setSure(true)}>Gỡ</button>}
            </div>
          )}
          {!d.canManage && p.actions && <div className="plg-acts">{p.actions}</div>}
          <p className="plg-ver">{`${d.version ? `v${d.version} · ` : ''}${d.commitSha.slice(0, 7)}`}</p>
        </div>
        <dl className="plg-info">
          <div><dt>Repo</dt><dd>{shortRepo(d.repoUrl)}</dd></div>
          <div><dt>Commit</dt><dd className="mono">{d.commitSha.slice(0, 7)}</dd></div>
          {d.version && <div><dt>Phiên bản</dt><dd>{d.version}</dd></div>}
          <div><dt>Người cài</dt><dd>{`${d.installerName} · ${dayLabel(d.createdAt)}`}{d.company && d.scopeText ? ` · ${d.scopeText}` : ''}</dd></div>
        </dl>
        {diff?.upToDate === true && <p className="plg-ok">Đang là bản mới nhất.</p>}
        {canUpdate && diff && diff.upToDate === false && (
          <div className="plg-new">
            <Icon name="restart" />
            <span className="plg-new-t"><b>{diff.version ? `Có bản v${diff.version}` : 'Có bản mới'}</b><span>{`thêm ${diff.added.length} · đổi ${diff.changed.length} · bỏ ${diff.removed.length}`}</span></span>
            <button type="button" className="kn-btn primary lg" disabled={busy} onClick={() => update.mutate(diff.commitSha)}>Cập nhật</button>
          </div>
        )}
        {note && <p className="form-error" role="alert">{note}</p>}
        {d.skills.length > 0 && (
          <div className="kn-card">
            {d.skills.map((s) => (
              <div key={s.id} className="kn-row">
                <span className="kn-ic"><Icon name="book" /></span>
                <span className="kn-text"><span className="kn-name mono">{s.name}</span><span className="kn-sub">Plugin</span></span>
                <button type="button" className="kn-act" disabled={busy} onClick={() => clone.mutate(s.id)}>Nhân bản để sửa</button>
              </div>
            ))}
          </div>
        )}
        {d.sources.length > 0 && (
          <div className="kn-card">
            {d.sources.map((s) => (
              <div key={s.connectorId} className="kn-row">
                <span className="kn-ic"><Icon name="server" /></span>
                <span className="kn-text"><span className="kn-name">{s.label}</span><span className="kn-sub">MCP từ xa</span></span>
                {!s.connected && <button type="button" className="kn-btn" aria-label={`Nối ${s.label}`} onClick={() => connect(s.connectorId)}>Nối</button>}
              </div>
            ))}
          </div>
        )}
        {d.skipped.length > 0 && (
          <div className="plg-skip">
            <button type="button" aria-expanded={showSkipped} onClick={() => setShowSkipped(!showSkipped)}>{`Bỏ qua ${d.skipped.length} mục`}<Icon name="down" /></button>
            {showSkipped && (
              <div className="kn-card">
                {d.skipped.map((s) => (
                  <div key={`${s.path}:${s.reason}`} className="kn-row">
                    <span className="kn-ic"><Icon name="warn" /></span>
                    <span className="kn-text"><span className="plg-name">{s.path}</span><span className="kn-sub">{s.reason}</span></span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </>)}
    </section>
  )
}
