import { useInfiniteQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query'
import type { Row, RowPage, TableQuery } from '@aris/contracts/tables'
import { useRpc } from '../lib/rpc.ts'

const PAGE = 200
type Pages = InfiniteData<RowPage, string | undefined>

/**
 * Dòng của một bảng theo truy vấn: trang 200, tải lại mỗi 15 giây khi tab đang xem và khi quay lại tab (spec 7.7).
 * `patchLocal` thay một dòng đã có trong bộ nhớ (sau khi sửa ô) mà không gọi lại máy chủ.
 */
export function useRows(tableId: string, query: TableQuery) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const key = ['table-rows', tableId, query] as const
  const q = useInfiniteQuery({
    queryKey: key,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => rpc.tables.rows.query({ tableId, query: { ...query, limit: PAGE, ...(pageParam ? { cursor: pageParam } : {}) } }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: () => (document.visibilityState === 'visible' ? 15_000 : false),
    refetchOnWindowFocus: true,
  })
  const pages = q.data?.pages ?? []
  return {
    rows: pages.flatMap((p) => p.rows) as Row[],
    total: pages.length ? pages[pages.length - 1]!.total : 0,
    fetchNext: () => { if (q.hasNextPage && !q.isFetchingNextPage) void q.fetchNextPage() },
    hasNext: !!q.hasNextPage,
    // Mọi truy vấn dòng của bảng (lưới, kanban, lọc khác nhau) đánh dấu cũ: dạng xem đang mở tải lại ngay, dạng xem khác tải lại khi mở.
    refresh: () => { void qc.invalidateQueries({ queryKey: ['table-rows', tableId] }) },
    patchLocal: (row: Row) => qc.setQueryData<Pages>(key, (d) => d && { ...d, pages: d.pages.map((p) => ({ ...p, rows: p.rows.map((r) => (r.id === row.id ? row : r)) })) }),
    isLoading: q.isPending,
    isError: q.isError,
    error: q.error,
  }
}
