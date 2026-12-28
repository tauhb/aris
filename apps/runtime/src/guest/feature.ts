import { eq } from 'drizzle-orm'
import { featureOn, schema, type Db } from '@aris/db'

/** NC4: cổng runtime của công tắc Chăm sóc khách. orgId lấy từ hội thoại khách (lượt) hoặc từ bot (tóm tắt); không tìm thấy thì để chạy tiếp (nơi sau báo lỗi đúng). */
export async function guestCareOn(db: Db, p: { botId: string; channelThreadId?: string }): Promise<boolean> {
  let orgId: string | undefined
  if (p.channelThreadId) [{ orgId } = { orgId: undefined }] = await db.select({ orgId: schema.channelThread.orgId }).from(schema.channelThread).where(eq(schema.channelThread.id, p.channelThreadId))
  if (!orgId) [{ orgId } = { orgId: undefined }] = await db.select({ orgId: schema.bot.orgId }).from(schema.bot).where(eq(schema.bot.id, p.botId))
  return orgId ? featureOn(db, orgId, 'customer_care') : true
}
