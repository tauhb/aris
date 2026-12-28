// NC19: khớp tin kênh với cấu hình trigger.channel. Dùng ở apps/channels (lúc ghi sự kiện) và runtime (lọc lại lúc kích hoạt).
// Biểu thức của người dùng chạy trong ngữ cảnh vm riêng với hạn giờ (chống ReDoS, R34); quá giờ thì không khớp.
import { createContext, Script } from 'node:vm'
import type { TriggerChannelConfig } from '@aris/contracts/workflows'

const REGEX_MAX = 300
const REGEX_TEXT_MAX = 4000
const REGEX_TIMEOUT_MS = 50
/** Biểu thức vừa quá giờ: bỏ qua một lúc, khỏi giữ giao dịch 50 ms ở mọi tin. */
const REGEX_PENALTY_MS = 60_000
const SLOW_MAX = 200

const sandbox = { src: '', text: '' }
const vmCtx = createContext(sandbox)
const vmScript = new Script(`(function () { try { return new RegExp(src, 'iu').test(text) } catch (e) { return false } })()`)
const slow = new Map<string, number>()

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'd').toLowerCase().replace(/\s+/g, ' ').trim()

function regexHit(src0: string, text0: string): boolean {
  const src = src0.normalize('NFC')
  if (!src || src.length > REGEX_MAX) return false
  const until = slow.get(src)
  if (until !== undefined) { if (until > Date.now()) return false; slow.delete(src) }
  sandbox.src = src
  sandbox.text = text0.normalize('NFC').slice(0, REGEX_TEXT_MAX)
  try { return vmScript.runInContext(vmCtx, { timeout: REGEX_TIMEOUT_MS }) === true } catch {
    if (slow.size >= SLOW_MAX) slow.delete(slow.keys().next().value!)
    slow.set(src, Date.now() + REGEX_PENALTY_MS)
    return false
  } finally { sandbox.src = ''; sandbox.text = '' }
}

/**
 * `roomId`: id channel_room của Aris nơi tin tới (null: chat riêng hoặc nhóm chưa vào phòng).
 * `memberDirect`: chat riêng với bot ở kênh Thành viên: riêng tư của người nhắn, không bao giờ khớp (C1).
 */
export function matchesChannelTrigger(cfg: TriggerChannelConfig, p: { text: string; roomId: string | null; fromGuest: boolean; memberDirect?: boolean }): boolean {
  if (p.memberDirect) return false
  if (cfg.guestsOnly && !p.fromGuest) return false
  if (cfg.roomId && cfg.roomId !== p.roomId) return false
  const { mode, value } = cfg.match
  if (mode === 'any') return true
  if (mode === 'regex') return regexHit(value, p.text)
  const words = value.split(',').map((w) => fold(w)).filter(Boolean)
  if (!words.length) return false
  const t = fold(p.text)
  return words.some((w) => t.includes(w))
}
