import { useEffect, useState } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { CollectionForm } from '../kb/CollectionForm.tsx'
import { CollectionList } from '../kb/CollectionList.tsx'
import { CollectionView } from '../kb/CollectionView.tsx'
import { GapsCard } from '../kb/GapsCard.tsx'
import { PageEdit } from '../kb/librarian/PageEdit.tsx'
import { PageHistory } from '../kb/librarian/PageHistory.tsx'
import { PageView } from '../kb/librarian/PageView.tsx'
import { ProposalView } from '../kb/librarian/ProposalView.tsx'
import { ReviewView } from '../kb/librarian/ReviewView.tsx'
import { SourceView } from '../kb/SourceView.tsx'
import { TrySearch } from '../kb/TrySearch.tsx'
import { errText, type KbCollection } from '../kb/types.ts'
import { adminPath, type KbSub, kbPath, navigate, replaceRoute } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { MQ, useMedia } from '../lib/useMedia.ts'
import { PageFrame, PageTop } from './PageFrame.tsx'

/** Dải báo chưa có model embedding: Kho vẫn tìm theo từ khoá. Quản trị có link tới chỗ chọn model; người khác được dặn nhờ quản trị. */
function EmbeddingBanner({ isAdmin, compact = false }: { isAdmin: boolean; compact?: boolean }) {
  const link = <a href={adminPath('overview')} onClick={(e) => { e.preventDefault(); navigate(adminPath('overview')) }}>{compact ? 'Chọn model embedding' : 'Mở cài đặt model'}</a>
  return (
    <div className={compact ? 'kb-banner compact' : 'kb-banner'} role="status">
      {!compact && <Icon name="warn" />}
      <span>{compact ? 'Đang tìm theo từ khoá.' : 'Đang tìm theo từ khoá. Chọn model embedding để bot tìm theo nghĩa, kể cả khi câu hỏi dùng từ khác tài liệu.'}</span>
      {isAdmin ? link : <span className="kb-banner-ask">Nhờ quản trị chọn model embedding</span>}
    </div>
  )
}

/** Space chưa có bộ nào (bản vẽ "Trạng thái trống và lỗi"). */
function KbEmpty({ orgCount, onCreate }: { orgCount: number; onCreate(): void }) {
  return (
    <div className="pg-empty kb-empty">
      <Icon name="library" />
      <h2>Cho bot đọc tài liệu của công ty</h2>
      <p>Tạo một bộ tài liệu, thêm tệp hoặc trang web, rồi gán cho bot. Bot sẽ tìm và ghi nguồn khi trả lời.</p>
      <button type="button" className="btn-primary" onClick={onCreate}>Tạo bộ tài liệu</button>
      {orgCount > 0 && <small>{`Công ty đã có ${orgCount} bộ dùng chung: xem ở mục "Của công ty".`}</small>}
    </div>
  )
}

/**
 * Trang Kho kiến thức (NC6; bản vẽ "1. Trang Kho kiến thức", "Trạng thái trống và lỗi", "8a. Điện thoại: Kho"), khung PageFrame như Memory:
 * cột trái là các bộ của space đang chọn và bộ công ty; vùng phải là bộ hay nguồn đang mở, chưa chọn thì "Thử tìm" và dải báo embedding.
 * Điện thoại: màn danh sách có ô thử tìm ở đầu. Danh sách đọc theo mọi space của người xem để link tới bộ ở space khác vẫn mở được.
 */
export function KnowledgePage({ collectionId, sourceId, sub = null }: { collectionId: string | null; sourceId: string | null; /** NC6b: tab Trang wiki / Thủ thư, trang, review. */ sub?: KbSub | null }) {
  const rpc = useRpc()
  const phone = useMedia(MQ.phone)
  const spaces = useQuery({ queryKey: ['spaces'], queryFn: () => rpc.spaces.list() })
  const status = useQuery({ queryKey: ['kb-status'], queryFn: () => rpc.kb.status({}) })
  const [picked, setPicked] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const ids = (spaces.data ?? []).map((s) => s.id)
  const home = picked && ids.includes(picked) ? picked : ids[0]
  // Chỉ đọc danh sách của space đang xem. Space khác chỉ đọc khi link mở một bộ không có ở space này (vd. trích dẫn từ space khác).
  const [searchAll, setSearchAll] = useState(false)
  const lists = useQueries({ queries: ids.map((id) => ({
    queryKey: ['kb-list', id], queryFn: () => rpc.kb.list({ spaceId: id }), enabled: id === home || searchAll,
    // Còn nguồn đang xử lý thì hỏi lại mỗi 5 giây để số đoạn và trạng thái tự cập nhật.
    refetchInterval: (q: { state: { data?: KbCollection[] } }) => (q.state.data?.some((c) => c.processing > 0) ? 5000 : false),
  })) })
  const homeQ = lists[ids.indexOf(home ?? '')]
  const missing = !!collectionId && !!homeQ?.isSuccess && !homeQ.data.some((c) => c.id === collectionId)
  useEffect(() => { if (missing) setSearchAll(true) }, [missing])
  // Bộ công ty hiện ở mọi space: gộp theo id.
  const all = [...new Map(lists.flatMap((l) => l.data ?? []).map((c) => [c.id, c])).values()]
  const cur = all.find((c) => c.id === collectionId) ?? null
  // Tìm thấy bộ ở space khác: chuyển cột sang space đó.
  useEffect(() => { if (cur?.scope === 'space' && cur.spaceId && cur.spaceId !== home) setPicked(cur.spaceId) }, [cur, home])
  const spaceId = (cur?.scope === 'space' ? cur.spaceId : null) ?? home
  const space = spaces.data?.find((s) => s.id === spaceId)
  const curQ = lists[ids.indexOf(spaceId ?? '')]
  const rows = curQ?.data ?? []
  // Các danh sách cần có để biết bộ có tồn tại không: space đang xem, và mọi space khi đang tìm bộ ở space khác.
  const needed = missing && searchAll ? lists : homeQ ? [homeQ] : []
  const loaded = !!curQ?.isSuccess
  const settled = !!spaces.data && needed.length > 0 && needed.every((l) => l.isSuccess)
  const failedQ = needed.filter((l) => l.isError)
  const loadErr = spaces.error ?? failedQ[0]?.error ?? null
  const retry = () => { if (spaces.isError) void spaces.refetch(); for (const l of failedQ) void l.refetch() }
  // Chỉ về trang không id khi mọi danh sách cần đã đọc được mà vẫn không có bộ; lỗi thì giữ link và cho thử lại.
  useEffect(() => { if (settled && missing && searchAll && !cur) replaceRoute(kbPath()) }, [settled, missing, searchAll, cur])
  // Không còn cần tìm (về trang không id, hay đã thấy bộ ở space đang xem): thôi đọc các space khác.
  useEffect(() => { if (!collectionId || (cur && !missing)) setSearchAll(false) }, [collectionId, cur, missing])
  const errBox = loadErr && (
    <div className="kb-load-err" role="alert"><span>{errText(loadErr)}</span><button type="button" className="cmp-btn sm" onClick={retry}>Thử lại</button></div>
  )
  const mine = rows.filter((c) => c.scope === 'space' && c.spaceId === spaceId)
  const orgCount = rows.length - mine.length
  const empty = loaded && !loadErr && mine.length === 0
  const create = () => setCreating(true)
  const banner = status.data && !status.data.embedding ? <EmbeddingBanner isAdmin={status.data.isAdmin} compact={phone} /> : null
  const tabOf = sub && 'tab' in sub ? sub.tab : ''
  const pickSpace = (id: string) => { setPicked(id); if (collectionId) navigate(kbPath()) }
  return (<>
    <PageFrame label="Kho kiến thức" title="Kho kiến thức" list={!collectionId} col={<>
      <div className="col-head kb-head">
        {(spaces.data?.length ?? 0) > 1
          ? <select className="kb-space" aria-label="Space" value={spaceId ?? ''} onChange={(e) => pickSpace(e.target.value)}>{spaces.data!.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
          : <span className="kb-space-name">{space?.name}</span>}
        <button type="button" className="icon-btn" aria-label="Tạo bộ tài liệu" data-tip="Tạo bộ tài liệu" disabled={!spaceId} onClick={create}><Icon name="plus" /></button>
      </div>
      {phone && !collectionId && <div className="kb-col-top">{banner}{loaded && !empty && <GapsCard spaceId={spaceId} collections={rows} />}{loaded && !empty && <TrySearch key={spaceId} spaceId={spaceId} collections={rows} compact />}</div>}
      {(!collectionId || cur) && errBox}
      <CollectionList rows={rows} spaceId={spaceId} current={collectionId} />
      {phone && empty && <KbEmpty orgCount={orgCount} onCreate={create} />}
    </>}>
      {cur && sub && 'review' in sub ? <ReviewView key={sub.review} collection={cur} reviewId={sub.review} />
        : cur && sub && 'page' in sub ? (
          sub.view === 'edit' ? <PageEdit key={sub.page} collection={cur} sourceId={sub.page} />
          : sub.view === 'history' ? <PageHistory key={sub.page} collection={cur} sourceId={sub.page} />
          : sub.view === 'proposal' ? <ProposalView key={sub.page} collection={cur} sourceId={sub.page} />
          : <PageView key={sub.page} collection={cur} sourceId={sub.page} />)
        : cur && sourceId ? <SourceView key={sourceId} collection={cur} sourceId={sourceId} />
        : cur ? <CollectionView key={cur.id} collection={cur} spaceId={spaceId} initialTab={tabOf || undefined} />
        : collectionId ? errBox && <><PageTop title="Kho kiến thức" back={kbPath()} /><div className="pg-body kb-page">{errBox}</div></>
        : !phone && loaded && (<>
          <PageTop title="Kho kiến thức" sub={space ? `Tài liệu bot tìm và trích nguồn khi trả lời · ${space.name}` : undefined} />
          <div className="pg-body kb-page">
            {empty ? <KbEmpty orgCount={orgCount} onCreate={create} /> : <>{banner}<GapsCard spaceId={spaceId} collections={rows} /><TrySearch key={spaceId} spaceId={spaceId} collections={rows} /></>}
          </div>
        </>)}
    </PageFrame>
    {/* Ngoài PageFrame: màn danh sách điện thoại không vẽ phần nội dung. */}
    {creating && spaceId && <CollectionForm spaceId={spaceId} onClose={() => setCreating(false)} onDone={(id) => { setCreating(false); navigate(kbPath({ collectionId: id })) }} />}
  </>)
}
