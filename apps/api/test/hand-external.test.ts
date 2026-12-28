import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import { schema } from '@aris/db'
import { eq } from 'drizzle-orm'
import { handBin } from '../../runtime/test/hand-bin.ts'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, cfgDir: string, root: string, bin: string
const kids: ChildProcess[] = []
beforeAll(async () => {
  bin = handBin()
  api = await startTestApi({ runtime: 'real' })
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  cfgDir = mkdtempSync(join(tmpdir(), 'aris-cfg-'))
  root = mkdtempSync(join(tmpdir(), 'aris-root-'))
}, 120_000)
afterAll(async () => { for (const k of kids) k.kill('SIGKILL'); await api?.close() })

const env = () => ({ ...process.env, ARIS_CONFIG_DIR: cfgDir })
const run = () => { const k = spawn(bin, ['run'], { env: env(), stdio: 'ignore' }); kids.push(k); return k }
const exitOf = (k: ChildProcess, ms: number) => new Promise<number | null>((resolve, reject) => {
  if (k.exitCode !== null) return resolve(k.exitCode)
  const t = setTimeout(() => reject(new Error('hand chưa thoát')), ms)
  k.once('exit', (c) => { clearTimeout(t); resolve(c) })
})

test('ghép đôi rồi chạy qua /hand của API: online, shell.exec, tạm ngắt 4423, space tắt 4424, thu hồi thì thoát mã 3', async () => {
  const me = await a.me.get()
  const spaceId = (await a.bots.list({}))[0].spaceId
  const sys = api.deps.systemDb
  await sys.insert(schema.spaceComputerPolicy).values({ spaceId, orgId: me.org.id, allowDevice: true })
  const { code } = await a.computer.pairStart({ spaceId, target: 'device' })
  await promisify(execFile)(bin, ['pair', api.url!, code, '--name', 'Mac thử', '--root', root], { env: env() })
  const hf = JSON.parse(readFileSync(join(cfgDir, 'hand.json'), 'utf8')) as { machineId: string; token: string; hubUrl: string }
  expect(hf.hubUrl).toBe(`${api.url!.replace('http', 'ws')}/hand`)
  const id = hf.machineId
  const hub = api.rt!.computerHub

  let k = run()
  await hub.waitOnline(id, 20_000)
  const r = await hub.call<{ stdout: string }>(id, 'shell.exec', { command: 'echo xin-chao' }, 10_000)
  expect(r.stdout).toContain('xin-chao')

  // Tạm ngắt: kết nối đang mở bị đóng, nối lại bị từ chối 4423.
  await sys.update(schema.computerDevice).set({ pausedAt: new Date() }).where(eq(schema.computerDevice.computerId, id))
  await api.deps.runtime.computer('kick', { computerId: id, code: 4423 })
  expect(await exitOf(k, 10_000)).toBe(3)
  const ws = new WebSocket(hf.hubUrl)
  ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', machineId: id, token: hf.token, version: 't', os: 'darwin', arch: 'arm64', caps: [] })))
  expect(await new Promise((res) => ws.on('close', (c) => res(c)))).toBe(4423)

  // Space tắt loại máy: kết nối đang mở bị đóng 4424, nối lại bị từ chối 4424.
  await sys.update(schema.computerDevice).set({ pausedAt: null }).where(eq(schema.computerDevice.computerId, id))
  k = run()
  await hub.waitOnline(id, 20_000)
  await a.computer.spacePolicy.set({ spaceId, allowDevice: false })
  expect(await exitOf(k, 10_000)).toBe(3)
  const ws2 = new WebSocket(hf.hubUrl)
  ws2.on('open', () => ws2.send(JSON.stringify({ t: 'hello', machineId: id, token: hf.token, version: 't', os: 'darwin', arch: 'arm64', caps: [] })))
  expect(await new Promise((res) => ws2.on('close', (c) => res(c)))).toBe(4424)
  await a.computer.spacePolicy.set({ spaceId, allowDevice: true })

  // Cho phép lại rồi thu hồi: hand thoát mã 3 và không nối lại.
  k = run()
  await hub.waitOnline(id, 20_000)
  await sys.update(schema.computerDevice).set({ revokedAt: new Date() }).where(eq(schema.computerDevice.computerId, id))
  await api.deps.runtime.computer('kick', { computerId: id, code: 4403 })
  expect(await exitOf(k, 10_000)).toBe(3)
  await new Promise((res) => setTimeout(res, 1000))
  expect(hub.online(id)).toBe(false)
}, 90_000)
