export interface Ev { id: string; seq: number; kind: string; data: unknown; frameFileId: string | null; createdAt: Date }
export type Tile = { kind: 'frame'; ev: Ev } | { kind: 'human'; from: Ev; to: Ev; minutes: number }

const GAP_MS = 20 * 60_000
const t = (e: Ev) => new Date(e.createdAt).getTime()

/** Cắt nhật ký thành phiên: hai thao tác cách nhau hơn 20 phút là hai phiên. */
export function splitSessions(events: Ev[]): Ev[][] {
  const out: Ev[][] = []
  for (const e of events) {
    const cur = out.at(-1)
    if (cur && t(e) - t(cur.at(-1)!) <= GAP_MS) cur.push(e)
    else out.push([e])
  }
  return out
}

/** Dải ảnh mốc: ảnh của bot giữ nguyên, đoạn người điều khiển gộp thành một ô. */
export function tilesOf(session: Ev[]): Tile[] {
  const tiles: Tile[] = []
  let human: Ev[] = []
  const flush = () => {
    if (!human.length) return
    tiles.push({ kind: 'human', from: human[0], to: human.at(-1)!, minutes: Math.max(1, Math.round((t(human.at(-1)!) - t(human[0])) / 60_000)) })
    human = []
  }
  for (const e of session) {
    if (e.kind === 'human') { human.push(e); continue }
    flush()
    if (e.frameFileId) tiles.push({ kind: 'frame', ev: e })
  }
  flush()
  return tiles
}

/** Ảnh mốc hiện khi chọn một thao tác: ảnh gần nhất tại hoặc trước thao tác đó. */
export function frameAt(session: Ev[], seq: number): string | null {
  let f: string | null = null
  for (const e of session) { if (e.seq > seq) break; if (e.frameFileId) f = e.frameFileId }
  return f ?? session.find((e) => e.frameFileId)?.frameFileId ?? null
}

/** Thời gian chờ giữa hai bước khi phát: thật (tối đa 3 giây), chia theo tốc độ; "chỉ ảnh mốc" là 1 giây mỗi ảnh. */
export function stepDelay(a: Ev, b: Ev, speed: 1 | 4 | 'frames'): number {
  if (speed === 'frames') return 1000
  return Math.min(3000, Math.max(200, t(b) - t(a))) / speed
}

/** Gộp các ảnh mốc liền nhau lúc người điều khiển thành một dòng (giữ dòng bắt đầu và trả máy). */
export function groupHuman(events: Ev[]): Array<Ev & { frames?: number }> {
  const out: Array<Ev & { frames?: number }> = []
  for (const e of events) {
    const d = (e.data ?? {}) as { start?: boolean; end?: boolean }
    const prev = out.at(-1)
    if (e.kind === 'human' && !d.start && !d.end && prev?.kind === 'human' && prev.frames !== undefined) { prev.frames++; continue }
    out.push(e.kind === 'human' && !d.start && !d.end ? { ...e, frames: 1 } : e)
  }
  return out
}
