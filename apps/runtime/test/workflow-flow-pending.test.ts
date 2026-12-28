// NC25a Task 3: mọi loại bước đều có handler (Task 10 thay handler tạm cuối cùng của flow.parallel, flow.join bằng handler thật).
import { describe, expect, it } from 'vitest'
import { STEP_KINDS, type Step } from '@aris/contracts/workflows'
import { STEP_HANDLERS } from '../src/workflows/steps/index.ts'
import type { StepCtx } from '../src/workflows/types.ts'

describe('bảng handler đầy đủ loại bước', () => {
  it('mỗi loại trong STEP_KINDS có handler đúng kind', () => {
    for (const k of STEP_KINDS) expect(STEP_HANDLERS[k]?.kind, k).toBe(k)
  })
  it('trigger.call chuyển đầu vào của lần chạy ra làm đầu ra như các kích hoạt khác', async () => {
    const step = { id: 's_trig0001', kind: 'trigger.call', name: 'Được gọi', config: { fields: [] }, pos: { x: 0, y: 0 } } as Step
    expect(await STEP_HANDLERS['trigger.call']!.run({ step, input: { email: 'a@b.vn' } } as unknown as StepCtx)).toEqual({ port: 'next', output: { email: 'a@b.vn' } })
  })
})
