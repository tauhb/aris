import { afterAll, beforeAll, expect, test } from 'vitest'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { ComputerHub } from '../src/computers/hub.ts'
import { DockerApi, dockerSocket } from '../src/computers/docker-api.ts'
import { DockerProvider, containerHubUrl } from '../src/computers/docker-provider.ts'

const on = process.env.ARIS_DOCKER_TESTS === '1'
const ROOT = resolve(import.meta.dirname, '../../..')
let hub: ComputerHub, provider: DockerProvider
const ID = `t${Date.now().toString(36)}`

beforeAll(async () => {
  if (!on) return
  execFileSync('docker', ['build', '-f', 'infra/computer/Dockerfile', '-t', 'aris-computer:dev', '.'], { cwd: ROOT, stdio: 'inherit' })
  hub = new ComputerHub({ listen: '127.0.0.1:0', verify: async (id, tok) => id === ID && tok === 'tok' })
  await hub.listen()
  provider = new DockerProvider({ api: new DockerApi(dockerSocket()), image: 'aris-computer:dev', egressName: `aris-egress-${ID}` })
}, 600_000)
afterAll(async () => { if (!on) return; await provider.destroy(ID); await new DockerApi(dockerSocket()).remove(provider.egressName); await hub.close() })

test.runIf(on)('container chạy aris-hand không phải root, nối về hub, dữ liệu còn sau khi stop/start', async () => {
  const hubUrl = containerHubUrl(Number(new URL(hub.url).port))
  await provider.start({ computerId: ID, token: 'tok', hubUrl })
  await hub.waitOnline(ID, 60_000)
  const who = await hub.call<{ stdout: string }>(ID, 'shell.exec', { command: 'id -u; pwd; rg --version | head -1' }, 10_000)
  expect(who.stdout).toMatch(/^1000\n\/home\/aris\nripgrep/)
  await hub.call(ID, 'fs.write', { path: 'giu-lai.txt', content: 'còn đây', encoding: 'utf8' }, 10_000)
  await provider.stop(ID)
  await provider.start({ computerId: ID, token: 'tok', hubUrl })
  await hub.waitOnline(ID, 60_000)
  const r = await hub.call<{ content: string }>(ID, 'fs.read', { path: 'giu-lai.txt', encoding: 'utf8' }, 10_000)
  expect(r.content).toBe('còn đây')
}, 300_000)

test.runIf(on)('image có màn hình, Chromium và policy', async () => {
  await hub.waitOnline(ID, 60_000)
  const r = await hub.call<{ exitCode: number; stdout: string }>(ID, 'shell.exec', { command: 'command -v Xvnc fluxbox chromium xdotool import && cat /etc/chromium/policies/managed/aris.json' }, 10_000)
  expect(r.exitCode).toBe(0)
  expect(r.stdout).toContain('"BrowserSignin": 0')
}, 60_000)

test.runIf(on)('bot mở trang, bấm nút và chụp màn hình trong container', async () => {
  await hub.waitOnline(ID, 60_000)
  const page = "data:text/html;charset=utf-8,<h1>Xin chào</h1><button onclick=\"document.title='đã bấm'\">Gửi</button>"
  await hub.call(ID, 'browser.navigate', { botId: 'b1', url: page }, 60_000)
  const snap = await hub.call<{ elements: Array<{ ref: string; name: string }> }>(ID, 'browser.snapshot', { botId: 'b1' }, 30_000)
  const btn = snap.elements.find((e) => e.name === 'Gửi')
  expect(btn).toBeDefined()
  const r = await hub.call<{ title: string }>(ID, 'browser.act', { botId: 'b1', ref: btn!.ref, action: 'click' }, 30_000)
  expect(r.title).toBe('đã bấm')
  const a = await hub.call<{ jpeg: string; same: boolean }>(ID, 'screen.capture', { botId: 'b1' }, 30_000)
  expect(a.same).toBe(false)
  expect(Buffer.from(a.jpeg, 'base64').subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]))
  const b = await hub.call<{ same: boolean }>(ID, 'screen.capture', { botId: 'b1' }, 30_000)
  expect(b.same).toBe(true)
  await hub.call(ID, 'input.act', { botId: 'b1', actions: [{ type: 'key', key: 'ctrl+l' }, { type: 'type', text: 'about:blank' }, { type: 'key', key: 'Return' }] }, 30_000)
  const c = await hub.call<{ same: boolean }>(ID, 'screen.capture', { botId: 'b1' }, 30_000)
  expect(c.same).toBe(false)
}, 180_000)

test.runIf(on)('Chromium chạy có sandbox: không --no-sandbox, renderer ở namespace riêng và có seccomp', async () => {
  await hub.waitOnline(ID, 60_000)
  await hub.call(ID, 'browser.navigate', { botId: 'b1', url: 'about:blank' }, 60_000)
  const r = await hub.call<{ stdout: string }>(ID, 'shell.exec', {
    command: "p=$(pgrep -o -f 'chromium.*--type=renderer'); grep -E '^(Seccomp|NSpid):' /proc/$p/status; echo; for q in $(pgrep chromium); do tr '\\0' ' ' < /proc/$q/cmdline; echo; done | grep -c -- '--no-sandbox'; pgrep -c chromium",
  }, 10_000)
  console.log('sandbox:', r.stdout)
  expect(r.stdout).toMatch(/^Seccomp:\s+2$/m)
  expect(r.stdout).toMatch(/^NSpid:\s+\d+\s+\d+/m)
  const [noSandbox, procs] = r.stdout.trim().split('\n').slice(-2)
  expect(noSandbox).toBe('0')
  expect(Number(procs)).toBeGreaterThan(0)
  const stats = await hub.call<{ chromiumSandbox: boolean }>(ID, 'machine.stats', {}, 10_000)
  expect(stats.chromiumSandbox).toBe(true)
  // Chromium có sandbox vẫn ra web qua proxy egress.
  const web = await hub.call<{ title: string }>(ID, 'browser.navigate', { botId: 'b1', url: 'https://example.com' }, 60_000)
  expect(web.title).toMatch(/Example Domain/)
}, 120_000)

test.runIf(on)('dạy việc: ghi thao tác ở mức phần tử, che ô mật khẩu, gỡ khi dừng', async () => {
  await hub.waitOnline(ID, 60_000)
  const page = "data:text/html;charset=utf-8,<label>Email <input name=email></label><label>Mật khẩu <input type=password name=pw></label><button type=button>Tra cứu</button>"
  await hub.call(ID, 'browser.navigate', { botId: 't1', url: page }, 60_000)
  await hub.call(ID, 'teach.start', { botId: 't1' }, 30_000)
  const snap = await hub.call<{ elements: Array<{ ref: string; name: string }> }>(ID, 'browser.snapshot', { botId: 't1' }, 30_000)
  const ref = (name: string) => snap.elements.find((e) => e.name === name)!.ref
  await hub.call(ID, 'browser.act', { botId: 't1', ref: ref('Email'), action: 'type', text: 'minh@x.vn' }, 30_000)
  await hub.call(ID, 'browser.act', { botId: 't1', ref: ref('Mật khẩu'), action: 'type', text: 'Bi-mat-123' }, 30_000)
  await hub.call(ID, 'browser.act', { botId: 't1', ref: ref('Tra cứu'), action: 'click' }, 30_000)
  type Step = { kind: string; value?: string; secret: boolean; target: { role: string; name: string } | null }
  const d = await hub.call<{ steps: Step[] }>(ID, 'teach.drain', { botId: 't1' }, 30_000)
  const s = await hub.call<{ steps: Step[] }>(ID, 'teach.stop', { botId: 't1' }, 30_000)
  const steps = [...d.steps, ...s.steps]
  expect(JSON.stringify(steps)).not.toContain('Bi-mat')
  expect(steps.map((x) => [x.kind, x.target?.name, x.value ?? null, x.secret])).toEqual([
    ['input', 'Email', 'minh@x.vn', false],
    ['input', 'Mật khẩu', null, true],
    ['click', 'Tra cứu', null, false],
  ])
  await expect(hub.call(ID, 'teach.drain', { botId: 't1' }, 30_000)).rejects.toThrow(/chưa bật/)
}, 120_000)
