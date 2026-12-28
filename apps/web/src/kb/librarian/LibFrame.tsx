// apps/web/src/kb/librarian/LibFrame.tsx
// NC6b: khung chung của các màn trang wiki: ở trang Kho là PageTop + đường dẫn; ở /admin là adm-head với nút quay lại (như CollectionView / SourceView).
import type { ReactNode } from 'react'
import { Icon } from '../../components/Icon.tsx'
import { kbPath, navigate } from '../../lib/route.ts'
import { PageTop } from '../../pages/PageFrame.tsx'
import type { KbCollection } from '../types.ts'

export type Crumb = { text: string; to?: string }
type Props = { collection: KbCollection; admin: boolean; title: string; /** Dòng phụ dưới tiêu đề (ở /admin: adm-sub). */ sub?: string; back: string; backLabel: string; trail?: Crumb[]; acts?: ReactNode; className?: string; children: ReactNode }

export function LibFrame({ collection: c, admin, title, sub, back, backLabel, trail = [], acts, className = '', children }: Props) {
  if (admin) {
    return (<>
      <div className="adm-head">
        <div>
          <button type="button" className="adm-ghost" onClick={() => navigate(back)}><Icon name="back" />{backLabel}</button>
          <h1 className="adm-h">{title}</h1>
          {sub && <p className="adm-sub">{sub}</p>}
        </div>
        {acts && <div className="kb-adm-acts">{acts}</div>}
      </div>
      <div className={`kb-page kb-adm ${className}`}>{children}</div>
    </>)
  }
  const crumbs: Crumb[] = [{ text: 'Kho kiến thức', to: kbPath() }, { text: c.name, to: kbPath({ collectionId: c.id }) }, ...trail]
  return (<>
    <PageTop title={title} sub={sub} back={back}>{acts}</PageTop>
    <div className={`pg-body kb-page ${className}`}>
      <nav className="kb-crumbs" aria-label="Đường dẫn">
        {crumbs.map((x, i) => {
          const last = i === crumbs.length - 1
          return (<span key={i} className="lib-crumb">
            {i > 0 && <span aria-hidden="true">/</span>}
            {x.to && !last ? <a href={x.to} onClick={(e) => { e.preventDefault(); navigate(x.to!) }}>{x.text}</a> : <span aria-current={last ? 'page' : undefined}>{x.text}</span>}
          </span>)
        })}
      </nav>
      {children}
    </div>
  </>)
}
