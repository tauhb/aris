import { normalizeServer } from './server-url.ts'
export type DesktopConfig = { server: string | null; bounds: { x?: number; y?: number; width: number; height: number } | null; lastPath: string | null }
const EMPTY: DesktopConfig = { server: null, bounds: null, lastPath: null }
export function readConfig(text: string | null): DesktopConfig {
  try {
    const v = JSON.parse(text ?? '') as Partial<DesktopConfig>
    const b = v.bounds
    return {
      server: typeof v.server === 'string' ? normalizeServer(v.server) : null,
      bounds: b && Number.isFinite(b.width) && Number.isFinite(b.height) ? { width: b.width, height: b.height, ...(Number.isFinite(b.x) ? { x: b.x } : {}), ...(Number.isFinite(b.y) ? { y: b.y } : {}) } : null,
      lastPath: typeof v.lastPath === 'string' && /^\/(app|admin)(\/|$|\?)/.test(v.lastPath) ? v.lastPath : null,
    }
  } catch { return { ...EMPTY } }
}
export const writeConfig = (c: DesktopConfig) => JSON.stringify(c)
