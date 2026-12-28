// NC19: bước Nếu và Theo giá trị.
import type { z } from 'zod'
import type { ConditionZ } from '@aris/contracts/workflows'
import type { StepHandler } from '../types.ts'

type Condition = z.infer<typeof ConditionZ>

const norm = (s: string) => s.trim().normalize('NFC').toLowerCase()
/**
 * Ép số kiểu vi. Dấu '.' chỉ là phân nghìn khi đúng dạng 1.234.567 (có thể kèm ,phần-thập-phân); ngược lại '.' hoặc ',' là dấu thập phân.
 * Chỉ nhận dạng thập phân thường (không 0x10, 1e5, Infinity). Không phải số thì null.
 */
const num = (s: string): number | null => {
  const t = s.trim()
  let d: string
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) d = t.replace(/\./g, '').replace(',', '.')
  else if (/^-?\d+([.,]\d+)?$/.test(t)) d = t.replace(',', '.')
  else return null
  const n = Number(d)
  return Number.isFinite(n) ? n : null
}

export function holds(c: Condition): boolean {
  switch (c.op) {
    case 'eq': return norm(c.left) === norm(c.right)
    case 'ne': return norm(c.left) !== norm(c.right)
    case 'contains': return norm(c.left).includes(norm(c.right))
    case 'empty': return c.left.trim() === ''
    case 'not_empty': return c.left.trim() !== ''
    case 'gt': case 'lt': {
      const a = num(c.left), b = num(c.right)
      if (a === null || b === null) return false
      return c.op === 'gt' ? a > b : a < b
    }
  }
}

export const logicIf: StepHandler = {
  kind: 'logic.if',
  async run(ctx) {
    const c = ctx.config as { mode: 'all' | 'any'; conditions: Condition[] }
    const result = c.mode === 'any' ? c.conditions.some(holds) : c.conditions.every(holds)
    return { port: result ? 'true' : 'false', output: { result } }
  },
}

export const logicSwitch: StepHandler = {
  kind: 'logic.switch',
  async run(ctx) {
    const c = ctx.config as { value: string; cases: Array<{ key: string; equals: string }> }
    const hit = c.cases.find((x) => norm(x.equals) === norm(c.value))
    return { port: hit?.key ?? 'other', output: { value: c.value } }
  },
}
