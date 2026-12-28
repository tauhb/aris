import { useDesktopUpdate } from '../lib/desktop.ts'

/** Dải "Có bản aris desktop mới" trên tấm khung; chỉ hiện trong app desktop khi có bản mới. */
export function DesktopUpdate() {
  const u = useDesktopUpdate()
  if (!u) return null
  return <div className="desktop-update" role="status"><span>Có bản aris desktop mới.</span><a href={u.url} target="_blank" rel="noreferrer">Tải về</a></div>
}
