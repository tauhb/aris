/** Một mục ở nguồn. `externalId` phải ổn định giữa các lần chạy (cùng mục thì cùng id). */
export interface RemoteItem { externalId: string; version: string; title: string; path: string; url: string; mime: string; size: number | null }
/**
 * Kết quả dò nguồn.
 * - `complete=false`: danh sách chưa đủ, runner KHÔNG được xoá mục vắng mặt.
 * - `gone`: externalId đã xác nhận bị xoá ở nguồn; runner xoá chúng kể cả khi `complete=false`.
 * - `failed`: mục dò được nhưng không dùng được (vd quá lớn). `externalId` (nếu có) là id của mục đó: runner không bao giờ xoá nguồn con có id này, kể cả khi `complete=true`.
 * - `skipped`: số mục bỏ qua có chủ ý (chuyển hướng ra ngoài phạm vi, 4xx khác, không có nội dung, định dạng không hỗ trợ), không phải lỗi.
 */
export interface Listing { items: RemoteItem[]; complete: boolean; skipped: number; note?: string; failed: Array<{ title: string; reason: string; externalId?: string }>; gone?: string[] }
export interface Downloaded { data: Buffer; mime: string }
/** `download` chỉ dùng được cho mục lấy từ lần `list()` gần nhất. */
export interface Lister { list(signal?: AbortSignal): Promise<Listing>; download(item: RemoteItem, signal?: AbortSignal): Promise<Downloaded> }
export type SyncErrorKind = 'auth' | 'gone' | 'temporary' | 'invalid'
export class SyncError extends Error { constructor(message: string, public kind: SyncErrorKind) { super(message); this.name = 'SyncError' } }
