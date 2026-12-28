/** Tool mới chưa gắn nhãn rủi ro thì test này đỏ: gom mọi tool bridge khai, cộng ảnh chụp tool gốc dsh lấy từ runner thật. */
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { toolRisk } from '@aris/contracts'
// @ts-expect-error bridge là JS thuần chạy trong dsh
import * as bridge from '../bridge/index.js'

/** Mọi export của bridge có dạng tool (`name` + `parameters`), đơn lẻ hay trong danh sách: danh sách thêm sau cũng được gom. */
const isTool = (v: unknown): v is { name: string } => !!v && typeof v === 'object' && typeof (v as { name?: unknown }).name === 'string' && 'parameters' in (v as object)
const bridgeTools = [...new Set(Object.values(bridge as Record<string, unknown>).flatMap((v) => (Array.isArray(v) ? v : [v])).filter(isTool).map((t) => t.name))]
const snapshot = JSON.parse(readFileSync(new URL('./fixtures/dsh-tools.json', import.meta.url), 'utf8')) as { dshVersion: string; tools: string[] }

test('gom được tool của bridge', () => {
  for (const n of ['shell', 'pass', 'send_customer_file', 'run_workflow', 'kb_search', 'use_tool', 'secret_request', 'save_skill']) expect(bridgeTools).toContain(n)
})

test('mọi tool của bridge và của dsh đều có nhãn rủi ro', () => {
  expect([...bridgeTools, ...snapshot.tools].filter((n) => !toolRisk(n))).toEqual([])
})

test('ảnh chụp đúng bản dsh đang dùng và không còn tool của plugin đã tắt', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { dependencies: Record<string, string> }
  expect(snapshot.dshVersion, 'Đổi bản dsh: chụp lại test/fixtures/dsh-tools.json').toBe(pkg.dependencies['@deepseek-ai/dsh'])
  for (const n of ['exit_plan_mode', 'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource']) expect(snapshot.tools).not.toContain(n)
})
