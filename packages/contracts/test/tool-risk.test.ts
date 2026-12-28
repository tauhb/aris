import { describe, expect, test } from 'vitest'
import { TOOL_RISKS, toolRisk } from '../src/tool-risk.ts'

/** Tool ★ của spec GĐ 3 mục 3: luôn hỏi ở mọi mức, không có "Luôn cho phép". */
const ALWAYS = ['secret_request', 'request_approval', 'spawn_bot', 'set_child_instructions', 'set_child_bot_model', 'create_child_routine', 'create_group', 'update_group', 'update_bot_settings',
  'delete_rows', 'create_table', 'change_table_columns', 'save_workflow_draft']

describe('bảng nhãn rủi ro', () => {
  test('không trùng tên, dòng nào cũng có lý do', () => {
    const names = TOOL_RISKS.map((r) => r.tool)
    expect(new Set(names).size).toBe(names.length)
    for (const r of TOOL_RISKS) expect(r.reason.trim(), r.tool).not.toBe('')
  })
  test('lý do của việc rủi ro là câu tiếng Việt có dấu', () => {
    for (const r of TOOL_RISKS.filter((x) => x.risk === 'risky')) expect(r.reason.normalize('NFD'), r.tool).toMatch(/[\u0300-\u036fđĐ]/)
  })
  test('tool lạ không có nhãn', () => {
    for (const t of ['', 'constructor', '__proto__', 'khong_co']) expect(toolRisk(t)).toBeUndefined()
  })
  test('tập tool luôn hỏi đúng như spec', () => {
    expect(TOOL_RISKS.filter((r) => r.always).map((r) => r.tool).sort()).toEqual([...ALWAYS].sort())
  })
})
