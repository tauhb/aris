import { parseTotp, totpCode, TotpError, type Totp } from '@aris/contracts'
import { originAllowed, type Db, type SecretField, type UsableSecret } from '@aris/db'
import { secretByName } from '../secrets/http.ts'
import type { EphemeralSecrets } from '../secrets/request.ts'
import { throwIfCancelled } from './cancel.ts'
import { HandError } from './hub.ts'
import type { ComputerManager } from './manager.ts'
import type { SessionKey } from '../session-key.ts'

interface Snap { url?: string; elements?: Array<{ ref: string; role?: string; name?: string; origin?: string }> }

/** Vai ô nhập chữ trong snapshot (machines/hand axsnap.go interactiveRoles): mã 2 lớp chỉ dò bằng tên trong các ô này. */
const TEXT_INPUT_ROLES = new Set(['textbox', 'searchbox'])
type Opts = { signal?: AbortSignal; session?: SessionKey }

/** Ô nằm trong khung (ref f<n>:…, hay phần tử có origin) phải thuộc origin của bí mật, không chỉ trang chính. */
function checkFrame(origins: string[], snap: Snap | undefined, ref: string): void {
  const el = snap?.elements?.find((e) => e.ref === ref)
  if (!/^f\d+:/.test(ref) && !el?.origin) return
  if (!el?.origin || !originAllowed(origins, el.origin)) throw new HandError('DENIED', 'ô cần điền nằm trong khung không thuộc origin của bí mật')
}

/** Đuôi lỗi fill của máy khi ô là vùng contenteditable (machines/hand axsnap.go freeEditor). */
const FREE_EDITOR = 'ô soạn thảo tự do'

/**
 * Điền bằng action fill (đặt giá trị thẳng vào nút, kiểm origin tài liệu trong cùng lời gọi). Chỉ gõ phím khi máy cũ chưa có fill,
 * hay ô là vùng soạn thảo tự do (contenteditable, không có value). Ô "không phải ô nhập" (readonly, disabled, checkbox, select…) thì
 * trả lỗi, không gõ: gõ vào đó có thể để lộ bí mật ra chỗ khác trên trang.
 */
async function fillField(manager: Pick<ComputerManager, 'call'>, botId: string, ref: string, text: string, opts: Opts): Promise<void> {
  try {
    await manager.call(botId, 'browser.act', { botId, ref, action: 'fill', text }, 30_000, opts)
  } catch (e) {
    if (!(e instanceof HandError && e.code === 'BAD_PARAMS' && (e.message.includes('action phải là') || e.message.includes(FREE_EDITOR)))) throw e
    await manager.call(botId, 'browser.act', { botId, ref, action: 'type', text }, 30_000, opts)
  }
}
const norm = (s: string) => s.normalize('NFC').toLowerCase().trim()

/** Mã sắp hết hạn (dưới 3 giây) thì chờ sang chu kỳ sau: gõ xong mã cũ đã hết hiệu lực. */
const TOTP_MIN_LEFT_MS = 3000

/** Tham số TOTP của trường; hỏng hay thiếu thì báo người sửa, chưa điền gì. */
function totpOf(s: UsableSecret, f: SecretField): Totp {
  const bad = new HandError('BAD_PARAMS', `Khoá mã 2 lớp của ${s.name} không hợp lệ, cần sửa trong Cài đặt › Bí mật`)
  if (!f.totp || !f.value) throw bad
  // Kiểm lại đủ như lúc lưu (khoá base32, thuật toán, số chữ số, chu kỳ) bằng chính parseTotp.
  const q = new URLSearchParams({ secret: f.value, algorithm: String(f.totp.algorithm), digits: String(f.totp.digits), period: String(f.totp.period) })
  try { return parseTotp(`otpauth://totp/x?${q}`) } catch (e) { if (e instanceof TotpError) throw bad; throw e }
}

/** Sinh mã hiện tại (chờ chu kỳ sau nếu sắp hết hạn) và giữ mã trong bộ che 2 chu kỳ. Không bao giờ trả mã cho model. */
async function freshCode(d: { ephemeral?: EphemeralSecrets }, spaceId: string, s: UsableSecret, t: Totp, signal?: AbortSignal): Promise<string> {
  const at = Date.now()
  let c = await totpCode(t, at)
  if (c.remainingMs < TOTP_MIN_LEFT_MS) {
    // Sinh lại ở thời điểm không sớm hơn ranh chu kỳ đã biết: đồng hồ hay timer lệch vài mili giây cũng không ra lại mã cũ.
    const next = at + c.remainingMs
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve() }, c.remainingMs + 50)
      const stop = () => { clearTimeout(timer); resolve() }
      signal?.addEventListener('abort', stop, { once: true })
    })
    throwIfCancelled(signal, 'fill_secret')
    c = await totpCode(t, Math.max(Date.now(), next))
  }
  d.ephemeral?.hold(spaceId, s.name, c.code, 2 * t.period * 1000)
  return c.code
}

/** fill_secret: gõ giá trị bí mật vào trang khi origin trang khớp bí mật; login điền đủ các trường. Model chỉ thấy tên. */
export async function fillSecret(d: { db: Db; master: Buffer; manager: Pick<ComputerManager, 'call'>; ephemeral?: EphemeralSecrets }, botId: string, name: string, ref?: string, runId?: string, signal?: AbortSignal, session?: SessionKey): Promise<string> {
  const opts = { signal, session }
  const s = await secretByName(d, { botId, runId, name })
  let snap: Snap | undefined
  // text cũ không có origin vẫn điền như 2C; mọi trường hợp khác phải khớp origin trang đang mở.
  if (s.kind !== 'text' || s.origins.length) {
    if (!s.origins.length) throw new HandError('DENIED', `bí mật "${name}" kiểu ${s.kind} không điền vào trang được`)
    snap = await d.manager.call<Snap>(botId, 'browser.snapshot', { botId }, 15_000, opts)
    if (!originAllowed(s.origins, String(snap.url ?? ''))) throw new HandError('DENIED', 'trang hiện tại không thuộc origin của bí mật')
  }
  if (s.kind === 'login') {
    const els = snap?.elements ?? []
    const OTP = /otp|one-time|2fa|mfa|totp|verification|authenticat|code|mã|xác (minh|thực)/i
    const taken = new Set<string>()
    const free = (e: { ref: string }) => !taken.has(e.ref)
    // Lượt 1: khớp theo selectorHint hay nhãn; một ô chỉ cho một trường.
    const direct = (f: SecretField) => {
      const hint = f.selectorHint ? norm(f.selectorHint) : ''
      return (hint && els.find((e) => free(e) && (e.ref === f.selectorHint || norm(e.name ?? '').includes(hint))))
        || els.find((e) => free(e) && norm(e.name ?? '').includes(norm(f.label)))
        || undefined
    }
    const found = new Map<SecretField, string>()
    for (const f of s.fields ?? []) { const el = direct(f); if (el) { found.set(f, el.ref); taken.add(el.ref) } }
    // Lượt 2: trường mã 2 lớp chưa khớp nhãn thì dò tên kiểu "Authentication code", nhưng chỉ khi trang không có trường chữ nào
    // (trang hỏi mã đứng riêng ở bước hai), chỉ trong ô nhập chữ còn trống: không đè ô tên đăng nhập, không nhắm link hay nút "Gửi mã".
    const textOnPage = (s.fields ?? []).some((f) => f.type !== 'totp' && found.has(f))
    if (!textOnPage) {
      for (const f of s.fields ?? []) {
        if (f.type !== 'totp' || found.has(f)) continue
        const el = els.find((e) => free(e) && TEXT_INPUT_ROLES.has(e.role ?? '') && OTP.test(norm(e.name ?? '')))
        if (el) { found.set(f, el.ref); taken.add(el.ref) }
      }
    }
    // Trang đăng nhập thường hỏi mã ở bước hai: chỉ điền trường có ô trên trang này.
    const plan = (s.fields ?? []).flatMap((f) => { const ref = found.get(f); return ref ? [{ f, ref, totp: f.type === 'totp' ? totpOf(s, f) : undefined }] : [] })
    if (!plan.length) throw new HandError('BAD_PARAMS', `không tìm thấy ô nào trên trang cho bí mật "${name}"`)
    for (const x of plan) checkFrame(s.origins, snap, x.ref)
    for (const x of plan) {
      throwIfCancelled(signal, 'fill_secret') // huỷ giữa các trường thì dừng, không điền tiếp
      const value = x.totp ? await freshCode(d, s.spaceId, s, x.totp, signal) : x.f.value
      await fillField(d.manager, botId, x.ref, value, opts)
    }
    return `Đã điền bí mật ${name}: ${plan.map((x) => x.f.label).join(', ')}.`
  }
  if (!ref) throw new HandError('BAD_PARAMS', 'thiếu ref')
  if (snap) checkFrame(s.origins, snap, ref)
  throwIfCancelled(signal, 'fill_secret')
  await fillField(d.manager, botId, ref, s.value, opts)
  return `Đã điền bí mật ${name} vào ${ref}.`
}

/** Mã người dùng gửi qua ô an toàn: gõ vào ô đang chọn trên màn, không lưu ở đâu. */
export async function typeIntoFocused(d: { manager: Pick<ComputerManager, 'call'> }, botId: string, value: string, submit: boolean) {
  const actions: Array<Record<string, unknown>> = [{ type: 'type', text: value }]
  if (submit) actions.push({ type: 'key', key: 'Return' })
  await d.manager.call(botId, 'input.act', { botId, actions }, 30_000)
}
