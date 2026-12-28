import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'

/** Space Cá nhân của người không còn trong công ty: việc nền (Kho, trí nhớ) không chạy cho nó nữa. */
export const departedSpaceSql = (spaceId: SQLWrapper): SQL => sql`exists (select 1 from space ps where ps.id = ${spaceId} and ps.is_personal
  and not exists (select 1 from member pm where pm.organization_id = ps.org_id and pm.user_id = ps.owner_id))`
