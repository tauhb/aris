import { afterAll, beforeAll, expect, test } from 'vitest'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { ComputerHub } from '../src/computers/hub.ts'
import { DockerApi, dockerSocket } from '../src/computers/docker-api.ts'
import { DockerProvider, containerHubUrl } from '../src/computers/docker-provider.ts'

const on = process.env.ARIS_DOCKER_TESTS === '1'
const ROOT = resolve(import.meta.dirname, '../../..')
const stamp = Date.now().toString(36)
const A = `ea${stamp}`, B = `eb${stamp}`
let hub: ComputerHub, provider: DockerProvider, api: DockerApi, hubUrl: string

beforeAll(async () => {
  if (!on) return
  execFileSync('pnpm', ['computer:build'], { cwd: ROOT, stdio: 'inherit' })
  hub = new ComputerHub({ listen: '127.0.0.1:0', verify: async (id, tok) => (id === A || id === B) && tok === 'tok' })
  await hub.listen()
  api = new DockerApi(dockerSocket())
  provider = new DockerProvider({ api, image: 'aris-computer:dev', egressName: `aris-egress-${stamp}` })
  hubUrl = containerHubUrl(Number(new URL(hub.url).port))
  await Promise.all([A, B].map((id) => provider.start({ computerId: id, token: 'tok', hubUrl })))
  await Promise.all([A, B].map((id) => hub.waitOnline(id, 60_000)))
}, 900_000)
afterAll(async () => { if (!on) return; for (const id of [A, B]) await provider.destroy(id); await new DockerApi(dockerSocket()).remove(provider.egressName); await hub.close() })

const sh = (id: string, command: string) => hub.call<{ exitCode: number; stdout: string; stderr: string }>(id, 'shell.exec', { command }, 30_000)
const blocked = (r: { exitCode: number; stdout: string }) => r.exitCode !== 0 || r.stdout.trim() === '403'

test.runIf(on)('máy ra được web qua egress, bot online qua cổng hub', async () => {
  expect(hub.online(A)).toBe(true)
  const r = await sh(A, "curl -sS -m 20 -o /dev/null -w '%{http_code}' https://example.com")
  expect(r.stdout.trim()).toBe('200')
  const env = await sh(A, 'echo $ARIS_HUB_URL $HTTPS_PROXY')
  expect(env.stdout.trim()).toBe('ws://egress:7600 http://egress:3128')
}, 60_000)

test.runIf(on)('metadata, host, đường thẳng ra ngoài và máy khác đều bị chặn', async () => {
  const host = new URL(hubUrl)
  const checks = {
    metadata: await sh(A, "curl -sS -m 5 -o /dev/null -w '%{http_code}' http://169.254.169.254/"),
    hostPort: await sh(A, `curl -sS -m 5 -o /dev/null -w '%{http_code}' http://${host.hostname}/`),
    hostHub: await sh(A, `curl -sS -m 5 -o /dev/null -w '%{http_code}' http://${host.hostname}:${host.port}/`),
    noproxy: await sh(A, "curl -sS -m 5 --noproxy '*' -o /dev/null https://example.com"),
    noproxyIp: await sh(A, "curl -sS -m 5 --noproxy '*' -o /dev/null http://1.1.1.1/"),
  }
  console.log('kiểm egress:', JSON.stringify(Object.fromEntries(Object.entries(checks).map(([k, r]) => [k, { exit: r.exitCode, out: r.stdout.trim(), err: r.stderr.trim().slice(0, 80) }]))))
  for (const [k, r] of Object.entries(checks)) expect(blocked(r), `${k}: ${JSON.stringify(r)}`).toBe(true)
  const ipB = (await sh(B, 'hostname -i')).stdout.trim().split(/\s+/)[0]!
  expect(ipB).toMatch(/^\d+\.\d+\.\d+\.\d+$/)
  expect(blocked(await sh(A, `curl -sS -m 5 --noproxy '*' -o /dev/null http://${ipB}:7600/`))).toBe(true)
  expect(blocked(await sh(A, `curl -sS -m 5 -o /dev/null -w '%{http_code}' http://${ipB}/`))).toBe(true)
}, 120_000)

test.runIf(on)('stop xoá mạng riêng; prune dọn mạng mồ côi', async () => {
  const name = `aris-net-${B}`
  await provider.stop(B)
  expect((await api.networks('aris.computer')).map((n) => n.Name)).not.toContain(name)
  await api.ensureNetwork(name, { internal: true, labels: { 'aris.computer': B, 'aris.egress': provider.egressName } })
  await provider.prune()
  expect((await api.networks('aris.computer')).map((n) => n.Name)).not.toContain(name)
}, 60_000)
