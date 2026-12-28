export function parseLatestYml(text: string): { version: string; path: string | null } | null {
  const version = text.match(/^version:\s*([0-9]+\.[0-9]+\.[0-9]+)\s*$/m)?.[1]
  if (!version) return null
  return { version, path: text.match(/^path:\s*(\S+)\s*$/m)?.[1] ?? null }
}
export function newer(a: string, b: string): boolean {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0)
  return false
}
/**
 * Nguồn cập nhật luôn ghim vào địa chỉ gắn lúc build: máy chủ người dùng đổi sang (Đổi máy chủ…, aris://ket-noi)
 * không được đẩy bản cài. Máy chủ đang dùng khác địa chỉ build thì không kiểm, không báo bản mới.
 */
export function updateSource(buildServer: string, currentServer: string): string | null {
  return buildServer === currentServer ? `${buildServer}/api/desktop/dl/` : null
}
