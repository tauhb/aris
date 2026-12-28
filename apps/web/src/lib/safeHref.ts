/** Địa chỉ chỉ khi là http: hoặc https:; còn lại (javascript:, data:, hỏng) trả null để không vẽ link. */
export function safeHref(u: string | null | undefined): string | null {
  if (!u) return null
  try { const p = new URL(u).protocol; return p === 'http:' || p === 'https:' ? u : null } catch { return null }
}
