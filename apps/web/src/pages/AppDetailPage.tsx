import { useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { AppPage } from '@aris/contracts/apps'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { previewSrc, useAppPage } from '../apps/AppThumb.tsx'
import { AppBridge } from '../apps/AppBridge.tsx'
import { AppWorkflows } from '../apps/AppWorkflows.tsx'
import { ago, fmtKb } from '../apps/format.ts'
import { ShareSettings } from '../apps/ShareSettings.tsx'
import { VersionStrip, versionBy } from '../apps/VersionStrip.tsx'
import { appPath, appsPath, navigate, type AppTab } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { fmtHm } from '../lib/time.ts'
import { PageTop } from './PageFrame.tsx'

const errText = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Không làm được. Thử lại sau.')

/**
 * Chi tiết một trang App (NC8b; bản vẽ "Chi tiết trang"): tab Phiên bản (dải bản, khung xem trước, thông tin bản, khôi phục) và tab Chia sẻ.
 * Nút ghi (khôi phục, ghim, chia sẻ, lưu trữ) chỉ hiện khi người xem điều khiển được bot (bot.canManage); còn lại chỉ đọc.
 */
export function AppDetailPage({ pageId, tab }: { pageId: string; tab: AppTab }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const q = useAppPage(pageId)
  const bots = useQuery({ queryKey: ['bots'], queryFn: () => rpc.bots.list({}) })
  const [sel, setSel] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [arch, setArch] = useState(false)
  const frame = useRef<HTMLIFrameElement>(null)
  const page = q.data?.page
  const bot = bots.data?.find((b) => b.id === page?.botId)
  const canControl = !!bot?.canManage
  const versions = q.data?.versions ?? []
  const latest = page?.latestVersion ?? 0
  const cur = versions.find((v) => v.n === (sel ?? latest)) ?? versions.find((v) => v.n === latest) ?? versions[0]
  const refresh = async () => { await qc.invalidateQueries({ queryKey: ['app', pageId] }); void qc.invalidateQueries({ queryKey: ['apps'] }) }
  const act = async (fn: () => Promise<void>) => { setBusy(true); setErr(null); try { await fn() } catch (e) { setErr(errText(e)) } finally { setBusy(false) } }
  const pin = (n: number | null) => act(async () => { await rpc.apps.pin({ pageId, n }); await refresh() })
  const restore = () => act(async () => { if (!cur) return; const r = await rpc.apps.restore({ pageId, n: cur.n }); await refresh(); setSel(r.version) })
  const archive = () => act(async () => { await rpc.apps.archive({ pageId }); void qc.invalidateQueries({ queryKey: ['apps'] }); navigate(appsPath()) })
  const changed = (p: AppPage) => { qc.setQueryData(['app', pageId], (old: typeof q.data) => (old ? { ...old, page: p } : old)) }

  const writer = cur && page ? versionBy(cur, page.botName) : ''
  const tabLink = (t: AppTab, label: string) => (
    <a href={appPath(pageId, t)} role="tab" aria-selected={tab === t} aria-current={tab === t ? 'page' : undefined} onClick={(e) => { e.preventDefault(); if (tab !== t) navigate(appPath(pageId, t)) }}>{label}</a>
  )
  return (
    <div className="pg app-pg">
      <div className="pg-main">
        <PageTop title={page?.title ?? 'Trang App'} back={appsPath()}
          lead={<a className="app-crumb" href={appsPath()} onClick={(e) => { e.preventDefault(); navigate(appsPath()) }}>Trang App<span aria-hidden="true"> / </span></a>}
          sub={undefined}>
          {page && <span className="app-chip">{bot && <Mascot id={bot.mascot} size={16} />}{page.botName}</span>}
          {page?.public && page.expired && <span className="app-chip">Đã hết hạn</span>}
          {page?.public && !page.expired && page.publicUrl && <a className="cmp-btn" href={page.publicUrl} target="_blank" rel="noopener noreferrer"><Icon name="external" />Mở link công khai</a>}
          {canControl && page && (arch
            ? <span className="app-confirm inline" role="alertdialog" aria-label="Lưu trữ trang">Lưu trữ trang này? Link công khai ngừng chạy.<button type="button" className="cmp-btn danger" disabled={busy} onClick={() => { void archive() }}>Lưu trữ</button><button type="button" className="cmp-btn" onClick={() => setArch(false)}>Huỷ</button></span>
            : <button type="button" className="cmp-btn" disabled={busy} onClick={() => setArch(true)}>Lưu trữ</button>)}
        </PageTop>
        <div className="pg-body app-body">
          {q.isPending && <p className="muted">Đang tải…</p>}
          {q.isError && <p className="form-error" role="alert">{errText(q.error)} <a href={appsPath()} onClick={(e) => { e.preventDefault(); navigate(appsPath()) }}>Về danh sách</a></p>}
          {page && (
            <>
              <nav className="app-tabs" role="tablist" aria-label="Chi tiết trang">{tabLink('versions', 'Phiên bản')}{tabLink('share', 'Chia sẻ')}{tabLink('workflows', 'Quy trình')}</nav>
              {err && !q.isError && <p className="form-error" role="alert">{err}</p>}
              {tab === 'share'
                ? <ShareSettings key={page.id} page={page} canControl={canControl} onChanged={changed} />
                : tab === 'workflows' ? <AppWorkflows key={page.id} page={page} />
                : (
                  <>
                    <VersionStrip page={page} versions={versions} selected={cur?.n ?? latest} onSelect={setSel} canControl={canControl} pending={busy} onPin={(n) => { void pin(n) }} />
                    {/* NC25b: trang gọi quy trình qua khung này (dòng báo kết quả hiện trên khung); bản cũ (không phải bản mới nhất hay bản ghim) không gọi được. */}
                    {cur && <AppBridge frame={frame} page={page} versionId={cur.id} usable={cur.n === latest || cur.n === page.pinnedVersion} />}
                    <div className="app-ver">
                      <div className="app-frame">
                        {cur ? <iframe ref={frame} key={cur.id} src={previewSrc(page.id, cur.id)} title={`Xem trước ${page.title} v${cur.n}`} sandbox="allow-scripts allow-modals" referrerPolicy="no-referrer" /> : <p className="muted">Trang chưa có bản nào.</p>}
                      </div>
                      {cur && (
                        <aside className="app-info" aria-label={`Thông tin v${cur.n}`}>
                          <h2>v{cur.n} · {ago(cur.createdAt)}</h2>
                          <dl>
                            <dt>Người viết</dt><dd>{writer}, lúc {fmtHm(cur.createdAt)}</dd>
                            <dt>Cỡ</dt><dd>{fmtKb(cur.size)}{cur.assetCount > 0 ? ` · ${cur.assetCount} ảnh kèm` : ''}</dd>
                            {cur.restoredFrom != null && <><dt>Khôi phục</dt><dd>Từ v{cur.restoredFrom}</dd></>}
                          </dl>
                          <p className="muted small">Giữ lại 20 bản gần nhất, bản đang ghim không bị xoá.</p>
                          {canControl && (
                            <>
                              <button type="button" className="btn-primary" disabled={busy || cur.n === latest} onClick={() => { void restore() }}>Khôi phục bản này</button>
                              <p className="muted small">Khôi phục tạo bản mới từ bản đang xem; không xoá bản nào.</p>
                            </>
                          )}
                        </aside>
                      )}
                    </div>
                  </>
                )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
