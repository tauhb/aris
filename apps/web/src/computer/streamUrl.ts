/** URL WebSocket tuyệt đối từ đường dẫn API (`/api/computer/stream?cap=…`). */
export const wsUrl = (path: string, extra: Record<string, string> = {}) => {
  const u = new URL(path, location.href)
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:'
  for (const [k, v] of Object.entries(extra)) u.searchParams.set(k, v)
  return u.toString()
}

/** Đổi điểm bấm trên khung hiển thị sang toạ độ màn máy 1024×640. */
export function toScreen(clientX: number, clientY: number, box: { left: number; top: number; width: number; height: number }) {
  const x = Math.round(((clientX - box.left) / box.width) * 1024)
  const y = Math.round(((clientY - box.top) / box.height) * 640)
  return { x: Math.min(1023, Math.max(0, x)), y: Math.min(639, Math.max(0, y)) }
}
