import type { AppPage, AppVersion } from '@aris/contracts/apps'
import { fmtDay } from '../lib/time.ts'

/** Bản đang hiện trên link: bản ghim, chưa ghim thì bản mới nhất. */
export const onLinkOf = (p: Pick<AppPage, 'pinnedVersion' | 'latestVersion'>) => p.pinnedVersion ?? p.latestVersion

/** Câu tiêu đề của dải bản. */
export function stripTitle(p: AppPage): string {
  const on = onLinkOf(p)
  if (!p.public) return `Trang chưa mở link công khai; bản mới nhất là v${p.latestVersion}`
  return on === p.latestVersion ? `Link công khai đang hiện v${on}, bản mới nhất` : `Link công khai đang hiện v${on}; bot vừa viết v${p.latestVersion}`
}

/** Ai viết bản: người dùng thì tên (khôi phục), bot thì tên bot và lượt chat đã viết (8 ký tự đầu id lượt). */
export function versionBy(v: Pick<AppVersion, 'by'>, botName: string): string {
  if (v.by.kind === 'user') return v.by.name || 'Một thành viên'
  return v.by.runId ? `Bot ${botName} · lượt ${v.by.runId.slice(0, 8)}` : `Bot ${botName}`
}

/**
 * Dải phiên bản (NC8b; bản vẽ "Chi tiết trang: Phiên bản"): chấm xám mỗi bản, bản trên link chấm xanh "trên link", bản ghim nhãn "đang ghim",
 * bản mới nhất vòng trắng "mới nhất", bản khôi phục ghi "từ vN"; dưới mỗi bản là ai hay lượt nào viết.
 * Người điều khiển bot: "Ghim bản vN lên link" cho bản đang chọn khi trang công khai và bản đó chưa là bản ghim
 * (ghim cả bản mới nhất để link đứng yên khi bot viết tiếp); "Bỏ ghim" khi có bản ghim.
 */
export function VersionStrip({ page, versions, selected, onSelect, canControl, pending, onPin }: {
  page: AppPage; versions: AppVersion[]; selected: number; onSelect(n: number): void; canControl: boolean; pending: boolean; onPin(n: number | null): void
}) {
  const asc = [...versions].sort((a, b) => a.n - b.n)
  const on = page.public ? onLinkOf(page) : null
  const canPin = canControl && page.public && selected !== page.pinnedVersion && versions.some((v) => v.n === selected)
  return (
    <section className="app-strip" aria-label="Phiên bản">
      <div className="app-strip-h">
        <p>{stripTitle(page)}</p>
        {canPin && <button type="button" className="cmp-btn" disabled={pending} onClick={() => onPin(selected)}>Ghim bản v{selected} lên link</button>}
        {canControl && page.pinnedVersion != null && <button type="button" className="cmp-btn" disabled={pending} onClick={() => onPin(null)}>Bỏ ghim</button>}
      </div>
      <ol className="app-vs">
        {asc.map((v) => {
          const pinned = v.n === page.pinnedVersion
          const tags = [v.n === on ? 'trên link' : null, pinned ? 'đang ghim' : null, v.n === page.latestVersion ? 'mới nhất' : null, v.restoredFrom ? `từ v${v.restoredFrom}` : null].filter(Boolean) as string[]
          const by = versionBy(v, page.botName)
          return (
            <li key={v.id}>
              <button type="button" className={`app-v${v.n === on ? ' on' : ''}${v.n === page.latestVersion ? ' latest' : ''}`} aria-pressed={v.n === selected} aria-label={`v${v.n}${tags.length ? `, ${tags.join(', ')}` : ''}, ${by}`} onClick={() => onSelect(v.n)}>
                <i className="app-dot" aria-hidden="true" />
                <b>v{v.n}</b>
                <small>{tags.length ? tags.join(' · ') : fmtDay(new Date(v.createdAt))}</small>
                <small className="app-v-by">{by}</small>
              </button>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
