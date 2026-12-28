import { createContext } from 'react'

/** Chỗ trên thanh đầu trang workflow để Editor đặt thanh công cụ vào (một thanh duy nhất: tên, trạng thái lưu, nút, tab). null: dựng ngay trong Editor. */
export const TopSlotCtx = createContext<HTMLElement | null>(null)
