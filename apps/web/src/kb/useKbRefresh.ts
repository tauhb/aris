import { useQueryClient } from '@tanstack/react-query'

/** Tải lại nguồn của bộ, đồng bộ của bộ (NC6c) và danh sách bộ (số nguồn, số đoạn ở cột trái) sau mỗi thay đổi. */
export function useKbRefresh(collectionId: string) {
  const qc = useQueryClient()
  return () => Promise.all([qc.invalidateQueries({ queryKey: ['kb-sources', collectionId] }), qc.invalidateQueries({ queryKey: ['kb-syncs', collectionId] }), qc.invalidateQueries({ queryKey: ['kb-list'] })])
}
