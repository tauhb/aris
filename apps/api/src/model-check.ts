import { ORPCError } from '@orpc/server'
import { eq } from 'drizzle-orm'
import { personalProvidersAllowed, readChain, schema, usableChain, type Db } from '@aris/db'

export const PERSONAL_OFF = 'Công ty đã tắt nhà cung cấp riêng. Hãy đổi sang model của công ty.'
const NO_USABLE = 'Bot không còn model nào dùng được. Hãy chọn model khác.'

/** Bot cần ít nhất một model còn dùng được trong chuỗi; hết cả chuỗi thì báo đúng nguyên nhân: công ty tắt, nhà cung cấp đã xoá, hay bot chưa từng có model. */
export async function assertUsableModel(db: Pick<Db, 'select'>, b: { id: string; orgId: string; spaceId: string; modelProvider: string | null; modelId: string | null; engine?: string; agentComputerId?: string | null }): Promise<void> {
  // Bot chạy bằng CLI không có chuỗi; máy tắt hay công ty tắt thì lượt báo lỗi có hướng dẫn.
  if (b.engine === 'agent' && b.agentComputerId) return
  if ((await usableChain(db, b)).length) return
  const chain = await readChain(db, b.id)
  if (!chain.length) throw new ORPCError('PRECONDITION_FAILED', { message: 'Bot chưa có model. Hãy kết nối model trước.' })
  const creds = await db.select({ id: schema.modelCredential.id, spaceId: schema.modelCredential.spaceId }).from(schema.modelCredential).where(eq(schema.modelCredential.orgId, b.orgId))
  const hasOff = !(await personalProvidersAllowed(db, b.orgId)) && chain.some((e) => creds.some((c) => c.id === e.credentialId && c.spaceId === b.spaceId))
  throw new ORPCError('PRECONDITION_FAILED', { message: hasOff ? PERSONAL_OFF : NO_USABLE })
}
