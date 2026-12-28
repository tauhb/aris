export function sameOrigin(url: string, server: string): boolean { try { return new URL(url).origin === server } catch { return false } }
export function externalAllowed(url: string): boolean { try { return ['http:', 'https:', 'mailto:'].includes(new URL(url).protocol) } catch { return false } }
/** Cho qua tối đa 1 lần mỗi `ms`; quá thì trả false (bỏ). */
export function throttle(ms: number, now: () => number = Date.now): () => boolean {
  let last = Number.NEGATIVE_INFINITY
  return () => {
    const t = now()
    if (t - last < ms) return false
    last = t
    return true
  }
}
