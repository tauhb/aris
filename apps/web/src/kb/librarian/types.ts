// apps/web/src/kb/librarian/types.ts
import type { Rpc } from '../../lib/rpc.ts'
type L = Rpc['kb']['librarian']
export type LibState = Awaited<ReturnType<L['get']>>
export type PageItem = Awaited<ReturnType<L['pages']>>[number]
export type PageDoc = Awaited<ReturnType<L['page']>>
export type RevisionItem = Awaited<ReturnType<L['revisions']>>[number]
export type Revision = Awaited<ReturnType<L['revision']>>
export type ProposalItem = Awaited<ReturnType<L['proposals']>>[number]
export type Proposal = Awaited<ReturnType<L['proposal']>>
export type Issue = Awaited<ReturnType<L['issues']>>[number]
export type ReviewItem = Awaited<ReturnType<L['reviews']>>[number]
export type Review = Awaited<ReturnType<L['review']>>
/** Khoá react-query: mọi thứ của Thủ thư một bộ nằm dưới ['kb-lib', collectionId] để làm mới một lần. */
export const libKey = (collectionId: string, ...rest: string[]) => ['kb-lib', collectionId, ...rest]
const dm = (iso: string) => { const [, m, d] = iso.split('-'); return `${d}/${m}` }
/** "Tuần 23/11 – 29/11" từ ngày thứ Hai 'YYYY-MM-DD'. */
export const weekLabel = (week: string) => { const t = new Date(`${week}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + 6); return `Tuần ${dm(week)} – ${dm(t.toISOString().slice(0, 10))}` }
export const STOPPED: Record<NonNullable<NonNullable<LibState['lastRun']>['stopped']>, string> = {
  budget: 'Dừng vì chạm trần chi tiêu của công ty.', no_model: 'Chưa có model phụ của công ty.', error: 'Model phụ lỗi, Thủ thư sẽ thử lại đêm sau.',
}
/** Lý do Thủ thư viết đề xuất thay vì ghi thẳng (dải ở trang và màn so sánh). */
export const REASON: Record<'stale' | 'conflict', string> = {
  stale: 'Nguồn đã đổi từ khi trang được sửa tay.', conflict: 'Có người sửa trang trong lúc Thủ thư viết.',
}
