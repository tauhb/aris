import { createContext, useContext } from 'react'

/**
 * Quyền của người xem với thread đang vẽ. `readOnly`: chủ bot hoặc quản trị đang xem thread của người khác, thẻ không có nút hành động.
 * `personName`: người của thread, để câu chờ ghi đúng ai duyệt. Ngoài chat riêng (nhóm, cài đặt) là giá trị mặc định.
 */
export const ThreadAccess = createContext<{ readOnly: boolean; personName: string | null; /** Người xem điều khiển được bot (chủ bot hay quản trị space): thẻ cần quyền điều khiển vẫn bấm được dù thread chỉ đọc. */ canControl?: boolean }>({ readOnly: false, personName: null })
export const useThreadAccess = () => useContext(ThreadAccess)

/** Câu chờ của thẻ duyệt trong thread riêng khi quản trị đang xem. */
export const personWaitNote = (personName: string) => `Chờ ${personName}, chủ bot hoặc quản trị space duyệt. Không ai bấm trong 24 giờ thì thao tác bị từ chối.`
