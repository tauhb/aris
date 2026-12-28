// NC20: đánh giá câu trả lời của cả tổ chức cho quản trị. orgId lấy từ context, không từ đầu vào.
import { listRatings, notificationPolicyOf, ratingSummary } from '@aris/db'
import type { RatingFilter } from '@aris/contracts'
import { needAdmin, type AdminCtx } from './guard.ts'
import { checkCursor } from '../ratings.ts'

export async function adminRatingsSummary(ctx: AdminCtx, input: { days: 7 | 30 | 90 }) {
  needAdmin(ctx)
  const sys = ctx.deps.systemDb
  const { timezone: tz } = await notificationPolicyOf(sys, ctx.orgId)
  return ratingSummary(sys, { orgId: ctx.orgId, days: input.days, tz })
}

export async function adminRatingsList(ctx: AdminCtx, input: { filter: typeof RatingFilter._output; cursor?: string | null }) {
  needAdmin(ctx)
  return listRatings(ctx.deps.systemDb, ctx.deps.env.masterKey, { orgId: ctx.orgId, filter: input.filter, cursor: checkCursor(input.cursor) })
}
