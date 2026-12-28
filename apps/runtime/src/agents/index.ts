import { acpDrivers } from './acp/driver.ts'
import { claude } from './claude/driver.ts'
import { codex } from './codex/driver.ts'
import type { AgentDriver, AgentId } from './driver.ts'

export const DRIVERS: Record<AgentId, AgentDriver> = { codex, claude, ...acpDrivers }
export const driverOf = (id: string | null | undefined): AgentDriver | null => (id ? DRIVERS[id as AgentId] ?? null : null)
