import { parse as parseYaml } from 'yaml'
import type { ApiAuth, ApiOperation } from '@aris/db'
import { cutText, DESC_MAX, finishParse, snakeId, uniqueIds, type ParseResult, type Skipped } from './ops.ts'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const METHODS = ['get', 'put', 'post', 'delete', 'patch', 'head'] as const
const MAX_ERRORS = 5
/** Schema tham số lớn hơn chừng này (JSON) thì chỉ giữ tầng đầu: find_tool chỉ hiện tầng đầu, tránh bản lưu phình. */
const PARAMS_MAX_CHARS = 20_000
const MSG = {
  notOpenApi: 'Không phải tệp OpenAPI 3.0, 3.1 hay Swagger 2.0 (thiếu trường "openapi" hoặc "swagger")',
  noPaths: 'Thiếu "paths"',
  noServer: 'Thiếu servers (địa chỉ gốc của API); dán đường dẫn tệp thay vì nội dung, hoặc thêm servers vào tệp',
  multipart: 'multipart / tải tệp lên chưa hỗ trợ', callback: 'callback chưa hỗ trợ', external: 'tham chiếu ra tệp khác chưa hỗ trợ',
  cookie: 'tham số cookie chưa hỗ trợ', webhook: 'webhook không phải thao tác gọi được', noJson: 'thân không phải JSON chưa hỗ trợ',
} as const

class ExternalRef extends Error {}

/** JSON hay YAML (R5); lỗi kèm vị trí. */
function loadDocument(text: string): { doc: Obj } | { errors: string[] } {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  if (src.trimStart().startsWith('{')) {
    try { const d = JSON.parse(src) as unknown; return isObj(d) ? { doc: d } : { errors: [MSG.notOpenApi] } } catch (e) { return { errors: [`JSON sai: ${(e as Error).message.slice(0, 200)}`] } }
  }
  try {
    const d = parseYaml(src, { maxAliasCount: 100, prettyErrors: true, uniqueKeys: false }) as unknown
    return isObj(d) ? { doc: d } : { errors: [MSG.notOpenApi] }
  } catch (e) {
    const p = (e as { linePos?: Array<{ line: number; col: number }> }).linePos?.[0]
    return { errors: [p ? `YAML sai ở dòng ${p.line}, cột ${p.col}` : `YAML sai: ${(e as Error).message.slice(0, 200)}`] }
  }
}

function resolver(doc: Obj) {
  const get = (ref: string): unknown => {
    if (!ref.startsWith('#/')) throw new ExternalRef(ref)
    let cur: unknown = doc
    for (const raw of ref.slice(2).split('/')) {
      if (!isObj(cur) && !Array.isArray(cur)) return undefined
      cur = (cur as Obj)[raw.replace(/~1/g, '/').replace(/~0/g, '~')]
    }
    return cur
  }
  const deref = (node: unknown): unknown => {
    let n = node
    for (let i = 0; i < 10 && isObj(n) && typeof n.$ref === 'string'; i++) n = get(n.$ref)
    return n
  }
  /** Gỡ $ref ở mọi tầng (cho schema tham số đưa bot); $ref vòng hay sâu quá 8 tầng thành {}. */
  const inline = (node: unknown, seen: string[] = [], depth = 0): unknown => {
    if (depth > 8) return {}
    if (Array.isArray(node)) return node.map((x) => inline(x, seen, depth + 1))
    if (!isObj(node)) return node
    if (typeof node.$ref === 'string') return seen.includes(node.$ref) ? {} : inline(get(node.$ref), [...seen, node.$ref], depth + 1)
    const out: Obj = {}
    for (const [k, v] of Object.entries(node)) if (k !== 'example' && k !== 'examples' && k !== 'xml') out[k] = inline(v, seen, depth + 1)
    return out
  }
  return { deref, inline }
}

function baseUrlOf(doc: Obj, v2: boolean, sourceUrl: string | null | undefined): string | null {
  if (v2) {
    const host = str(doc.host)
    if (host) return `${(Array.isArray(doc.schemes) && str(doc.schemes[0])) || 'https'}://${host}${str(doc.basePath).replace(/\/+$/, '')}`
    return sourceUrl ? new URL(sourceUrl).origin + str(doc.basePath).replace(/\/+$/, '') : null
  }
  const s = Array.isArray(doc.servers) && isObj(doc.servers[0]) ? doc.servers[0] : null
  let url = s ? str(s.url) : ''
  if (s && isObj(s.variables)) for (const [k, v] of Object.entries(s.variables)) url = url.replaceAll(`{${k}}`, isObj(v) ? str(v.default) : '')
  if (!url) return sourceUrl ? new URL(sourceUrl).origin : null
  try { return new URL(url).toString().replace(/\/+$/, '') } catch { /* tương đối */ }
  return sourceUrl ? new URL(url, sourceUrl).toString().replace(/\/+$/, '') : null
}

function authOf(doc: Obj, v2: boolean, deref: (n: unknown) => unknown, skipped: Skipped[]): ApiAuth {
  const comps = isObj(doc.components) ? doc.components : {}
  const schemes = (v2 ? doc.securityDefinitions : comps.securitySchemes) as unknown
  if (!isObj(schemes)) return { type: 'none' }
  const named = Array.isArray(doc.security) ? doc.security.flatMap((s) => (isObj(s) ? Object.keys(s) : [])) : []
  const order = [...new Set([...named, ...Object.keys(schemes)])]
  for (const n of order) {
    const s = deref(schemes[n])
    if (!isObj(s)) continue
    const type = str(s.type).toLowerCase(), scheme = str(s.scheme).toLowerCase()
    if (type === 'apikey' && (s.in === 'header' || s.in === 'query') && str(s.name)) return { type: 'api_key', in: s.in, name: str(s.name) }
    if (type === 'http' && scheme === 'bearer') return { type: 'bearer' }
    if ((type === 'http' && scheme === 'basic') || type === 'basic') return { type: 'basic' }
  }
  if (order.length) skipped.push({ name: 'Đăng nhập', reason: 'OAuth2, OpenID hay khoá trong cookie chưa hỗ trợ; chọn kiểu đăng nhập khác ở bước sau' })
  return { type: 'none' }
}

/** Schema của một tham số Swagger 2 không phải body (kiểu nằm ngay trên tham số). */
const v2Schema = (p: Obj): Obj => Object.fromEntries(['type', 'format', 'items', 'enum', 'default', 'minimum', 'maximum'].filter((k) => p[k] !== undefined).map((k) => [k, p[k]]))
const shrink = (schema: Obj): Obj => {
  if (JSON.stringify(schema).length <= PARAMS_MAX_CHARS) return schema
  const props = isObj(schema.properties) ? schema.properties : {}
  return { ...schema, properties: Object.fromEntries(Object.entries(props).map(([k, v]) => [k, isObj(v) ? { type: v.type ?? 'object', ...(v.description ? { description: v.description } : {}) } : {}])) }
}

export function parseOpenApi(text: string, o: { sourceUrl?: string | null; tags?: string[] } = {}): ParseResult {
  const loaded = loadDocument(text)
  if ('errors' in loaded) return { kind: 'error', errors: loaded.errors.slice(0, MAX_ERRORS) }
  const doc = loaded.doc
  const v2 = doc.swagger === '2.0'
  if (!v2 && !str(doc.openapi).startsWith('3.')) return { kind: 'error', errors: [MSG.notOpenApi] }
  if (!isObj(doc.paths)) return { kind: 'error', errors: [MSG.noPaths] }
  const baseUrl = baseUrlOf(doc, v2, o.sourceUrl)
  if (!baseUrl) return { kind: 'error', errors: [MSG.noServer] }
  const { deref, inline } = resolver(doc)
  const skipped: Skipped[] = []
  const auth = authOf(doc, v2, deref, skipped)
  const nextId = uniqueIds()
  const ops: ApiOperation[] = []
  for (const [path, rawItem] of Object.entries(doc.paths)) {
    let item: unknown
    try { item = deref(rawItem) } catch { continue }
    if (!isObj(item)) continue
    for (const m of METHODS) {
      const op = item[m]
      if (!isObj(op)) continue
      const name = cutText(str(op.summary) || str(op.operationId) || `${m.toUpperCase()} ${path}`, 120)
      const skip = (reason: string) => { skipped.push({ name, reason }) }
      try {
        if (isObj(op.callbacks) && Object.keys(op.callbacks).length) { skip(MSG.callback); continue }
        const params = new Map<string, Obj>()
        for (const p of [...(Array.isArray(item.parameters) ? item.parameters : []), ...(Array.isArray(op.parameters) ? op.parameters : [])]) {
          const d = deref(p)
          if (isObj(d) && str(d.name) && str(d.in)) params.set(`${d.in}:${d.name}`, d)
        }
        const props: Obj = {}, required: string[] = []
        const bind = { path: [] as string[], query: [] as string[], header: [] as string[], body: false }
        let bad: string | null = null
        for (const p of params.values()) {
          const where = str(p.in), pname = str(p.name)
          if (where === 'cookie') { if (p.required) bad = MSG.cookie; continue }
          if (where === 'formData') { bad = MSG.multipart; continue }
          if (where === 'body') {
            props.body = inline(p.schema ?? {}); bind.body = true
            if (p.required) required.push('body')
            continue
          }
          if (where !== 'path' && where !== 'query' && where !== 'header') continue
          if (props[pname] !== undefined) continue
          const schema = (v2 ? v2Schema(p) : inline(p.schema ?? {})) as Obj
          props[pname] = { ...schema, ...(str(p.description) ? { description: cutText(str(p.description), 200) } : {}) }
          bind[where].push(pname)
          if (p.required || where === 'path') required.push(pname)
        }
        if (bad) { skip(bad); continue }
        if (!v2 && op.requestBody !== undefined) {
          const rb = deref(op.requestBody)
          const content = isObj(rb) && isObj(rb.content) ? rb.content : {}
          const jsonKey = Object.keys(content).find((k) => k === 'application/json' || /\+json$/.test(k))
          if (!jsonKey) { skip(Object.keys(content).some((k) => /multipart|octet-stream|form-urlencoded/.test(k)) ? MSG.multipart : MSG.noJson); continue }
          const c = content[jsonKey]
          props.body = inline(isObj(c) ? c.schema ?? {} : {}); bind.body = true
          if (isObj(rb) && rb.required) required.push('body')
        }
        ops.push({
          id: nextId(snakeId(str(op.operationId) || `${m} ${path}`)),
          name, description: cutText(str(op.description) || str(op.summary), DESC_MAX),
          kind: m === 'get' || m === 'head' ? 'read' : 'write', enabled: true,
          method: m.toUpperCase(), path,
          params: shrink({ type: 'object', properties: props, ...(required.length ? { required } : {}) }),
          bind, ...(Array.isArray(op.tags) ? { tags: op.tags.map(String) } : {}),
        })
      } catch (e) {
        if (e instanceof ExternalRef) { skip(MSG.external); continue }
        throw e
      }
    }
  }
  if (isObj(doc.webhooks)) {
    for (const [key, w] of Object.entries(doc.webhooks)) {
      const first = isObj(w) ? Object.values(w).find(isObj) : undefined
      skipped.push({ name: str(first?.summary) || key, reason: MSG.webhook })
    }
  }
  return finishParse({ title: str(isObj(doc.info) ? doc.info.title : '') || 'Nguồn API', baseUrl, auth, ops, skipped, tags: o.tags })
}
