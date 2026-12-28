import { ROOM, type InboxFilterT, type InboxThreadT, type RoomPatchT, type RoomT } from '@aris/contracts'

export const TABS: Array<[InboxFilterT, string]> = [['all', 'Tất cả'], ['needs', 'Cần người'], ['mine', 'Của tôi'], ['strangers', 'Ai đang nhắn tới'], ['groups', 'Nhóm chờ duyệt']]

/** Nhãn trạng thái ở dòng hội thoại; null là không nhãn (chỉ chấm chưa đọc). */
export function stateLabel(t: Pick<InboxThreadT, 'state' | 'needsHuman' | 'stranger'>): { text: string; tone: 'warn' | 'muted' } | null {
  if (t.state === 'pending_group') return { text: 'Chờ duyệt', tone: 'muted' }
  if (t.state === 'limited') return { text: 'Chạm giới hạn', tone: 'warn' }
  if (t.needsHuman) return { text: 'Cần người', tone: 'warn' }
  if (t.state === 'human') return { text: 'Đang tiếp quản', tone: 'muted' }
  return null
}

/** Nối trang theo con trỏ thời gian: trang sau có thể lặp vài dòng của trang trước (cùng mốc), giữ lần đầu. */
export function dedupeById<T extends { id: string }>(rows: T[]): T[] {
  const seen = new Set<string>()
  return rows.filter((r) => {
    if (seen.has(r.id)) return false
    seen.add(r.id)
    return true
  })
}

/** GĐ 6E3: chữ khối Phòng (bản vẽ e3-* + bảng chuỗi Task 8). */
export const ROOM_TEXT = {
  privacy: 'Bot chính cần tắt privacy mode (BotFather) hoặc là quản trị nhóm để đọc mọi tin.',
  insHolder: 'Ví dụ: chỉ báo giá sỉ, không hứa ngày giao.',
  joinRoom: (title: string) => `Vào phòng sẵn có ${title}`,
} as const
export const AUTO_OPTIONS: Array<[string, string]> = [
  ['ignore', 'Bỏ qua'], ...ROOM.digestHours.map((h): [string, string] => [`digest:${h}`, `Gom tóm tắt mỗi ${h} giờ`]), ['always', 'Trả lời từng tin'], ['human', 'Coi như người'],
]
export const autoValue = (r: Pick<RoomT, 'autoPolicy' | 'digestHours'>) => (r.autoPolicy === 'digest' ? `digest:${r.digestHours}` : r.autoPolicy)
export const autoLabel = (r: Pick<RoomT, 'autoPolicy' | 'digestHours'>) => AUTO_OPTIONS.find(([v]) => v === autoValue(r))?.[1] ?? ''
export function parseAuto(v: string): RoomPatchT {
  if (v.startsWith('digest:')) return { autoPolicy: 'digest', digestHours: Number(v.slice(7)) as NonNullable<RoomPatchT['digestHours']> }
  return { autoPolicy: v as NonNullable<RoomPatchT['autoPolicy']> }
}
