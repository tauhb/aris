// NC25: chuỗi gọi của một lần chạy (chống vòng vô tận). Không import gì ngoài; chạy được cả trên trình duyệt.
/** `path` chỉ chứa mã workflow (đã gồm workflow của chính lần chạy mang chuỗi này). */
export interface Chain { id: string; depth: number; path: string[] }

export const CHAIN_LIMITS = { depth: 5, runs: 100, children: 500 } as const

/** Chuỗi của lần chạy sắp tạo cho `workflowId`. Không có chuỗi cha (sự kiện mới) thì mở chuỗi mới, depth 0; có thì giữ id, depth + 1. */
export function nextChain(c: Chain | null, workflowId: string, newId: () => string): Chain {
  if (!c) return { id: newId(), depth: 0, path: [workflowId] }
  return { id: c.id, depth: c.depth + 1, path: [...c.path, workflowId] }
}

/** Lời chặn khi `workflowId` sắp được chạy bởi lần chạy mang chuỗi `c`; null là cho qua. Số lần chạy trong chuỗi (100) do nơi gọi đếm. */
export function chainBlock(c: Chain | null, workflowId: string): string | null {
  if (!c) return null
  if (c.path.includes(workflowId)) return 'Chặn vòng: quy trình này đã nằm trong chuỗi đang chạy'
  if (c.depth + 1 > CHAIN_LIMITS.depth) return `Chuỗi gọi đã sâu quá ${CHAIN_LIMITS.depth} tầng`
  return null
}
