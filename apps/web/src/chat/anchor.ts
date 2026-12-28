import type { Message } from '@aris/contracts'
import { parseMsgHash } from '../lib/msg-hash.ts'

/** Khoảng tin chưa tải nằm giữa hai đoạn đã tải: `afterSeq` là seq đã có ngay dưới khoảng, `beforeSeq` là seq đã có ngay trên. */
export type Gap = { afterSeq: number; beforeSeq: number }
/** Khoảng hở nhỏ hơn mức này (số seq) thì lấp luôn bằng một lần gọi; lớn hơn thì chờ người bấm "Tải thêm". */
/** Phần hook thread trả thêm cho Transcript. */
export type GapProps = { gaps: Gap[]; gapBusy: boolean; loadGap: (g: Gap) => void }
export const GAP_AUTO = 200
const MAX_STEPS = 25

type Page = { messages: Message[] }
export type AnchorIo<P extends Page> = {
  /** Trang quanh seq (aroundSeq). */
  around(seq: number): Promise<P>
  /** 200 tin ngay dưới seq (beforeSeq). */
  before(seq: number): Promise<P>
  merge(p: P): void
}
export type AnchorCtx = { id: string; seq: number | null; messages(): Message[]; gaps(): Gap[]; setGaps(g: Gap[]): void; stopped(): boolean }

const lo = (m: Message[]) => Math.min(...m.map((x) => x.seq))
const hi = (m: Message[]) => Math.max(...m.map((x) => x.seq))
const size = (g: Gap) => g.beforeSeq - g.afterSeq - 1

/** Cửa sổ [winMin, winMax] vừa gộp: cắt khoảng hở nó rơi vào, hoặc thêm khoảng hở mới nếu nó nằm dưới mọi tin đã tải. */
export function applyWindow(gaps: Gap[], winMin: number, winMax: number, minLoaded: number | undefined): Gap[] {
  const out: Gap[] = []
  let inside = false
  for (const g of gaps) {
    if (winMax <= g.afterSeq || winMin >= g.beforeSeq) { out.push(g); continue }
    inside = true
    if (winMin > g.afterSeq + 1) out.push({ afterSeq: g.afterSeq, beforeSeq: winMin })
    if (winMax + 1 < g.beforeSeq) out.push({ afterSeq: winMax, beforeSeq: g.beforeSeq })
  }
  if (!inside && minLoaded !== undefined && winMax + 1 < minLoaded) out.push({ afterSeq: winMax, beforeSeq: minLoaded })
  return out
}

/** Một trang 200 tin lấp từ trên xuống; trả khoảng hở còn lại (hoặc null khi đã lấp). */
export async function fillGapOnce<P extends Page>(io: Pick<AnchorIo<P>, 'before' | 'merge'>, gap: Gap, stopped: () => boolean = () => false): Promise<Gap | null> {
  const p = await io.before(gap.beforeSeq)
  // Đã đổi luồng trong lúc chờ: bỏ trang này, không gộp tin của luồng cũ vào luồng mới.
  if (stopped()) return gap
  io.merge(p)
  if (!p.messages.length) return null
  const oldest = lo(p.messages)
  return oldest <= gap.afterSeq + 1 ? null : { afterSeq: gap.afterSeq, beforeSeq: oldest }
}
export const swap = (gaps: Gap[], from: Gap, to: Gap | null) => gaps.flatMap((g) => (g.afterSeq === from.afterSeq && g.beforeSeq === from.beforeSeq ? (to ? [to] : []) : [g]))

/**
 * Mở tin theo neo. Có seq: tải trang quanh seq, lấp khoảng hở nhỏ quanh cửa sổ, ghi khoảng hở lớn để Transcript hiện nút.
 * Không seq: đi lùi từ đầu đoạn đuôi (khoảng hở trên cùng trước, rồi tới tin đầu danh sách) tới khi thấy hoặc hết.
 * Lỗi mạng ném lên cho nơi gọi (nhánh error); 'gone' chỉ khi tải xong mà không có tin.
 */
export async function openAnchor<P extends Page>(io: AnchorIo<P>, c: AnchorCtx): Promise<'found' | 'gone' | 'stopped'> {
  const has = () => c.messages().some((m) => m.id === c.id)
  if (has()) return 'found'
  if (c.seq) {
    const p = await io.around(c.seq)
    if (c.stopped()) return 'stopped'
    // Không thấy tin thì bỏ cả trang, không gộp.
    if (!p.messages.some((m) => m.id === c.id)) return 'gone'
    // Danh sách và khoảng hở đọc lại sau await: lượt neo khác hay `loadGap` có thể đã gộp thêm trong lúc chờ.
    const loaded = c.messages()
    const minLoaded = loaded.length ? lo(loaded) : undefined
    io.merge(p)
    const gaps = applyWindow(c.gaps(), lo(p.messages), hi(p.messages), minLoaded)
    c.setGaps(gaps)
    for (const g of gaps.filter((x) => size(x) <= GAP_AUTO && (x.afterSeq === hi(p.messages) || x.beforeSeq === lo(p.messages)))) {
      const next = await fillGapOnce(io, g, c.stopped)
      if (c.stopped()) return 'stopped'
      c.setGaps(swap(c.gaps(), g, next))
    }
    return 'found'
  }
  for (let i = 0; i < MAX_STEPS; i++) {
    const gaps = c.gaps()
    const top = [...gaps].sort((a, b) => b.beforeSeq - a.beforeSeq)[0]
    if (top) {
      const next = await fillGapOnce(io, top, c.stopped)
      if (c.stopped()) return 'stopped'
      c.setGaps(swap(c.gaps(), top, next))
    } else {
      const first = c.messages()[0]?.seq
      if (!first) return 'gone'
      const p = await io.before(first)
      if (c.stopped()) return 'stopped'
      if (!p.messages.length) return 'gone'
      io.merge(p)
    }
    if (has()) return 'found'
  }
  return 'gone'
}

/** Một lượt mở tin theo `location.hash` cho hook thread: gộp trang vào state qua `dispatch`, báo "không còn" khi neo có seq mà tải xong vẫn không có tin. */
export async function anchorFromHash<P extends Page>(o: {
  around(seq: number): Promise<P>; before(seq: number): Promise<P>; dispatch(p: P): void
  messages(): Message[]; gapsRef: { current: Gap[] }; setGaps(g: Gap[]): void; stopped(): boolean; onGone(): void
}): Promise<void> {
  const hash = location.hash
  const a = parseMsgHash(hash)
  if (!a) return
  // Bản cục bộ của danh sách: state chỉ cập nhật sau khi vẽ lại, mà vòng lặp cần thấy tin vừa gộp ngay.
  let local: Message[] = []
  const all = () => {
    const have = new Set(local.map((m) => m.id))
    return [...local, ...o.messages().filter((m) => !have.has(m.id))].sort((x, y) => x.seq - y.seq)
  }
  const io: AnchorIo<P> = {
    around: o.around, before: o.before,
    merge: (p) => {
      const have = new Set(local.map((m) => m.id))
      local = [...local, ...p.messages.filter((m) => !have.has(m.id))]
      o.dispatch(p)
    },
  }
  const r = await openAnchor(io, { id: a.id, seq: a.seq, messages: all, gaps: () => o.gapsRef.current, setGaps: o.setGaps, stopped: o.stopped })
  if (r === 'gone' && a.seq) {
    // Chỉ bỏ neo của chính lượt này: người dùng có thể đã đổi sang neo khác trong lúc tải.
    if (location.hash === hash) history.replaceState(null, '', location.pathname + location.search)
    o.onGone()
  }
}
