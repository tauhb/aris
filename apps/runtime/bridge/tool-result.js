// Ngân sách kết quả tool (NC2 mục D): model thấy bản cắt theo cấu trúc, toàn văn nằm trong kho và được truy vấn bằng read_result.
export const RESULT_BUDGET = 8000
const FIELD = 200
const HEAD = 5000, TAIL = 2000
const MAX_MATCHES = 200
const vi = (n) => n.toLocaleString('vi-VN')

const typeName = (v) => (Array.isArray(v) ? 'mảng' : v === null ? 'null' : typeof v === 'object' ? 'đối tượng' : typeof v)

/** Hình dạng tới 3 tầng: mỗi dòng "đường.dẫn: kiểu", mảng thì kèm số phần tử. */
function outline(v, path = '', depth = 0, out = []) {
  if (Array.isArray(v)) {
    out.push(`${path || '(gốc)'}: mảng ${vi(v.length)} phần tử`)
    if (depth < 3 && v.length) outline(v[0], `${path}[0]`, depth + 1, out)
  } else if (v && typeof v === 'object') {
    out.push(`${path || '(gốc)'}: đối tượng {${Object.keys(v).slice(0, 30).join(', ')}}`)
    if (depth < 3) for (const [k, x] of Object.entries(v).slice(0, 30)) outline(x, path ? `${path}.${k}` : k, depth + 1, out)
  } else out.push(`${path || '(gốc)'}: ${typeName(v)}`)
  return out
}

/** Bản sao rút gọn: chuỗi dài cắt FIELD ký tự, mảng chỉ giữ `keep` phần tử đầu. */
function trimmed(v, keep) {
  if (typeof v === 'string') return v.length > FIELD ? `${v.slice(0, FIELD)}…` : v
  if (Array.isArray(v)) return v.slice(0, keep).map((x) => trimmed(x, keep))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, trimmed(x, keep)]))
  return v
}

function shapeJson(value, budget) {
  const head = outline(value).join('\n')
  let best = ''
  for (let keep = 1; keep <= 50; keep++) {
    const sample = JSON.stringify(trimmed(value, keep), null, 1)
    const text = `[Hình dạng]\n${head}\n[Mẫu]\n${sample}`
    if (text.length > budget) break
    best = text
  }
  return best || `[Hình dạng]\n${head}`.slice(0, budget)
}

function shapeText(text, budget) {
  const all = text.split('\n')
  const note = `[… đã ẩn phần giữa; tổng ${vi(all.length)} dòng, ${vi(text.length)} ký tự …]`
  const room = budget - note.length - 2
  const headBudget = Math.min(HEAD, Math.floor(room * (HEAD / (HEAD + TAIL))))
  const tailBudget = room - headBudget
  const head = [], tail = []
  let used = 0
  for (const l of all) { if (used + l.length + 1 > headBudget) break; head.push(l); used += l.length + 1 }
  used = 0
  for (let i = all.length - 1; i >= head.length; i--) { const l = all[i]; if (used + l.length + 1 > tailBudget) break; tail.unshift(l); used += l.length + 1 }
  // Dòng đầu dài hơn cả ngân sách: cắt cứng, vẫn kèm ghi chú.
  if (!head.length) head.push(all[0].slice(0, headBudget))
  return [...head, note, ...tail].join('\n')
}

export function shapeResult(text, budget = RESULT_BUDGET) {
  if (text.length <= budget) return text
  try { return shapeJson(JSON.parse(text), budget) } catch { return shapeText(text, budget) }
}

export const resultFooter = (id, length) => `[Kết quả đầy đủ: id=${id}, ${vi(length)} ký tự. Gọi read_result để xem phần còn lại.]`

/** Đường dẫn đơn giản: a.b, a[3], a[0:20], a[*]; không chạy mã. */
function walk(value, path) {
  const tokens = [...path.matchAll(/([^.[\]]+)|\[(\*|-?\d+|\d*:\d*)\]/g)]
  if (!tokens.length) throw new Error('[BAD_PARAMS] path rỗng')
  let cur = [value], spread = false
  for (const [, key, idx] of tokens) {
    const next = []
    for (const v of cur) {
      if (key !== undefined) { if (v && typeof v === 'object' && !Array.isArray(v) && Object.hasOwn(v, key)) next.push(v[key]) }
      else if (!Array.isArray(v)) continue
      else if (idx === '*') { next.push(...v); spread = true }
      else if (idx.includes(':')) { const [a, b] = idx.split(':'); next.push(...v.slice(a ? Number(a) : 0, b ? Number(b) : undefined)); spread = true }
      else { const i = Number(idx); const x = v.at(i); if (x !== undefined) next.push(x) }
    }
    cur = next
  }
  return spread ? cur : cur[0]
}

export function queryResult(text, q, budget = RESULT_BUDGET) {
  const modes = [q.path !== undefined, q.search !== undefined, q.from_line !== undefined || q.to_line !== undefined].filter(Boolean).length
  if (modes !== 1) throw new Error('[BAD_PARAMS] chọn đúng một cách xem: path, search, hoặc from_line/to_line')
  if (q.path !== undefined) {
    let value
    try { value = JSON.parse(text) } catch { throw new Error('[BAD_PARAMS] kết quả này không phải JSON; dùng search hoặc from_line/to_line') }
    const found = walk(value, String(q.path))
    return shapeResult(JSON.stringify(found === undefined ? null : found), budget)
  }
  const all = text.split('\n')
  if (q.search !== undefined) {
    const needle = String(q.search).toLowerCase()
    if (!needle) throw new Error('[BAD_PARAMS] tim rỗng')
    const hits = []
    for (let i = 0; i < all.length && hits.length < MAX_MATCHES; i++) if (all[i].toLowerCase().includes(needle)) hits.push(`${i + 1}: ${all[i]}`)
    return shapeResult(hits.length ? hits.join('\n') : 'Không có dòng nào khớp.', budget)
  }
  const from = Math.max(1, Number(q.from_line ?? 1)), to = Math.min(all.length, Number(q.to_line ?? from + 199))
  if (!(to >= from)) throw new Error('[BAD_PARAMS] khoảng dòng sai')
  return shapeResult(all.slice(from - 1, to).map((l, i) => `${from + i}: ${l}`).join('\n'), budget)
}
