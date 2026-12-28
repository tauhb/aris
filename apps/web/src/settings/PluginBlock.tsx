import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { skillsPath } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { PageTop } from '../pages/PageFrame.tsx'
import '../styles/connections.css'
import '../styles/plugins.css'
import { InstallPlugin } from './InstallPlugin.tsx'
import { PluginDetail } from './PluginDetail.tsx'
import { ProposeAction } from './ProposeAction.tsx'

/** Mục "Plugin đã cài" của trang Skills và Kết nối (GĐ 7 P1): mỗi dòng một plugin, bấm mở chi tiết; Cài plugin ở thanh trên, ẩn khi công ty không cho tự cài. */
export function Plugins() {
  const rpc = useRpc()
  const list = useQuery({ queryKey: ['plugins'], queryFn: () => rpc.plugins.list({}) })
  const conns = useQuery({ queryKey: ['connections'], queryFn: () => rpc.connections.list({}) })
  const canInstall = !!conns.data?.canInstall
  const [adding, setAdding] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const rows = list.data ?? []
  return (<>
    <PageTop title="Plugin đã cài" back={skillsPath()}>
      {canInstall && !open && <button type="button" className="ghost" onClick={() => setAdding(true)}><Icon name="git" />Cài plugin</button>}
    </PageTop>
    <div className="pg-body plg-block">
      {open ? <PluginDetail id={open} onBack={() => setOpen(null)} actions={<ProposeAction id={open} />} canInstall={canInstall} /> : (<>
        {list.isPending && <p className="kn-empty">Đang tải…</p>}
        {list.isSuccess && rows.length === 0 && <p className="kn-empty">Chưa cài plugin nào.</p>}
        {rows.length > 0 && (
          <div className="kn-card">
            {rows.map((r) => (
              <button key={r.id} type="button" className="kn-row plg-row" onClick={() => setOpen(r.id)}>
                <span className="kn-ic"><Icon name="git" /></span>
                <span className="kn-text"><span className="kn-name mono">{r.name}</span>
                  <span className="kn-sub">{`${r.version ? `v${r.version} · ` : ''}${r.commitShort} · ${r.skills} skill${r.sources > 0 ? ` · ${r.sources} nguồn` : ''}${r.company ? ' · của công ty' : ''}`}</span></span>
                <Icon name="chevron" />
              </button>
            ))}
          </div>
        )}
      </>)}
    </div>
    {adding && <InstallPlugin onClose={() => setAdding(false)} />}
  </>)
}
