import type { ApiAuth, ApiOperation } from '@aris/db'
import { cutText, DESC_MAX, finishParse, snakeId, uniqueIds, type ParseResult, type Skipped } from './ops.ts'

/**
 * Introspection rút gọn, sâu tối đa 7 tầng (nhiều endpoint giới hạn độ sâu, vd. GraphCDN trả 413 với câu introspection chuẩn):
 * kiểu trả về lồng 4 tầng (đủ cho `[T!]!`), kiểu đối số lồng 3 tầng (đối số nằm sâu hơn một tầng). Không lấy chỉ thị, giá trị enum hay inputFields.
 */
export const INTROSPECTION_QUERY = `query ArisIntrospection { __schema { queryType { name } mutationType { name } types { kind name fields(includeDeprecated: false) { name description args { name type { ...A } } type { ...T } } } } }
fragment T on __Type { kind name ofType { kind name ofType { kind name ofType { kind name } } } }
fragment A on __Type { kind name ofType { kind name ofType { kind name } } }`

interface TypeRef { kind: string; name: string | null; ofType?: TypeRef | null }
interface Field { name: string; description?: string | null; args?: Array<{ name: string; type: TypeRef }>; type: TypeRef }
interface GType { kind: string; name: string; fields?: Field[] | null }

const MAX_FIELDS = 30
const SELECT_PARAM = { type: 'array', items: { type: 'string' }, description: 'Trường muốn lấy, dạng a.b; bỏ trống thì lấy trường vô hướng sâu 2 tầng' }

const WRAPPER = new Set(['NON_NULL', 'LIST'])
/** Kiểu bị cắt vì câu introspection không lấy đủ tầng: còn vỏ NON_NULL/LIST mà không có kiểu bên trong. */
const truncated = (t: TypeRef): boolean => (WRAPPER.has(t.kind) ? !t.ofType || truncated(t.ofType) : false)
const unwrap = (t: TypeRef): TypeRef => (t.ofType && (t.kind === 'NON_NULL' || t.kind === 'LIST') ? unwrap(t.ofType) : t)
const render = (t: TypeRef): string => (t.kind === 'NON_NULL' ? `${render(t.ofType!)}!` : t.kind === 'LIST' ? `[${render(t.ofType!)}]` : t.name ?? 'String')
const SCALAR_JSON: Record<string, string> = { Int: 'integer', Float: 'number', String: 'string', ID: 'string', Boolean: 'boolean' }
function jsonOf(t: TypeRef): Record<string, unknown> {
  if (t.kind === 'NON_NULL') return jsonOf(t.ofType!)
  if (t.kind === 'LIST') return { type: 'array', items: jsonOf(t.ofType!) }
  if (t.kind === 'SCALAR') return { type: SCALAR_JSON[t.name ?? ''] ?? 'string' }
  if (t.kind === 'ENUM') return { type: 'string', description: `GraphQL enum ${t.name}` }
  return { type: 'object', description: `GraphQL input ${t.name}` }
}

export function parseIntrospection(body: unknown, o: { endpoint: string; auth: ApiAuth; title?: string }): ParseResult {
  const b = body as { data?: { __schema?: { queryType?: { name: string } | null; mutationType?: { name: string } | null; types?: GType[] } }; errors?: Array<{ message?: string }> } | null
  if (b?.errors?.length && !b.data?.__schema) return { kind: 'error', errors: [`Endpoint trả lỗi introspection: ${cutText(String(b.errors[0]?.message ?? ''), 200)}`] }
  const s = b?.data?.__schema
  if (!s || !Array.isArray(s.types)) return { kind: 'error', errors: ['Phản hồi introspection không có __schema'] }
  const types = new Map(s.types.map((t) => [t.name, t]))
  /** Chọn mặc định: trường vô hướng (và enum); trường đối tượng thì đi sâu khi còn tầng; bỏ trường có đối số bắt buộc. */
  const selection = (name: string, depth: number): string => {
    const t = types.get(name)
    if (t?.kind !== 'OBJECT') return t && (t.kind === 'INTERFACE' || t.kind === 'UNION') ? '__typename' : ''
    const parts: string[] = []
    for (const f of (t.fields ?? []).slice(0, MAX_FIELDS)) {
      if (f.args?.some((a) => a.type.kind === 'NON_NULL')) continue
      const inner = unwrap(f.type)
      if (inner.kind === 'SCALAR' || inner.kind === 'ENUM') parts.push(f.name)
      else if (depth > 1 && inner.name) { const sub = selection(inner.name, depth - 1); if (sub) parts.push(`${f.name} { ${sub} }`) }
    }
    return parts.join(' ')
  }
  const nextId = uniqueIds()
  const ops: ApiOperation[] = []
  const skipped: Skipped[] = []
  for (const [op, root] of [['query', s.queryType?.name], ['mutation', s.mutationType?.name]] as const) {
    const t = root ? types.get(root) : undefined
    for (const f of t?.fields ?? []) {
      if (f.name.startsWith('__')) continue
      if ((f.args ?? []).some((a) => truncated(a.type)) || truncated(f.type)) { skipped.push({ name: f.name, reason: 'Kiểu đối số lồng quá sâu, chưa đọc được' }); continue }
      const args = (f.args ?? []).map((a) => ({ name: a.name, type: render(a.type) }))
      const props: Record<string, unknown> = Object.fromEntries((f.args ?? []).map((a) => [a.name, jsonOf(a.type)]))
      const inner = unwrap(f.type)
      const objectLike = inner.kind === 'OBJECT' || inner.kind === 'INTERFACE' || inner.kind === 'UNION'
      if (objectLike) props.select = SELECT_PARAM
      const required = (f.args ?? []).filter((a) => a.type.kind === 'NON_NULL').map((a) => a.name)
      ops.push({
        id: nextId(snakeId(f.name)), name: f.name, description: cutText(f.description ?? '', DESC_MAX),
        kind: op === 'query' ? 'read' : 'write', enabled: true,
        params: { type: 'object', properties: props, ...(required.length ? { required } : {}) },
        graphql: { op, field: f.name, args, selection: objectLike && inner.name ? selection(inner.name, 2) : '' },
      })
    }
  }
  return finishParse({ title: o.title ?? new URL(o.endpoint).hostname, baseUrl: o.endpoint, auth: o.auth, ops, skipped })
}
