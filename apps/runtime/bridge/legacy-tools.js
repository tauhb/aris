// Tên tool và tham số cũ (tiếng Việt không dấu): model có thể bắt chước lời gọi cũ trong lịch sử. Schema chỉ khai tên mới.
// Gỡ dự kiến: 2027-02-14 (giữ 60 ngày, docs/ke-hoach-doi-ten-dinh-danh.md mục 9 câu 8).
export const LEGACY_TOOL_NAMES = { xem_ket_qua: 'read_result' }
const MEMORY_EXPIRY = { het_han: 'expires_on' }
const LEGACY_PARAMS = {
  read_result: { duong_dan: 'path', tim: 'search', tu_dong: 'from_line', den_dong: 'to_line' },
  remember: MEMORY_EXPIRY,
  save_shared_memory: MEMORY_EXPIRY,
  forget_topic: { chu_de: 'topic', muc: 'ids', pham_vi: 'scope' },
}
const LEGACY_SCOPES = { rieng: 'bot', chung: 'shared', ca_hai: 'all' }

/** Đổi lời gọi tên cũ sang tên mới; có cả tên cũ lẫn tên mới thì tên mới thắng. */
export function normalizeLegacyToolCall(name, args) {
  const newName = Object.hasOwn(LEGACY_TOOL_NAMES, name) ? LEGACY_TOOL_NAMES[name] : name
  const map = LEGACY_PARAMS[newName]
  if (!map || !args) return { name: newName, args }
  const out = { ...args }
  for (const [old, next] of Object.entries(map)) {
    if (!(old in out)) continue
    if (out[next] === undefined) out[next] = old === 'pham_vi' ? (LEGACY_SCOPES[out[old]] ?? out[old]) : out[old]
    delete out[old]
  }
  return { name: newName, args: out }
}
