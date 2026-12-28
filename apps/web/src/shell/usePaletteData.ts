import { useQueries, useQuery } from '@tanstack/react-query'
import type { PaletteData } from '../lib/palette-items.ts'
import { useRpc } from '../lib/rpc.ts'
import { canAdmin } from './NavRail.tsx'

/** Phần dữ liệu bảng ⌘K lấy từ cache chung (khách do bảng tự tìm; giao diện, mật độ do Shell truyền). */
/** `inboxReady`: đã biết khu Hội thoại khách hiện hay không (summary tải xong) — trước đó không coi khách Gần đây là mất. */
export type PaletteBase = Omit<PaletteData, 'messages' | 'messageState' | 'guests' | 'recentGuests' | 'ready' | 'theme' | 'density'> & { ready: Omit<PaletteData['ready'], 'guest'>; inboxReady: boolean }

/**
 * Dữ liệu cho bảng ⌘K (GĐ 7 P2): dùng lại đúng khoá truy vấn của khung và các trang để chia sẻ cache.
 * Lịch việc và số ghi chú Memory chỉ tải khi bảng mở. Khu Hội thoại khách đọc thẳng `['inbox-summary']`
 * (không gọi `useInboxSummary` lần hai để không báo trùng thông báo trình duyệt).
 */
export function usePaletteData(open: boolean): PaletteBase {
  const rpc = useRpc()
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get() })
  const spaces = useQuery({ queryKey: ['spaces'], queryFn: () => rpc.spaces.list() })
  const bots = useQuery({ queryKey: ['bots'], queryFn: () => rpc.bots.list({}), refetchInterval: 15_000 })
  const spaceIds = (spaces.data ?? []).map((s) => s.id)
  // Cùng khoá, cùng hàm với useGroupLists (GroupView) để chung cache; cần trạng thái tải nên gọi useQueries thẳng.
  const groupQs = useQueries({ queries: spaceIds.map((id) => ({ queryKey: ['groups', id], queryFn: () => rpc.groups.list({ spaceId: id }), refetchInterval: 15_000 })) })
  const groups = groupQs.flatMap((q) => q.data ?? [])
  const routineQs = useQueries({ queries: spaceIds.map((spaceId) => ({ queryKey: ['routines', { spaceId }], queryFn: () => rpc.routines.list({ spaceId }), enabled: open })) })
  const memory = useQuery({ queryKey: ['memory-overview'], queryFn: () => rpc.memory.overview({}), enabled: open })
  const summary = useQuery({ queryKey: ['inbox-summary'], queryFn: () => rpc.channels.summary(), refetchInterval: 15_000 })

  const seen = new Set<string>()
  const routines = routineQs.flatMap((q) => q.data?.items ?? []).filter((r) => { if (seen.has(r.id)) return false; seen.add(r.id); return true })
  return {
    bots: (bots.data ?? []).map((b) => ({ id: b.id, name: b.name, mascot: b.mascot, spaceId: b.spaceId })),
    groups: groups.map((g) => ({ id: g.id, name: g.name, spaceId: g.spaceId, members: g.members.map((m) => ({ botId: m.botId, mascot: m.mascot })) })),
    spaces: (spaces.data ?? []).map((s) => ({ id: s.id, name: s.name })),
    routines: routines.map((r) => ({ id: r.id, name: r.name, botMascot: r.botMascot, describe: r.describe })),
    memory: memory.data ?? [],
    ready: {
      bot: bots.isSuccess,
      group: spaces.isSuccess && groupQs.every((q) => q.isSuccess),
      routine: spaces.isSuccess && routineQs.every((q) => q.isSuccess),
      memory: memory.isSuccess,
    },
    canAdmin: canAdmin(me.data?.role),
    // Công ty tắt Chăm sóc khách (summary.off): ⌘K bỏ mục Hội thoại khách và khách gần đây.
    inbox: !!summary.data?.show && !summary.data.off,
    inboxReady: summary.isSuccess,
  }
}
