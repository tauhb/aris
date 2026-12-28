import { eq, sql } from 'drizzle-orm'
import type { Db } from './client.ts'
import { newWrappedOrgKey, unwrapOrgKey } from './crypto.ts'
import { orgKey } from './schema/app.ts'
import type { Tx } from './tenant.ts'

/**
 * Khoá công ty (mã hoá skill công ty). aris_app (tenant) không có quyền SELECT org_key: đọc qua aris_org_key
 * (SECURITY DEFINER, chỉ trả khoá của đúng công ty của phiên). systemDb là chủ bảng nên đọc thẳng.
 * Chưa có thì tạo: chỉ systemDb tạo được; hai lời gọi cùng lúc giữ một dòng nhờ ON CONFLICT rồi đọc lại.
 * Hỏi current_user trước rồi mới chọn đường: một câu có nhắc tới org_key bị Postgres kiểm quyền với aris_app dù nhánh không chạy.
 */
export async function orgKeyFor(tx: Tx | Db, master: Buffer, orgId: string): Promise<Buffer> {
  const isApp = (await tx.execute<{ u: string }>(sql`select current_user as u`)).rows[0]?.u === 'aris_app'
  const read = async (): Promise<string | null> => {
    if (isApp) return (await tx.execute<{ k: string | null }>(sql`select aris_org_key(${orgId}) as k`)).rows[0]?.k ?? null
    const [row] = await tx.select({ k: orgKey.wrappedKey }).from(orgKey).where(eq(orgKey.orgId, orgId))
    return row?.k ?? null
  }
  let wrapped = await read()
  if (!wrapped && !isApp) {
    await tx.insert(orgKey).values({ orgId, wrappedKey: newWrappedOrgKey(master, orgId) }).onConflictDoNothing()
    wrapped = await read()
  }
  if (!wrapped) throw new Error(`công ty ${orgId} chưa có khoá công ty`)
  return unwrapOrgKey(master, wrapped, orgId)
}
