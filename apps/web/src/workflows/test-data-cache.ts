import type { QueryClient } from '@tanstack/react-query'

export const RUN_DONE = new Set(['succeeded', 'failed', 'cancelled'])

/**
 * Đánh dấu dữ liệu thử đã cũ: danh sách lần chạy thử và các lần chưa kết thúc (lần đã kết thúc không đổi nên giữ cache).
 * Phải đánh dấu TRƯỚC rồi mới làm mới `workflow-step-last`, vì truy vấn đó đọc hai khoá kia qua cache.
 */
export function markTestDataStale(qc: QueryClient, workflowId: string) {
  void qc.invalidateQueries({ queryKey: ['workflow-test-runs', workflowId], refetchType: 'none' })
  void qc.invalidateQueries({ queryKey: ['workflow-run-outputs'], refetchType: 'none', predicate: (q) => !RUN_DONE.has((q.state.data as { status?: string } | undefined)?.status ?? '') })
  void qc.invalidateQueries({ queryKey: ['workflow-step-last', workflowId] })
  // Sau cùng: ai đang xem danh sách lần chạy thử (đang hoạt động) thì tải lại ngay.
  void qc.invalidateQueries({ queryKey: ['workflow-test-runs', workflowId], refetchType: 'active' })
}
