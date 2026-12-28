/** Chữ cái đầu của tên gọi (từ cuối), như ô tài khoản ở Sidebar. */
export const initial = (name: string) => name.trim().split(/\s+/).at(-1)?.[0]?.toUpperCase() ?? '?'
/** Màu nền avatar cố định theo người. */
export const hueOf = (id: string) => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7)

/** Ô tròn chữ cái đầu của một người, màu theo id. */
export function Avatar({ id, name }: { id: string; name: string }) {
  return <span className="avatar" aria-hidden="true" style={{ ['--h' as string]: hueOf(id) }}>{initial(name)}</span>
}
