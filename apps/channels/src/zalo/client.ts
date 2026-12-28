// Ranh giới với zca-js: bộ nối và lớp quản lý chỉ thấy interface này. Test dùng FakeZalo (@aris/testkit) cùng hình.
import type { ZaloSessionCred } from '@aris/db'

export type ZaloCred = ZaloSessionCred
export interface ZaloAccount { uid: string; name: string; phone: string | null }
export type ZaloQrEvent = { type: 'qr'; image: string } | { type: 'scanned'; name: string } | { type: 'expired' } | { type: 'declined' }
/** Một lượt quét mã: `done` xong khi người dùng xác nhận trên điện thoại; ném lỗi kind 'aborted' khi huỷ. */
export interface ZaloQrLogin {
  done: Promise<ZaloConn>
  /** Xin mã mới. CHỈ gọi đồng bộ ngay trong lúc xử lý sự kiện `expired` (zca-js chỉ giữ hành động retry trong callback đó). */
  retry(): void
  abort(): void
}
export interface ZaloRawMessage {
  threadId: string; group: boolean; isSelf: boolean; msgId: string; fromUid: string; fromName: string
  msgType: string; content: unknown; mentionUids: string[]; quoteOwnerUid: string | null; ts: number
}
export interface ZaloGroupEvent { type: 'join' | 'leave' | 'remove_member'; groupId: string; title: string; memberUids: string[] }
export interface ZaloHandlers {
  message(m: ZaloRawMessage): void
  old(ms: ZaloRawMessage[], group: boolean): void
  group(e: ZaloGroupEvent): void
  /** Websocket đã có khoá giải mã: lúc này mới xin tin cũ được. */
  ready(): void
  closed(code: number): void
  error(e: unknown): void
}
export interface ZaloConn {
  account(): Promise<ZaloAccount>
  credentials(): ZaloCred
  listen(h: ZaloHandlers): void
  requestOld(group: boolean, lastMsgId: string | null): void
  groupName(groupId: string): Promise<string>
  sendText(threadId: string, group: boolean, text: string): Promise<{ msgId: string }>
  sendFile(threadId: string, group: boolean, file: { name: string; data: Buffer }, caption?: string): Promise<{ msgId: string }>
  leaveGroup(groupId: string): Promise<void>
  close(): void
}
export interface ZaloClient {
  loginQr(onEvent: (e: ZaloQrEvent) => void): ZaloQrLogin
  login(cred: ZaloCred): Promise<ZaloConn>
}
/** zca-js CloseReason: DuplicateConnection (đăng nhập nơi khác), KickConnection. Không tự nối lại. */
export const CLOSE_DUPLICATE = 3000
export const CLOSE_KICK = 3003
export const isKick = (code: number) => code === CLOSE_DUPLICATE || code === CLOSE_KICK
export class ZaloLoginError extends Error {
  constructor(public kind: 'network' | 'auth' | 'aborted', message: string) { super(message); this.name = 'ZaloLoginError' }
}
/** Đọc theo trường `kind` (FakeZalo ném lỗi thường có kind), không theo instanceof. Không rõ thì coi là mạng (thử lại, không đánh kicked nhầm). */
export const loginErrorKind = (e: unknown): ZaloLoginError['kind'] => {
  const k = (e as { kind?: unknown })?.kind
  return k === 'auth' || k === 'aborted' ? k : 'network'
}
