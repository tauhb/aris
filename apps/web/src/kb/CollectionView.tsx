import { type ReactNode, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { kbPath, navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { Icon } from '../components/Icon.tsx'
import { PageTop } from '../pages/PageFrame.tsx'
import { AddSource } from './AddSource.tsx'
import { CollectionForm } from './CollectionForm.tsx'
import { Confirm } from './Confirm.tsx'
import { SourceTable } from './SourceTable.tsx'
import { errText, type KbCollection } from './types.ts'

/** Đường dẫn "Kho kiến thức / <bộ> [/ Nguồn]" ở đầu vùng nội dung; các mục trước mục cuối là link. */
export function KbCrumbs({ collection, source = false }: { collection: KbCollection; source?: boolean }) {
  const link = (href: string, text: string) => <a href={href} onClick={(e) => { e.preventDefault(); navigate(href) }}>{text}</a>
  return (
    <nav className="kb-crumbs" aria-label="Đường dẫn">
      {link(kbPath(), 'Kho kiến thức')}
      <span aria-hidden="true">/</span>
      {source ? link(kbPath({ collectionId: collection.id }), collection.name) : <span aria-current="page">{collection.name}</span>}
      {source && <><span aria-hidden="true">/</span><span aria-current="page">Nguồn</span></>}
    </nav>
  )
}

/**
 * Chi tiết một bộ (bản vẽ "2. Chi tiết bộ + Thêm nguồn", "8b. Điện thoại: Chi tiết bộ"): đường dẫn, tên, pill khách, mô tả;
 * "Sửa bộ" (bộ space, canEdit), "Xoá bộ" (canArchive, có xác nhận), "Thêm nguồn" (canEdit); bốn tab: Nguồn, Trang wiki, Bot dùng bộ này, Thủ thư.
 * Bộ công ty với người không phải quản trị là chỉ đọc: không có nút nào sửa được.
 */
export function CollectionView({ collection: c, spaceId, admin, initialTab }: {
  collection: KbCollection; spaceId?: string
  /** NC6b: tab mở sẵn theo đường dẫn. */
  initialTab?: 'pages' | 'librarian'
  /** Trang quản trị (bộ công ty): đầu trang riêng với nút quay lại và thao tác của quản trị, không có đường dẫn Kho, không có "Sửa bộ" / "Xoá bộ" ở đây. */
  admin?: { onBack(): void; actions: ReactNode; sourcePath(sourceId: string): string }
}) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState(false)
  // Chế độ quản trị không có "Xoá bộ" ở đây (OrgKnowledge tự lo), nên trạng thái này chỉ dùng ở trang Kho.
  const [archiving, setArchiving] = useState(false)
  const archive = useMutation({
    mutationFn: () => rpc.kb.archive({ id: c.id }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['kb-list'] }); navigate(kbPath()) },
  })
  const canEditMeta = c.canEdit && c.scope === 'space' && !!c.spaceId
  const addBtn = c.canEdit && <button type="button" className="btn-primary" aria-expanded={adding} onClick={() => setAdding((v) => !v)}>Thêm nguồn</button>
  return (<>
    {admin ? (
      <div className="adm-head">
        <div>
          <button type="button" className="adm-ghost" onClick={admin.onBack}><Icon name="back" />Kho kiến thức công ty</button>
          <h1 className="adm-h">{c.name}</h1>
        </div>
        <div className="kb-adm-acts">{admin.actions}{addBtn}</div>
      </div>
    ) : (
      <PageTop title={c.name} back={kbPath()}>
        {canEditMeta && <button type="button" className="cmp-btn sm" onClick={() => setEditing(true)}>Sửa bộ</button>}
        {c.canArchive && <button type="button" className="cmp-btn sm danger" onClick={() => { archive.reset(); setArchiving(true) }}>Xoá bộ</button>}
        {addBtn}
      </PageTop>
    )}
    <div className={admin ? 'kb-page kb-col kb-adm' : 'pg-body kb-page kb-col'}>
      {!admin && <KbCrumbs collection={c} />}
      <div className="kb-meta">
        {c.scope === 'org' && <span className="tag">Của công ty</span>}
        {!c.canEdit && <span className="tag">Chỉ đọc</span>}
        {c.forGuests && <span className="kb-pill">Dành cho khách</span>}
        {c.forGuests && <span className="tag">{c.showSourcesToGuests ? 'Hiện nguồn cho khách' : 'Ẩn nguồn với khách'}</span>}
      </div>
      {c.description && <p className="kb-desc">{c.description}</p>}
      {adding && <AddSource collectionId={c.id} forGuests={c.forGuests} onClose={() => setAdding(false)} />}
      <SourceTable collection={c} spaceId={c.spaceId ?? spaceId} sourcePath={admin?.sourcePath} initialTab={initialTab} admin={!!admin} />
    </div>
    {editing && c.spaceId && <CollectionForm spaceId={c.spaceId} collection={c} onClose={() => setEditing(false)} onDone={() => setEditing(false)} />}
    {!admin && archiving && (
      <Confirm title={`Xoá bộ "${c.name}"?`} body={`${c.sources} nguồn và ${c.chunks} đoạn sẽ bị xoá hẳn sau 30 ngày. Bot đang dùng bộ này sẽ không tìm được nữa.`}
        busy={archive.isPending} error={archive.error ? errText(archive.error) : null} onOk={() => archive.mutate()} onClose={() => setArchiving(false)} />
    )}
  </>)
}
