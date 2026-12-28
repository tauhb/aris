// NC24: đồng ý cho quy trình tự làm thao tác ghi qua kết nối. Danh sách đồng ý luôn so lại với đồ đang xuất bản/chạy, khoá băm lại từ đồ.
// NC25 (T3): danh sách gồm cả thao tác ghi của cây workflow con theo bản ghim (`writesOfTree`); người bật cha đồng ý cho chúng như của chính cha.
import { eq, inArray } from 'drizzle-orm'
import { graphIdsToNames, type Graph, type Step } from '@aris/contracts/workflows'
import { parseConsent, schema, writesOfTree, WorkflowError, type ConsentItem, type TreeWrite, type Tx } from '@aris/db'

export interface WriteView { stepId: string; stepName: string; label: string; op: string; via: TreeWrite['via']; key: string; /** Băm khoá + toàn bộ tham số. */ sig: string; /** Tham số rút gọn dạng chữ thuần (`tên: giá trị; …`) cho người đồng ý đọc. */ args: string
  /** NC25: thao tác nằm trong workflow con này. */ childName?: string; childId?: string; childVersion?: number }

const ARGS_MAX = 400
const ARG_VALUE_MAX = 80
/** Tham số của bước ghi cho người đồng ý đọc: `tên: giá trị; ...`, chữ thuần, mỗi giá trị rút gọn, tổng tối đa 400 ký tự. Biến `{{…}}` giữ nguyên chữ. */
export function argsSummary(step: Step | undefined): string {
  const args = (step?.config as { args?: unknown } | null | undefined)?.args
  if (!args || typeof args !== 'object' || Array.isArray(args)) return ''
  const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t)
  const one = ([k, v]: [string, unknown]) => `${cut(k, 40)}: ${cut((typeof v === 'string' ? v : JSON.stringify(v ?? null)).replace(/\s+/g, ' '), ARG_VALUE_MAX)}`
  return cut(Object.entries(args).map(one).join('; '), ARGS_MAX)
}


/** Thao tác ghi kèm nhãn cho người đọc: tên nguồn, và tài khoản khi dùng kết nối dùng chung. Thao tác của workflow con lấy tham số từ bản con. */
export async function labelled(tx: Tx, writes: TreeWrite[], graph: Graph): Promise<WriteView[]> {
  if (!writes.length) return []
  // Tham số cho người đọc dùng tên bước ({{Bắt đầu.ten}}), không phải mã thô; khoá đồng ý vẫn băm từ đồ gốc.
  const nameOf = (g: Graph) => { try { return graphIdsToNames(g) } catch { return g } }
  const graphs = new Map<string | undefined, Graph>([[undefined, nameOf(graph)]])
  for (const vid of new Set(writes.flatMap((w) => (w.versionId ? [w.versionId] : [])))) {
    const [v] = await tx.select({ graph: schema.workflowVersion.graph }).from(schema.workflowVersion).where(eq(schema.workflowVersion.id, vid))
    if (v) graphs.set(vid, nameOf(v.graph))
  }
  const cs = await tx.select({ id: schema.connector.id, label: schema.connector.label }).from(schema.connector).where(inArray(schema.connector.id, [...new Set(writes.map((w) => w.connectorId))]))
  const sharedIds = writes.flatMap((w) => (w.via.kind === 'shared' ? [w.via.connectionId] : []))
  const accs = sharedIds.length ? await tx.select({ id: schema.connection.id, account: schema.connection.accountLabel }).from(schema.connection).where(inArray(schema.connection.id, sharedIds)) : []
  return writes.map((w) => {
    const base = cs.find((c) => c.id === w.connectorId)?.label ?? 'Nguồn đã xoá'
    const acc = w.via.kind === 'shared' ? accs.find((a) => a.id === (w.via as { connectionId: string }).connectionId)?.account : undefined
    return { stepId: w.stepId, stepName: w.stepName, label: acc ? `${base} · ${acc}` : base, op: w.op, via: w.via, key: w.key, sig: w.sig, args: argsSummary(graphs.get(w.versionId)?.steps.find((x) => x.id === w.stepId)),
      ...(w.childName ? { childName: w.childName } : {}), ...(w.childId ? { childId: w.childId, childVersion: w.childVersion } : {}) }
  })
}

/** Mục đồng ý từ hộp đồng ý. Chuỗi trơn là khoá của web cũ: thiếu chữ ký nên không bao giờ phủ thao tác nào. */
export type ConsentGiven = Array<string | { key: string; sig: string | null }>
const asItems = (g: ConsentGiven | undefined): ConsentItem[] => (g ?? []).map((x) => (typeof x === 'string' ? { key: x, sig: null } : { key: x.key, sig: x.sig }))
const pair = (i: ConsentItem) => `${i.key}\u0000${i.sig}`

/**
 * Kiểm đồng ý của `userId` cho các thao tác ghi trong `graph` và cây workflow con theo bản ghim `children`. `given`: mục từ hộp đồng ý; mục có chữ ký phải là (khoá, chữ ký) của cây
 * (giả hay cũ bị từ chối kèm danh sách đầy đủ), mục không chữ ký (web cũ) tính là thiếu.
 * Đồng ý đã lưu của chính người này (workflow.consent) tính là đã đồng ý nếu khớp (khoá, chữ ký); đồng ý dạng cũ (không chữ ký) chỉ phủ thao tác của chính đồ khi `versionId` là bản nó còn hiệu lực
 * (không bao giờ phủ thao tác của con: con có sau đồng ý dạng cũ).
 * Đổi tham số, nên đổi chữ ký, là thiếu: chỉ thao tác đó bị hỏi lại. Thiếu thì NEED_CONSENT kèm danh sách chưa đồng ý.
 * Trả mục (khoá, chữ ký) của mọi thao tác ghi trong cây (không có thao tác ghi: rỗng, không bắt buộc đồng ý).
 */
export async function requireConsent(tx: Tx, o: { userId: string; stored: unknown; graph: Graph; /** NC25: bản con đã ghim `{stepId: versionId}`. */ children?: Record<string, string> | null | undefined
  given?: ConsentGiven | undefined; /** Phiên bản của đồ đang kiểm (đã xuất bản); chưa có (đang xuất bản) thì đồng ý dạng cũ không phủ. */ versionId?: string | null | undefined }): Promise<ConsentItem[]> {
  const writes = await writesOfTree(tx, o.graph, o.children)
  const required = new Map(writes.map((w) => [pair({ key: w.key, sig: w.sig }), { key: w.key, sig: w.sig }]))
  const fail = async (list: TreeWrite[]) => { throw new WorkflowError('INVALID', 'Cần đồng ý cho quy trình tự làm các thao tác ghi qua kết nối', { code: 'NEED_CONSENT', writes: await labelled(tx, list, o.graph) }) }
  const given = asItems(o.given)
  if (given.some((i) => i.sig !== null && !required.has(pair(i)))) await fail(writes)
  const stored = parseConsent(o.stored)
  const mine = stored?.userId === o.userId ? stored : null
  const covered = (w: TreeWrite) => given.some((i) => i.key === w.key && i.sig === w.sig)
    || !!mine?.items.some((i) => i.key === w.key && (i.sig === null ? !w.versionId && !!o.versionId && mine.versionId === o.versionId : i.sig === w.sig))
  const missing = writes.filter((w) => !covered(w))
  if (missing.length) await fail(missing)
  return [...required.values()]
}

/** Mục (khoá, chữ ký) của `given` có trong danh sách thao tác ghi `writes`, bỏ mục lạ và mục thiếu chữ ký. */
export function givenIn(writes: TreeWrite[], given: ConsentGiven | undefined): ConsentItem[] {
  const req = new Set(writes.map((w) => pair({ key: w.key, sig: w.sig })))
  const seen = new Set<string>()
  return asItems(given).filter((i) => i.sig !== null && req.has(pair(i)) && !seen.has(pair(i)) && !!seen.add(pair(i)))
}
