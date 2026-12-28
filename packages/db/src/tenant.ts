import { sql } from 'drizzle-orm'
import type { Db } from './client.ts'

export interface Tenant { userId: string; orgId: string }
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/** Chạy fn trong một transaction có app.user_id/app.org_id cục bộ; RLS lọc theo hai giá trị này. */
export function withTenant<T>(db: Db, t: Tenant, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.user_id', ${t.userId}, true), set_config('app.org_id', ${t.orgId}, true)`)
    return fn(tx)
  })
}
