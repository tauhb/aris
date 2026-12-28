import { useId, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { adminKbPath, navigate, useRoute } from '../lib/route.ts'
import { CollectionView } from '../kb/CollectionView.tsx'
import { SourceView } from '../kb/SourceView.tsx'
import { Confirm } from '../kb/Confirm.tsx'
import { PageEdit } from '../kb/librarian/PageEdit.tsx'
import { PageHistory } from '../kb/librarian/PageHistory.tsx'
import { PageView } from '../kb/librarian/PageView.tsx'
import { ProposalView } from '../kb/librarian/ProposalView.tsx'
import { ReviewView } from '../kb/librarian/ReviewView.tsx'
import { errText, type KbCollection } from '../kb/types.ts'
import { Dialog } from './SkillReview.tsx'
import { type Dept, LIVE_MS, type OrgScope, type SpaceItem, dm, num } from './util.ts'

const KEY = ['admin', 'kb']
type Mode = 'all' | 'pick' | null

/** "Toàn công ty", hay tên phòng ban và space của phạm vi (như bản vẽ: "Phòng Kỹ thuật, Phòng Kinh doanh"); chưa tải xong danh sách thì "…". */
function scopeText(s: OrgScope | null, depts: Dept[] | undefined, spaces: SpaceItem[] | undefined): string {
  if (!s || s.all) return 'Toàn công ty'
  if (!depts || !spaces) return '…'
  return [...s.departmentIds.map((id) => `Phòng ${depts.find((d) => d.id === id)?.name ?? '(đã xoá)'}`), ...s.spaceIds.map((id) => `Space ${spaces.find((x) => x.id === id)?.name ?? '(đã xoá)'}`)].join(', ')
}
/** Hôm nay, Hôm qua, còn lại dd/mm. */
function updated(d: Date | string, now = new Date()): string {
  const x = new Date(d)
  if (x.toDateString() === now.toDateString()) return 'Hôm nay'
  if (x.toDateString() === new Date(now.getTime() - 86_400_000).toDateString()) return 'Hôm qua'
  return dm(x)
}

/** Hộp "Tạo bộ công ty" / "Sửa bộ công ty" (bản vẽ "6. /admin Kho kiến thức công ty"): phạm vi bắt buộc chọn. */
function OrgCollectionForm({ collection, departments, spaces, onClose, onDone }: { collection: KbCollection | null; departments: Dept[]; spaces: SpaceItem[]; onClose(): void; onDone(id: string): void }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const id = useId()
  const sc = collection?.orgScope ?? null
  const [name, setName] = useState(collection?.name ?? '')
  const [desc, setDesc] = useState(collection?.description ?? '')
  const [mode, setMode] = useState<Mode>(sc ? (sc.all ? 'all' : 'pick') : null)
  const [deptIds, setDeptIds] = useState<string[]>(sc?.departmentIds ?? [])
  const [spaceIds, setSpaceIds] = useState<string[]>(sc?.spaceIds ?? [])
  const [guests, setGuests] = useState(collection?.forGuests ?? false)
  const [showSrc, setShowSrc] = useState(collection?.showSourcesToGuests ?? false)
  const [required, setRequired] = useState(collection?.required ?? false)
  const scope: OrgScope | null = mode === 'all' ? { all: true, spaceIds: [], departmentIds: [] }
    : mode === 'pick' && (deptIds.length || spaceIds.length) ? { all: false, spaceIds, departmentIds: deptIds } : null
  const save = useMutation({
    mutationFn: async () => {
      const v = { name: name.trim(), description: desc.trim(), forGuests: guests, showSourcesToGuests: guests && showSrc, required, scope: scope! }
      const r = collection ? (await rpc.admin.kb.update({ id: collection.id, ...v }), collection.id) : (await rpc.admin.kb.create(v)).id
      await qc.invalidateQueries({ queryKey: KEY })
      void qc.invalidateQueries({ queryKey: ['kb-list'] })
      return r
    },
    onSuccess: onDone,
  })
  const ready = !!name.trim() && !!scope && !save.isPending
  const tick = (list: string[], set: (v: string[]) => void, v: string, on: boolean) => set(on ? [...list, v] : list.filter((x) => x !== v))
  const title = collection ? 'Sửa bộ công ty' : 'Tạo bộ công ty'
  return (
    <Dialog labelId={id} title={title} busy={save.isPending} onClose={onClose}
      end={<>
        <span className="adm-spacer" />
        <button type="button" className="adm-ghost" disabled={save.isPending} onClick={onClose}>Huỷ</button>
        <button type="button" className="btn-primary" disabled={!ready} onClick={() => save.mutate()}>{collection ? 'Lưu' : 'Tạo bộ'}</button>
      </>}>
      <div className="adm-form">
        <label htmlFor={`${id}-n`}>Tên bộ</label>
        <input id={`${id}-n`} value={name} maxLength={100} autoComplete="off" onChange={(e) => setName(e.target.value)} />
        <label htmlFor={`${id}-d`}>Mô tả (bot đọc để biết khi nào nên tìm)</label>
        <textarea id={`${id}-d`} rows={3} value={desc} maxLength={500} placeholder="Ví dụ: Nội quy, chế độ, quy trình chung của công ty." onChange={(e) => setDesc(e.target.value)} />
      </div>
      <fieldset className="adm-scope">
        <legend>Phạm vi</legend>
        <div className="adm-scope-box">
          <label className="adm-radio"><input type="radio" name={`${id}-mode`} checked={mode === 'all'} onChange={() => setMode('all')} />Toàn công ty</label>
          <label className="adm-radio"><input type="radio" name={`${id}-mode`} checked={mode === 'pick'} onChange={() => setMode('pick')} />Chọn space và phòng ban</label>
          {mode === 'pick' && (
            <div className="okb-scope-pick">
              <div className="adm-scope-row"><span className="adm-scope-h">Space</span>
                <div className="okb-checks">{spaces.length ? spaces.map((s) => <label key={s.id} className="adm-check"><input type="checkbox" checked={spaceIds.includes(s.id)} onChange={(e) => tick(spaceIds, setSpaceIds, s.id, e.target.checked)} />{s.name}</label>) : <span className="adm-faint">Công ty chưa có space chung nào.</span>}</div>
              </div>
              <div className="adm-scope-row"><span className="adm-scope-h">Phòng ban</span>
                <div className="okb-checks">{departments.length ? departments.map((d) => <label key={d.id} className="adm-check"><input type="checkbox" checked={deptIds.includes(d.id)} onChange={(e) => tick(deptIds, setDeptIds, d.id, e.target.checked)} />{d.name}</label>) : <span className="adm-faint">Công ty chưa có phòng ban nào.</span>}</div>
              </div>
            </div>
          )}
        </div>
        <p className="adm-note">{mode === 'pick' && !scope ? 'Tích ít nhất một space hoặc phòng ban.' : 'Người trong phạm vi đọc được bộ và gán cho bot; chỉ quản trị sửa nguồn.'}</p>
      </fieldset>
      <div className="kb-check">
        <input id={`${id}-g`} type="checkbox" aria-describedby={`${id}-gh`} checked={guests} onChange={(e) => { setGuests(e.target.checked); if (!e.target.checked) setShowSrc(false) }} />
        <label htmlFor={`${id}-g`}>Dành cho khách</label>
        <small id={`${id}-gh`}>Bot chăm sóc khách được đọc bộ này.</small>
      </div>
      <div className="kb-check">
        <input id={`${id}-s`} type="checkbox" aria-describedby={`${id}-sh`} checked={guests && showSrc} disabled={!guests} onChange={(e) => setShowSrc(e.target.checked)} />
        <label htmlFor={`${id}-s`}>Hiện nguồn cho khách</label>
        <small id={`${id}-sh`}>Câu trả lời cho khách có dòng nguồn ghi tên tài liệu.</small>
      </div>
      <div className="kb-check kb-req">
        <input id={`${id}-r`} type="checkbox" aria-describedby={`${id}-rh`} checked={required} disabled={save.isPending} onChange={(e) => setRequired(e.target.checked)} />
        <label htmlFor={`${id}-r`}>Bắt buộc cho mọi bot trong phạm vi</label>
        <small id={`${id}-rh`}>Mọi bot trong phạm vi tự có bộ này và không gỡ được trong cài đặt bot. Bot khách chỉ có khi bộ cũng "Dành cho khách".</small>
      </div>
      {collection?.required && !required && <p className="kb-req-warn" role="status">Bỏ "Bắt buộc": bot nào không tự gán bộ này sẽ mất nó. Bot không còn bộ nào thì tắt "Chỉ trả lời theo tài liệu".</p>}
      {save.error && <p className="form-error" role="alert">{errText(save.error)}</p>}
    </Dialog>
  )
}

/** Mục quản trị "Kho kiến thức" (/admin/knowledge, /admin/knowledge/<bộ>, /admin/knowledge/<bộ>/<nguồn>: chi tiết và trang nguồn ở ngay trong trang Quản trị) (bản vẽ "6. /admin Kho kiến thức công ty"): bảng bộ công ty, tạo / sửa / xoá bộ, mở chi tiết bằng CollectionView. */
export function OrgKnowledge() {
  const rpc = useRpc()
  const qc = useQueryClient()
  const list = useQuery({ queryKey: KEY, queryFn: () => rpc.admin.kb.list({}), refetchInterval: LIVE_MS })
  const depts = useQuery({ queryKey: ['admin', 'departments'], queryFn: () => rpc.admin.departments.list({}) })
  const spaces = useQuery({ queryKey: ['admin', 'spaces'], queryFn: () => rpc.admin.spaces.list({}) })
  const route = useRoute()
  const at = route.name === 'admin' ? route.kb : undefined
  const [form, setForm] = useState<{ collection: KbCollection | null } | null>(null)
  const [archiving, setArchiving] = useState<KbCollection | null>(null)
  const archive = useMutation({
    mutationFn: (id: string) => rpc.admin.kb.archive({ id }),
    onSuccess: async () => { setArchiving(null); navigate(adminKbPath()); await qc.invalidateQueries({ queryKey: KEY }); void qc.invalidateQueries({ queryKey: ['kb-list'] }) },
  })
  const rows = list.data ?? []
  const d = depts.data, s = spaces.data
  const open = at ? rows.find((c) => c.id === at.collectionId) : undefined
  const dialogs = (<>
    {form && <OrgCollectionForm collection={form.collection} departments={d ?? []} spaces={s ?? []} onClose={() => setForm(null)} onDone={() => setForm(null)} />}
    {archiving && (
      <Confirm title={`Xoá bộ "${archiving.name}"?`} body={`${num(archiving.sources)} nguồn và ${num(archiving.chunks)} đoạn sẽ bị xoá hẳn sau 30 ngày. Bot đang dùng bộ này sẽ không tìm được nữa.`}
        busy={archive.isPending} error={archive.error ? errText(archive.error) : null} onOk={() => archive.mutate(archiving.id)} onClose={() => { archive.reset(); setArchiving(null) }} />
    )}
  </>)
  if (at && list.data && !open) {
    return (<>
      <div className="adm-head"><div>
        <button type="button" className="adm-ghost" onClick={() => navigate(adminKbPath())}><Icon name="back" />Kho kiến thức công ty</button>
        <h1 className="adm-h">Không tìm thấy bộ tài liệu</h1>
      </div></div>
      <p className="adm-empty" role="status">Bộ này đã xoá hoặc không phải bộ của công ty.</p>
    </>)
  }
  if (open && at?.sourceId) return <SourceView key={at.sourceId} collection={open} sourceId={at.sourceId} adminBack={adminKbPath({ collectionId: open.id })} />
  if (open && at?.sub && 'review' in at.sub) return <ReviewView key={at.sub.review} collection={{ ...open, canArchive: false }} reviewId={at.sub.review} admin />
  if (open && at?.sub && 'page' in at.sub) {
    const props = { collection: { ...open, canArchive: false }, sourceId: at.sub.page, admin: true }
    return at.sub.view === 'edit' ? <PageEdit key={at.sub.page} {...props} />
      : at.sub.view === 'history' ? <PageHistory key={at.sub.page} {...props} />
      : at.sub.view === 'proposal' ? <ProposalView key={at.sub.page} {...props} />
      : <PageView key={at.sub.page} {...props} />
  }
  if (open) {
    return (<>
      <CollectionView key={open.id} collection={{ ...open, canArchive: false }} initialTab={at?.sub && 'tab' in at.sub ? at.sub.tab : undefined} admin={{
        onBack: () => navigate(adminKbPath()),
        sourcePath: (sourceId) => adminKbPath({ collectionId: open.id, sourceId }),
        actions: <>
          <button type="button" className="cmp-btn sm" onClick={() => setForm({ collection: open })}>Sửa bộ</button>
          <button type="button" className="cmp-btn sm danger" onClick={() => { archive.reset(); setArchiving(open) }}>Xoá bộ</button>
        </>,
      }} />
      <p className="adm-faint">{`Phạm vi: ${scopeText(open.orgScope, d, s)}`}</p>
      {dialogs}
    </>)
  }
  return (
    <>
      <div className="adm-head">
        <div><h1 className="adm-h">Kho kiến thức công ty</h1><p className="adm-sub">Bộ tài liệu dùng chung cho nhiều space. Mã hoá bằng khoá công ty; nhân viên chỉ đọc và gán cho bot.</p></div>
        <button type="button" className="btn-primary" onClick={() => setForm({ collection: null })}><Icon name="plus" />Tạo bộ công ty</button>
      </div>
      {list.isError && (
        <div className="kb-load-err" role="alert"><span>{errText(list.error)}</span><button type="button" className="cmp-btn sm" onClick={() => void list.refetch()}>Thử lại</button></div>
      )}
      {list.isPending && <p className="adm-empty">Đang tải…</p>}
      {list.data && (
        <section className="adm-card">
          {rows.length === 0 ? <p className="adm-empty">Công ty chưa có bộ tài liệu chung nào. Tạo bộ công ty để nhiều space cùng dùng.</p> : (
            <table className="adm-table">
              <thead><tr><th>Bộ</th><th>Phạm vi</th><th className="r">Nguồn</th><th>Bot đang dùng</th><th>Cập nhật</th></tr></thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id}>
                    <td><button type="button" className="adm-rowbtn" onClick={() => navigate(adminKbPath({ collectionId: c.id }))}><span>{c.name}{c.forGuests && <> <span className="kb-pill">Dành cho khách</span></>}{c.required && <> <span className="kb-pill">Bắt buộc</span></>}</span>{c.description && <span className="adm-faint">{c.description}</span>}</button></td>
                    <td>{scopeText(c.orgScope, d, s)}</td>
                    <td className="r">{num(c.sources)}</td>
                    <td>{c.bots.length ? `${num(c.bots.length)} bot` : '—'}</td>
                    <td>{updated(c.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
      {dialogs}
    </>
  )
}
