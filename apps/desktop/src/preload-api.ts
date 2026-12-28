export type DesktopUpdate = { version: string; url: string }
export type ArisDesktop = {
  version: string
  setBadge(n: number): void
  update: DesktopUpdate | null
  onUpdate(cb: (u: DesktopUpdate | null) => void): () => void
}

/** Chỉ nhận đúng dạng { version, url } chuỗi; còn lại coi như không có bản mới. */
export function asUpdate(v: unknown): DesktopUpdate | null {
  if (!v || typeof v !== 'object') return null
  const { version, url } = v as Record<string, unknown>
  return typeof version === 'string' && typeof url === 'string' ? { version, url } : null
}

/** API hẹp phơi cho web qua contextBridge (preload.ts); tách ra để test không cần Electron. */
export function makeApi(o: {
  version: string
  send(ch: string, v: unknown): void
  on(ch: string, f: (v: unknown) => void): () => void
  initialUpdate: DesktopUpdate | null
}): ArisDesktop {
  return {
    version: o.version,
    setBadge: (n: number) => { o.send('badge', Number.isFinite(n) && n > 0 ? Math.floor(n) : 0) },
    update: asUpdate(o.initialUpdate),
    onUpdate: (cb) => o.on('update', (v) => cb(asUpdate(v))),
  }
}
