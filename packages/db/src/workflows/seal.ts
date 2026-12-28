// NC19: mã hoá dữ liệu workflow bằng khoá space. Bản mã là text; AAD gắn id dòng và space nên không đem đổi chỗ được.
import { eq } from 'drizzle-orm'
import { WORKFLOW_LIMITS } from '@aris/contracts/workflows'
import { openJson, sealJson, unwrapSpaceKey } from '../crypto.ts'
import { spaceKey } from '../schema/app.ts'
import type { Db } from '../client.ts'
import type { Tx } from '../tenant.ts'

export class WorkflowError extends Error {
  constructor(public code: 'NOT_FOUND' | 'STALE' | 'INVALID' | 'LIMIT' | 'FORBIDDEN' | 'CONFLICT', message: string, public data?: Record<string, unknown>) { super(message) }
}

/** Khoá dữ liệu của space (đã giải bọc bằng khoá chủ). */
export async function wfKey(q: Tx | Db, master: Buffer, spaceId: string): Promise<Buffer> {
  const [k] = await (q as Db).select().from(spaceKey).where(eq(spaceKey.spaceId, spaceId))
  if (!k) throw new Error(`space ${spaceId} chưa có data key`)
  return unwrapSpaceKey(master, k.wrappedKey, spaceId)
}

export const wfAad = {
  pins: (id: string, s: string) => `workflow:${id}:${s}:pins`,
  runInput: (id: string, s: string) => `workflow_run:${id}:${s}`,
  step: (id: string, s: string, f: 'input' | 'output' | 'state') => `workflow_step_run:${id}:${s}:${f}`,
  proposal: (id: string, s: string, edited = false) => `workflow_approval:${id}:${s}${edited ? ':edited' : ''}`,
  bindings: (id: string, s: string) => `workflow_approval:${id}:${s}:bindings`,
  event: (id: number, s: string) => `workflow_event:${id}:${s}`,
  /** NC25: từng dòng của thẻ duyệt lô (niêm riêng, AAD có số dòng nên không đổi chỗ được), và giấy phép duyệt lô của lần chạy con. */
  items: (id: string, s: string, row: number) => `workflow_approval:${id}:${s}:items:${row}`,
  grants: (id: string, s: string) => `workflow_run:${id}:${s}:grants`,
}

/** Mã hoá một giá trị JSON; quá 64 KB thì LIMIT. */
export function sealData(key: Buffer, value: unknown, aad: string): string {
  if (Buffer.byteLength(JSON.stringify(value) ?? 'null') > WORKFLOW_LIMITS.stepDataBytes) {
    throw new WorkflowError('LIMIT', `Dữ liệu quá ${WORKFLOW_LIMITS.stepDataBytes / 1024} KB`)
  }
  return sealJson(key, value, aad)
}

export function openData<T = unknown>(key: Buffer, sealed: string | null, aad: string): T | null {
  return sealed == null ? null : openJson<T>(key, sealed, aad)
}
