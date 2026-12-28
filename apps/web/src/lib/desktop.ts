import { useEffect, useState } from 'react'
export interface ArisDesktop { version: string; setBadge(n: number): void; update: { version: string; url: string } | null; onUpdate(cb: (u: { version: string; url: string } | null) => void): () => void }
export type DesktopInfo = { app: 'aris'; version: string | null; mac: string | null; macIntel: string | null; windows: string | null }
/** App desktop (GĐ 7 D1): preload phơi `window.arisDesktop` chỉ trên origin máy chủ; trình duyệt thường không có. */
export const desktop = (): ArisDesktop | null => (typeof window !== 'undefined' && (window as { arisDesktop?: ArisDesktop }).arisDesktop) || null
export const waitingCount = (o: { unread: number; needs: number; waitingBots: number }) => o.unread + o.needs + o.waitingBots
export function useDesktopUpdate() {
  const d = desktop()
  const [u, setU] = useState(d?.update ?? null)
  useEffect(() => (d ? d.onUpdate(setU) : undefined), [d])
  return u
}
