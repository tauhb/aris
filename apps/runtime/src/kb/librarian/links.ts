// apps/runtime/src/kb/librarian/links.ts
// NC6b: lấy link http(s) trong mục soạn tay và trang để kiểm (Markdown [..](…) và đường dẫn trần).
const LINK_RE = /\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()"'`\]]+)/gi
export function extractLinks(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(LINK_RE)) {
    const raw = (m[1] ?? m[2] ?? '').replace(/[.,;:!?…]+$/, '')
    try {
      const u = new URL(raw)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue
      u.hash = ''
      const s = u.toString()
      if (!out.includes(s)) out.push(s)
    } catch { /* không phải đường dẫn hợp lệ */ }
  }
  return out
}
