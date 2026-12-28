// Ô đang có chữ gõ dở chưa thành giá trị (JSON lỗi, điều kiện lọc chưa đủ) báo lên Editor để việc tự tải bản mới không đè mất chữ đó.
import { createContext, useContext, useEffect } from 'react'

export interface TypingReg { report(key: string, on: boolean): void }
export const TypingCtx = createContext<TypingReg | null>(null)

/** `on` là true khi ô này đang có chữ dở dang. Gỡ ô thì tự báo hết dở dang. */
export function useTyping(key: string, on: boolean) {
  const reg = useContext(TypingCtx)
  useEffect(() => {
    reg?.report(key, on)
    return () => reg?.report(key, false)
  }, [reg, key, on])
}
