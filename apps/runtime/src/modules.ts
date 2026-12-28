// Lớp Module ở runtime: chặn lời gọi của module bot không có, và danh sách tool để huỷ thẻ chờ khi module tắt.
import { MODULE_KEYS, MODULES, moduleOfCall, moduleOfTool, type ModuleKey } from '@aris/contracts/modules'

/** null: cho qua. Lời gọi `approval.check` mang tên tool ở args.tool (bridge:2333). */
export function moduleCallDenied(mods: ReadonlySet<ModuleKey>, tool: string, args: unknown): string | null {
  const key = tool === 'approval.check'
    ? moduleOfTool(String((args as { tool?: unknown } | null)?.tool ?? ''))
    : moduleOfCall(tool)
  if (!key || mods.has(key)) return null
  return `[DENIED] Module ${MODULES[key].label} đang tắt cho bot này.`
}

export function moduleToolsOff(mods: ReadonlySet<ModuleKey>): Set<string> {
  return new Set(MODULE_KEYS.filter((k) => !mods.has(k)).flatMap((k) => [...MODULES[k].tools]))
}

/** Lời gọi có thuộc module nào không (không cần tra DB): chỉ lời gọi của module mới phải chờ tra bộ module của bot. */
export function isModuleCall(tool: string, args: unknown): boolean {
  return moduleCallDenied(new Set(), tool, args) !== null
}
