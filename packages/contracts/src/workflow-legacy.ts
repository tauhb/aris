// Tên cũ (tiếng Việt không dấu) → tên mới của workflow. Dùng khi nhập tệp .aris-workflow.json cũ, khi bot gửi đồ thị có tên cũ,
// và khi đọc cột niêm phong ghi trước lúc đổi tên. Phải khớp migration <số>_rename_workflow_*.sql (test workflow-legacy.test.ts đối chiếu).
export const LEGACY_STEP_ERROR_CODES: Record<string, string> = {
  BIEN_THIEU: 'VAR_MISSING', BOT_KHONG_NOP: 'BOT_NO_SUBMIT', BOT_HET_HAN: 'BOT_TIMEOUT', BOT_LOI: 'BOT_ERROR', NGAN_SACH: 'BUDGET_EXCEEDED',
  CHUA_CO_MODEL_PHU: 'NO_AUX_MODEL', CHUA_NOI_GOOGLE: 'GOOGLE_NOT_CONNECTED', BANG_DOI: 'TABLE_CHANGED', GIA_TRI_SAI: 'INVALID_VALUE',
  KHONG_THAY_DONG: 'ROW_NOT_FOUND', KENH_LOI: 'CHANNEL_ERROR', KHONG_CON_NGUOI_DUYET: 'NO_APPROVER_LEFT', GIAN_DOAN: 'INTERRUPTED',
  LOI_KHAC: 'OTHER_ERROR', CONG_THUC_SAI: 'FORMULA_INVALID', KET_NOI_THIEU: 'CONNECTOR_MISSING', KET_NOI_TU_CHOI: 'CONNECTOR_DENIED',
  KET_NOI_DOI: 'CONNECTOR_CHANGED', KET_NOI_LOI: 'CONNECTOR_ERROR', CAN_DUYET: 'NEEDS_APPROVAL', TAM_THOI: 'TRANSIENT',
  CON_TAT: 'CHILD_DISABLED', CON_LOI: 'CHILD_FAILED', QUA_NHIEU_PHAN_TU: 'TOO_MANY_ITEMS', KHONG_PHAI_DANH_SACH: 'NOT_A_LIST',
  NHANH_LOI: 'BRANCH_FAILED', CHAN_VONG: 'LOOP_BLOCKED',
}
export const LEGACY_FIXED_PORTS: Record<string, string> = {
  tiep: 'next', xong: 'done', loi: 'error', dung: 'true', sai: 'false', khac: 'other', khong_chac: 'unsure',
  da_bam: 'clicked', het_han: 'expired', co_tra_loi: 'replied', thay: 'found', khong_thay: 'not_found', co_loi: 'has_errors',
}
/** Loại bước có cổng động: chỉ đổi các cổng cố định của đúng loại đó, để không đụng key người dùng đặt. */
const DYNAMIC_KIND_FIXED: Record<string, readonly string[]> = {
  'logic.switch': ['khac'], 'ai.classify': ['khac', 'khong_chac'], 'flow.parallel': ['loi'],
}
export function legacyApprovalKey(key: string): string {
  if (key === 'duyet') return 'approve'
  if (key === 'tu_choi') return 'reject'
  if (key === 'lua_chon') return 'choice'
  const m = /^lua_chon_(\d+)$/.exec(key)
  return m ? `choice_${m[1]}` : key
}
export function legacyPort(kind: string, port: string): string {
  if (kind === 'wait.approval') return legacyApprovalKey(port)
  const only = DYNAMIC_KIND_FIXED[kind]
  if (only) return only.includes(port) ? LEGACY_FIXED_PORTS[port]! : port
  return LEGACY_FIXED_PORTS[port] ?? port
}
export const legacyErrorCode = (code: string): string => LEGACY_STEP_ERROR_CODES[code] ?? code

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)

/** Đầu vào con của bước Lặp niêm phong trước khi đổi tên (`phan_tu`, `thu_tu`); SQL không sửa được cột niêm phong. */
export function upgradeLegacyItem(v: unknown): unknown {
  if (!isObj(v) || !('phan_tu' in v) || !('thu_tu' in v) || 'item' in v) return v
  const { phan_tu, thu_tu, ...rest } = v
  return { ...rest, item: phan_tu, index: thu_tu }
}
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Nâng đồ thị dạng JSON thô (trước khi parse bằng GraphZ) từ tên cũ sang tên mới. Chạy lại vẫn ra cùng kết quả.
 * `heads`: tên các bước trigger.call khi đồ ở dạng tên (bot gửi `{{Tên bước.phan_tu}}`); dạng mã thì lấy từ id bước.
 */
export function upgradeLegacyGraph(raw: unknown): unknown {
  if (!isObj(raw) || !Array.isArray(raw.steps) || !Array.isArray(raw.edges)) return raw
  const steps = raw.steps.filter(isObj)
  const kindOf = new Map(steps.map((s) => [String(s.id ?? s.ref ?? ''), String(s.kind ?? '')]))
  const newSteps = raw.steps.map((s) => {
    if (!isObj(s) || s.kind !== 'wait.approval' || !isObj(s.config) || !Array.isArray(s.config.choices)) return s
    return { ...s, config: { ...s.config, choices: s.config.choices.map((c) => (isObj(c) && typeof c.key === 'string' ? { ...c, key: legacyApprovalKey(c.key) } : c)) } }
  })
  const newEdges = raw.edges.map((e) => (isObj(e) && typeof e.port === 'string' ? { ...e, port: legacyPort(kindOf.get(String(e.from)) ?? '', e.port) } : e))
  const callHeads = steps.filter((s) => s.kind === 'trigger.call').flatMap((s) => [s.id, s.ref, s.name].filter((x): x is string => typeof x === 'string' && x !== ''))
  return JSON.parse(upgradeLegacyText(JSON.stringify({ ...raw, steps: newSteps, edges: newEdges }), callHeads))
}

/** Đổi biểu thức và literal mã lỗi trong văn bản JSON của đồ thị. */
export function upgradeLegacyText(json: string, callHeads: readonly string[]): string {
  let t = json
    .replace(/(\{\{(?:run|Lần chạy))\.link_tiep_tuc(?=[.}])/gu, '$1.resume_link')
    .replace(/(\{\{(?:run|Lần chạy))\.ma(?=[.}])/gu, '$1.id')
  for (const h of callHeads) {
    const head = escRe(JSON.stringify(h).slice(1, -1))
    t = t.replace(new RegExp(`(\\{\\{${head})\\.phan_tu(?=[.}])`, 'gu'), '$1.item').replace(new RegExp(`(\\{\\{${head})\\.thu_tu(?=[.}])`, 'gu'), '$1.index')
  }
  for (const [o, n] of Object.entries(LEGACY_STEP_ERROR_CODES)) t = t.replaceAll(`"${o}"`, `"${n}"`).replaceAll(`\\"${o}\\"`, `\\"${n}\\"`)
  return t
}
