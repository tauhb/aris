import { expect, test } from 'vitest'
import { MODULES, MODULE_TOOL_ORDER } from '@aris/contracts/modules'
// @ts-expect-error bridge là JS thuần
import { MODULE_ORDER, MODULE_TOOL_GROUPS, nextModules } from '../bridge/index.js'

test('thứ tự nhóm module của bridge khớp contracts', () => {
  expect(MODULE_ORDER).toEqual([...MODULE_TOOL_ORDER])
  expect(MODULE_TOOL_GROUPS.map(([k]: [string]) => k)).toEqual([...MODULE_TOOL_ORDER])
})

test('tên tool và lời gọi của từng nhóm khớp manifest', () => {
  for (const [k, tools] of MODULE_TOOL_GROUPS as Array<[keyof typeof MODULES, Array<{ name: string; call: string }>]>) {
    expect(tools.map((t) => t.name), k).toEqual([...MODULES[k].tools])
    // app.publish đổi thành publish_app ở runtime (index.ts)
    expect(tools.map((t) => (t.call === 'app.publish' ? 'publish_app' : t.call)), k).toEqual([...MODULES[k].calls])
  }
})

test('nextModules: không có trường thì giữ bộ cũ; bộ cũ chưa có thì mọi module', () => {
  expect([...nextModules(undefined, undefined)]).toEqual(MODULE_ORDER)
  expect([...nextModules(['kb'], undefined)]).toEqual(['kb'])
  const prev = new Set(['tables'])
  expect(nextModules(undefined, prev)).toBe(prev)
})
