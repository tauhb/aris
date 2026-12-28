import { execFile } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { startMockGateway, type MockGateway } from '@aris/testkit'
import { issueKey, rpcClient, startTestApi, type TestApi } from './helpers.ts'

const run = promisify(execFile)
const CLI = new URL('../../cli/dist/aris.mjs', import.meta.url).pathname
let api: TestApi, mock: MockGateway, env: Record<string, string>, botName: string

beforeAll(async () => {
  await run(process.execPath, [new URL('../../cli/build.mjs', import.meta.url).pathname])
  mock = await startMockGateway({ chunkDelayMs: 5 })
  api = await startTestApi({ runtime: 'real' })
  const cookie = await api.signUp('a@anphat.vn', 'Minh Anh'); const a = rpcClient(api, cookie)
  const cred = await a.models.connect({ label: 'Mock', baseUrl: mock.url, apiKey: 'sk-that', models: ['mock-a'] })
  const [aris] = await a.bots.list({}); botName = aris!.name
  await a.bots.update({ id: aris!.id, patch: { modelProvider: cred.id, modelId: 'mock-a' } })
  env = { PATH: process.env.PATH!, HOME: mkdtempSync(join(tmpdir(), 'h-')), ARIS_URL: api.url!, ARIS_API_KEY: await issueKey(api, cookie, { spaceId: aris!.spaceId, level: 'run' }) }
})
afterAll(async () => { await api?.close(); await mock?.close() })

const cli = (args: string[]) => run(process.execPath, [CLI, ...args], { env }).then((r) => ({ code: 0, ...r }), (e) => ({ code: e.code as number, stdout: e.stdout as string, stderr: e.stderr as string }))

test('aris run chờ xong in câu trả lời, mã 0; khoá sai mã 3', async () => {
  const r = await cli(['run', botName, 'xin chào'])
  expect(r.code).toBe(0); expect(r.stdout.trim()).toBe('OK: xin chào')
  const bad = await run(process.execPath, [CLI, 'whoami'], { env: { ...env, ARIS_API_KEY: `aris_zzzzzzzz_${'A'.repeat(43)}` } }).catch((e) => e)
  expect(bad.code).toBe(3)
})
