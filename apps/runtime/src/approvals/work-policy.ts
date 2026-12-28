// GĐ 4: việc nền dùng được dữ liệu và kết nối của người giao nhưng không mang quyền của người đang có mặt (spec §4.2).
import { FLEET_TOOLS } from '../bots/fleet.ts'

export const WORK_DENIED = 'Việc nền không làm được thao tác này. Nêu trong kết quả để người giao tự quyết.'
export const WORK_DENIED_TOOLS: ReadonlySet<string> = new Set([
  ...FLEET_TOOLS, 'save_skill', 'update_bot_settings', 'propose_bot_restore', 'create_goal', 'update_goal', 'save_workflow_draft', 'start_issue_work',
  'remember', 'forget_memory', 'forget_topic', 'save_shared_memory', 'open_work_update',
])

export const workVerdict = (tool: string): { reason: string } | null => (WORK_DENIED_TOOLS.has(tool) ? { reason: WORK_DENIED } : null)
