import { Icon } from '../components/Icon.tsx'
import { kbPath } from '../lib/route.ts'
import { ColGroup, ColRow } from '../pages/PageFrame.tsx'
import { factsChip, type KbCollection } from './types.ts'

/** Khoá "Chỉ đọc" của bộ công ty: người trong phạm vi xem và gán cho bot, chỉ quản trị sửa nguồn. */
function ReadOnlyLock() {
  return (
    <svg className="i kb-lock" viewBox="0 0 24 24" role="img" aria-label="Chỉ đọc">
      <rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </svg>
  )
}

/** Dòng phụ của một bộ: số nguồn, số đoạn, số đang xử lý (màu nhấn), số lỗi (màu lỗi). */
function Counts({ c }: { c: KbCollection }) {
  return (
    <span className="num">
      {`${c.sources} nguồn · ${c.chunks} đoạn`}
      {c.processing > 0 && <span className="kb-busy">{` · ${c.processing} đang xử lý`}</span>}
      {c.errors > 0 && <span className="kb-err">{` · ${c.errors} lỗi`}</span>}
    </span>
  )
}

/** Nhãn "Độ phủ x/y" và "N lỗ hổng mở" dưới dòng đếm; không có gì thì không vẽ. */
function Chips({ c }: { c: KbCollection }) {
  const f = factsChip(c.facts)
  if (!f && !c.openGaps) return null
  return (
    <span className="kb-row-chips">
      {f && <span className={f.cls ? `tag ${f.cls}` : 'tag'}>{f.text}</span>}
      {c.openGaps > 0 && <span className="tag warn">{`${c.openGaps} lỗ hổng mở`}</span>}
    </span>
  )
}

/**
 * Cột danh sách bộ (bản vẽ "1. Trang Kho kiến thức", "8a. Điện thoại: Kho"): nhóm "Của space này" và "Của công ty" (có khoá Chỉ đọc).
 * Mỗi nhóm là role="group" có tên để trình đọc màn hình đọc được ranh giới nhóm.
 */
export function CollectionList({ rows, spaceId, current }: { rows: KbCollection[]; spaceId: string | undefined; current: string | null }) {
  const mine = rows.filter((c) => c.scope === 'space' && c.spaceId === spaceId)
  const org = rows.filter((c) => c.scope === 'org')
  const row = (c: KbCollection) => (
    <ColRow key={c.id} href={kbPath({ collectionId: c.id })} current={c.id === current} name={c.name} sub={<><Counts c={c} /><Chips c={c} /></>}
      lead={c.scope === 'org' ? <ReadOnlyLock /> : <Icon name="library" />}
      end={c.forGuests ? <span className="kb-pill">Dành cho khách</span> : undefined} />
  )
  return (<>
    {mine.length > 0 && <div role="group" aria-label="Của space này"><ColGroup title="Của space này">{mine.map(row)}</ColGroup></div>}
    {org.length > 0 && <div role="group" aria-label="Của công ty"><ColGroup title="Của công ty">{org.map(row)}</ColGroup></div>}
  </>)
}
