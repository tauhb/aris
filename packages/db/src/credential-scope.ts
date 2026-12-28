import { eq } from 'drizzle-orm'
import type { Db } from './client.ts'
import { modelCredential } from './schema/app.ts'
import { organization } from './schema/auth.ts'

/** Phạm vi của một nhà cung cấp model: `spaceId` null là của công ty, có giá trị là của riêng chủ space cá nhân đó. */
export interface CredentialScope { spaceId: string | null; ownerId: string }
export interface CredentialActor { userId: string; role: 'owner' | 'admin' | 'member' }

export const isAdminRole = (role: CredentialActor['role']) => role === 'owner' || role === 'admin'

/** Runner của space này có được dùng nhà cung cấp không. Công ty tắt thì nhà cung cấp riêng ngừng dùng, không bị xoá. */
export function usableBySpace(cred: Pick<CredentialScope, 'spaceId'>, spaceId: string, allowPersonal: boolean): boolean {
  if (cred.spaceId === null) return true
  return allowPersonal && cred.spaceId === spaceId
}

/** Được sửa, kiểm tra: công ty thì owner và admin, riêng thì chỉ chủ. */
export function canManageCredential(cred: CredentialScope, actor: CredentialActor): boolean {
  return cred.spaceId === null ? isAdminRole(actor.role) : cred.ownerId === actor.userId
}

/** Được xoá: như trên, và admin xoá được nhà cung cấp riêng khi có sự cố (không xem được khoá). */
export function canRemoveCredential(cred: CredentialScope, actor: CredentialActor): boolean {
  return canManageCredential(cred, actor) || isAdminRole(actor.role)
}

/** Công ty có cho dùng nhà cung cấp riêng không. */
export async function personalProvidersAllowed(db: Pick<Db, 'select'>, orgId: string): Promise<boolean> {
  const [o] = await db.select({ allow: organization.allowPersonalProviders }).from(organization).where(eq(organization.id, orgId))
  return o?.allow ?? false
}

/** Gọi thẳng /chat/completions bằng apiKey được không. Gói ChatGPT thì không: cột apiKey chứa token, chỉ gateway biết dùng. */
export const directlyCallable = (c: { authKind: string }) => c.authKind === 'api_key'

/** Mọi nhà cung cấp một space dùng được: runner, chọn model cho bot, vision và approval đều đi qua đây. */
export async function credentialsForSpace(db: Pick<Db, 'select'>, orgId: string, spaceId: string) {
  const allow = await personalProvidersAllowed(db, orgId)
  return (await db.select().from(modelCredential).where(eq(modelCredential.orgId, orgId))).filter((c) => usableBySpace(c, spaceId, allow))
}
