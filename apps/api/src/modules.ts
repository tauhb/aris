import { ORPCError } from '@orpc/server'
import { orgModules } from '@aris/db'
import type { ModuleKey } from '@aris/contracts/modules'
import type { AppDeps } from './app.ts'

/** Cổng API của lớp Module: module công ty đang tắt thì FORBIDDEN 'FEATURE_OFF' (mã cũ của Chăm sóc khách). */
export async function needModule(ctx: { deps: AppDeps; orgId: string }, key: ModuleKey): Promise<void> {
  if (!(await orgModules(ctx.deps.systemDb, ctx.orgId))[key]) throw new ORPCError('FORBIDDEN', { message: 'FEATURE_OFF', data: { module: key } })
}
