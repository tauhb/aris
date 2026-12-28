import { z } from 'zod'
import { frameAncestors } from './widget.ts'
import { FieldZ, RunStatusZ } from './workflows.ts'

export const APP_LIB_VERSION = '1'
export const APP_LIMITS = {
  htmlMaxBytes: 2 * 1024 * 1024, assetsMax: 10, assetsMaxBytes: 5 * 1024 * 1024,
  keepVersions: 20, unlockTtlMs: 12 * 3600_000, failMax: 5, failWindowMs: 15 * 60_000,
} as const

export const AppSlugZ = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'Tên trang chỉ gồm chữ thường không dấu, số, gạch ngang; tối đa 64 ký tự.')

const ASSET = /^[a-z0-9][a-z0-9._-]{0,63}\.(png|jpe?g|webp|gif|svg|woff2?)$/
export const assetNameOk = (name: string): boolean => ASSET.test(name) && !name.includes('..')

const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  svg: 'image/svg+xml', woff2: 'font/woff2', woff: 'font/woff',
}
export const assetMime = (name: string): string => MIME[name.split('.').pop() ?? ''] ?? 'application/octet-stream'

/** CSP của trang App: sandbox không same-origin, không mạng ra ngoài. `embed: null` (có mật khẩu hoặc không nhúng được) → 'none'. */
export function appCsp(o: { lib: string; asset: string; embed: string[] | null }): string {
  return [
    'sandbox allow-scripts allow-modals',
    "default-src 'none'",
    `script-src 'unsafe-inline' ${o.lib}`,
    `style-src 'unsafe-inline' ${o.lib}`,
    `img-src data: ${o.asset} ${o.lib}`,
    `font-src ${o.lib} ${o.asset}`,
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "frame-src 'none'",
    `frame-ancestors ${o.embed === null ? "'none'" : frameAncestors(o.embed)}`,
  ].join('; ')
}

export const AppPageZ = z.object({
  id: z.string(),
  botId: z.string(),
  botName: z.string(),
  slug: AppSlugZ,
  title: z.string(),
  latestVersion: z.number().int().nonnegative(),
  pinnedVersion: z.number().int().nonnegative().nullable(),
  public: z.boolean(),
  hasPassword: z.boolean(),
  expiresAt: z.string().nullable(),
  expired: z.boolean(),
  embedOrigins: z.array(z.string()),
  viewCount: z.number().int().nonnegative(),
  lastViewedAt: z.string().nullable(),
  updatedAt: z.string(),
  archivedAt: z.string().nullable(),
  publicUrl: z.string().nullable(),
})
export type AppPage = z.infer<typeof AppPageZ>

export const AppVersionZ = z.object({
  id: z.string(),
  n: z.number().int().positive(),
  size: z.number().int().nonnegative(),
  assetCount: z.number().int().nonnegative(),
  by: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('bot'), runId: z.string().nullable() }),
    z.object({ kind: z.literal('user'), name: z.string() }),
  ]),
  restoredFrom: z.number().int().positive().nullable(),
  createdAt: z.string(),
  pinned: z.boolean(),
})
export type AppVersion = z.infer<typeof AppVersionZ>

/** Thẻ xem trước trang App trong chat. */
export type AppPreviewCard = { kind: 'app-preview'; id: string; pageId: string; title: string; version: number; public: boolean }

/** Thẻ duyệt xin mở link công khai trang App. */
export type AppPublicCard = {
  kind: 'app-public'; id: string; botId: string; pageId: string; title: string; version: number;
  pin: boolean; needPassword: boolean; expiresAt: string | null; tainted: boolean;
  state: 'waiting' | 'approved' | 'denied' | 'expired'; decidedBy?: string
  /** Bản mới nhất đọc dữ liệu bảng: liệt kê bảng và cột mà ai có link đều xem được. */
  dataWarning?: string
}

// ---- NC25b: trang App gọi workflow (spec mục 13) ----

/** Mã ngắn của workflow gắn vào trang (trùng `APP_LINK_KEY` ở db): chữ thường, số, gạch ngang, 1 đến 40 ký tự. */
export const AppLinkKeyZ = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/, 'Mã chỉ gồm chữ thường không dấu, số và gạch ngang, tối đa 40 ký tự.')
export const APP_CALL = {
  /** Tin của trang tối đa 16 KB (đo theo JSON, UTF-8). */
  msgMaxBytes: 16 * 1024,
  /** Trần: lần gọi mỗi phút mỗi người, mỗi giờ mỗi trang (bộ đếm trong bộ nhớ của API). */
  perUserMinute: 10, perPageHour: 60,
  /** Đợi kết quả tối đa khi workflow cho trang đọc kết quả. */
  outputWaitMs: 30_000,
  /** R5: tối đa một hộp xác nhận mỗi 2 giây; từ chối 3 lần liền thì tắt tới khi tải lại. */
  dialogGapMs: 2_000, declineMax: 3,
  /** Thư viện của trang: khung phải báo đã nhận (workflow.ack) trong khoảng này, không thì HET_GIO (không có khung: ảnh nhỏ, khung chưa nghe). */
  ackMs: 3_000,
  /**
   * Từ lúc người bấm Chạy tới khi có kết quả: dài hơn lâu nhất máy chủ có thể mất (gọi runtime tối đa 30 giây, WORKFLOW_CALL_TIMEOUT_MS ở api,
   * rồi đợi kết quả outputWaitMs 30 giây) cộng đường truyền. aris-app.js là tệp tĩnh nên chép số này (test so khớp).
   */
  runReplyMs: 90_000,
} as const
/** Giá trị trang gửi: chữ, số, đúng/sai (không đối tượng, không mảng). */
export const AppInputsZ = z.record(z.string().max(40), z.union([z.string(), z.number(), z.boolean()]))
/** trang → khung. `strict`: thừa trường là sai dạng. */
export const AppRunMsgZ = z.object({ aris: z.literal('workflow.run'), v: z.literal(1), id: z.string().min(1).max(40), key: z.string().max(40), inputs: AppInputsZ }).strict()
export type AppRunMsg = z.infer<typeof AppRunMsgZ>
/**
 * Mã lỗi trang nhận (không bao giờ có lời chi tiết). Khung: TU_CHOI (người bấm Không chạy), DA_TAT (từ chối 3 lần, tải lại trang để dùng lại),
 * DANG_BAN (đang có hộp, hoặc chưa đủ 2 giây), BAN_CU (đang xem bản không phải bản mới nhất hay bản ghim), KHONG_GAN (mã chưa gắn), DAU_VAO_SAI.
 * Thư viện: CAN_DANG_NHAP (không xem trong Aris), HET_GIO (khung không trả lời trong hạn).
 * Máy chủ: KHONG_THAY, BAN_CU, KHONG_GAN, DANG_TAT (workflow tắt, lưu trữ, không còn là Được gọi), NGUOI_BAT_ROI, QUA_TRAN, DAU_VAO_SAI, LOI.
 */
export const APP_CALL_CODES = ['TU_CHOI', 'DA_TAT', 'DANG_BAN', 'BAN_CU', 'KHONG_GAN', 'KHONG_THAY', 'DANG_TAT', 'NGUOI_BAT_ROI', 'QUA_TRAN', 'DAU_VAO_SAI', 'CAN_DANG_NHAP', 'HET_GIO', 'LOI'] as const
export type AppCallCode = (typeof APP_CALL_CODES)[number]
/** khung → trang: đã nhận lời gọi; `ask` đang hỏi người (thư viện không đặt hạn khi người đang cân nhắc), `run` người đã bấm Chạy (đặt hạn runReplyMs). */
export type AppAckMsg = { aris: 'workflow.ack'; v: 1; id: string; phase: 'ask' | 'run' }
/** khung → trang. */
export type AppResultMsg = { aris: 'workflow.result'; v: 1; id: string; ok: boolean; runId?: string; status?: string; output?: unknown; code?: AppCallCode }

/** Workflow gắn vào trang, như thành viên space thấy (để khung dựng hộp xác nhận và phần gắn trong trang). */
export const AppWorkflowLinkZ = z.object({
  workflowId: z.string(), key: z.string(), name: z.string(),
  /** Gọi được lúc này: đang bật, chưa lưu trữ, bản hiện hành là Được gọi, người bật còn trong space. */
  callable: z.boolean(),
  fields: z.array(FieldZ.pick({ key: true, name: true, type: true, required: true })),
  runAsName: z.string().nullable(),
  /** Workflow cho trang đọc kết quả (cài ở workflow). */
  output: z.boolean(),
})
export type AppWorkflowLink = z.infer<typeof AppWorkflowLinkZ>
export const AppWorkflowsZ = z.object({
  items: z.array(AppWorkflowLinkZ),
  /** Người xem gắn/bỏ gắn được (điều khiển bot của trang) và trang chưa lưu trữ. */
  canLink: z.boolean(),
  /** Workflow Được gọi trong space chưa gắn (chỉ khi canLink). */
  candidates: z.array(z.object({ id: z.string(), name: z.string() })),
})
export const AppRunInputZ = z.object({
  pageId: z.string().max(200), versionId: z.string().max(200), key: z.string().max(40), inputs: AppInputsZ, requestId: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
})
export const AppRunOutputZ = z.object({ runId: z.string(), status: RunStatusZ, output: z.unknown().optional() })
